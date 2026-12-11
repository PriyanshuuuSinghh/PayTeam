import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

// Run with a disposable local deployment and a loopback Chromium DevTools endpoint.
// Sign in an isolated fixture admin in the selected tab, or supply the fixture login path.
const origin = new URL(process.env.SCHEME_BROWSER_ORIGIN);
assert.equal(
  process.env.SCHEME_BROWSER_ISOLATED,
  "1",
  "Use a deployment connected to disposable MySQL",
);
assert.equal(origin.protocol, "http:");
assert.equal(origin.hostname, "127.0.0.1");
assert.ok(origin.port);
const cdpPort = Number(process.env.SCHEME_BROWSER_CDP_PORT || "9337");
assert.ok(Number.isInteger(cdpPort) && cdpPort > 0 && cdpPort < 65536);
const devtools = `http://127.0.0.1:${cdpPort}`;
const tab = process.env.SCHEME_BROWSER_LOGIN_PATH
  ? await (await fetch(devtools + "/json/new?about:blank", { method: "PUT" })).json()
  : (await (await fetch(devtools + "/json/list")).json()).find(
      (item) => item.type === "page" && item.url.startsWith(origin.origin + "/"),
    );
assert.ok(tab, "A Chromium browser tab is required");
const socket = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});
let sequence = 0;
const responses = new Map();
const requests = [];
const posts = [];
let dropNextResponse = false;
let denyNextRequest = false;
let interceptedError;
const endpoint = new URL("/api/admin/schemes", origin).href;

function command(method, params = {}) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      responses.delete(id);
      reject(new Error(`DevTools command timed out: ${method}`));
    }, 15000);
    responses.set(id, { resolve, reject, timeout });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

socket.addEventListener("message", ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const response = responses.get(message.id);
    if (!response) return;
    responses.delete(message.id);
    clearTimeout(response.timeout);
    if (message.error) response.reject(new Error(message.error.message));
    else response.resolve(message.result);
  }
  if (message.method === "Network.requestWillBeSent") {
    const { url, method } = message.params.request;
    if (url.startsWith(endpoint)) requests.push({ url, method });
  }
  if (message.method !== "Fetch.requestPaused") return;
  const { requestId, request, responseStatusCode } = message.params;
  async function respond() {
    if (request.method === "POST" && responseStatusCode) {
      posts.push({
        status: responseStatusCode,
        key: Object.entries(request.headers).find(
          ([header]) => header.toLowerCase() === "idempotency-key",
        )?.[1],
      });
      if (dropNextResponse) {
        dropNextResponse = false;
        return command("Fetch.failRequest", { requestId, errorReason: "ConnectionClosed" });
      }
    }
    if (request.method === "POST" && denyNextRequest && responseStatusCode === undefined) {
      denyNextRequest = false;
      return command("Fetch.fulfillRequest", {
        requestId,
        responseCode: 403,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from(
          JSON.stringify({ success: false, message: "Scheme creation denied." }),
        ).toString("base64"),
      });
    }
    return command(responseStatusCode ? "Fetch.continueResponse" : "Fetch.continueRequest", {
      requestId,
    });
  }
  void respond().catch((error) => {
    interceptedError = error;
  });
});

async function read(expression) {
  const result = await command("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
  return result.result.value;
}

async function waitFor(expression) {
  for (let i = 0; i < 100; i++) {
    if (interceptedError) throw interceptedError;
    if (await read(expression)) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${expression}\n${await read("document.body.innerText")}`);
}

const match = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const click = (selector) => read(`${match(selector)}.click()`);
const trigger = '.scheme-manager button[aria-haspopup="dialog"]';
const modal = 'dialog[aria-label="Create Scheme"][open]';
const nameField = `${modal} input[name="name"]`;
const description = `${modal} textarea[name="description"]`;
const submit = `${modal} button[type="submit"]`;
const text = (value) => `document.body.innerText.includes(${JSON.stringify(value)})`;
const visible = (selector) => waitFor(`Boolean(${match(selector)})`);
const submitForm = () => read(`${match(`${modal} form`)}.requestSubmit()`);
const clickModalButton = (label) =>
  read(
    `[...${match(modal)}.querySelectorAll('button')].find(el=>el.textContent.trim() === ${JSON.stringify(label)}).click()`,
  );

async function fill(selector, value, element = "HTMLInputElement") {
  await read(`(() => {
    const node = ${match(selector)};
    Object.getOwnPropertyDescriptor(${element}.prototype, "value").set.call(node, ${JSON.stringify(value)});
    node.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
}

async function key(key, code) {
  const keyValue = key === "Escape" ? 27 : 9;
  await command("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key,
    code,
    windowsVirtualKeyCode: keyValue,
  });
  await command("Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code,
    windowsVirtualKeyCode: keyValue,
  });
}

try {
  await command("Network.enable");
  await command("Page.enable");
  await command("Network.emulateNetworkConditions", {
    offline: false,
    latency: 100,
    downloadThroughput: 500000,
    uploadThroughput: 125000,
  });
  if (process.env.SCHEME_BROWSER_LOGIN_PATH) {
    const login = new URL(process.env.SCHEME_BROWSER_LOGIN_PATH, origin);
    assert.equal(login.origin, origin.origin);
    await command("Page.navigate", { url: login.href });
    await visible(trigger);
  }
  const name = `Browser Café ${randomUUID().slice(0, 8)}`;
  const filters = new URLSearchParams({ status: "inactive", search: name }).toString();
  await command("Page.navigate", { url: new URL("/admin/schemes/create?" + filters, origin).href });
  await visible(nameField);
  await waitFor("location.pathname === '/admin/schemes'");
  await waitFor(`document.activeElement === ${match(nameField)}`);
  assert.equal(await read(`${match(modal)}.querySelectorAll("input,textarea").length`), 2);
  await key("Tab", "Tab");
  await waitFor(`document.activeElement === ${match(description)}`);
  await submitForm();
  await waitFor(text("Enter a scheme name."));
  assert.equal(requests.filter((item) => item.method === "POST").length, 0);
  await key("Escape", "Escape");
  await waitFor(`!${match(modal)} && document.activeElement === ${match(trigger)}`);
  assert.equal(await read("location.search.slice(1)"), filters);
  await waitFor(text("No schemes match your search and filter."));

  await click(trigger);
  await visible(nameField);
  await fill(nameField, ` ${name.normalize("NFD")} `);
  await fill(description, " Browser retry ", "HTMLTextAreaElement");
  await key("Escape", "Escape");
  await waitFor(text("Discard this form?"));
  await clickModalButton("Keep editing");
  await visible(nameField);
  assert.equal(await read(`${match(description)}.value`), " Browser retry ");

  const before = requests.length;
  dropNextResponse = true;
  await command("Fetch.enable", { patterns: [{ urlPattern: endpoint, requestStage: "Response" }] });
  await read(`void (window.fixtureDocument = document.documentElement)`);
  await read(`(() => {
    const form = ${match(`${modal} form`)};
    form.requestSubmit();
    form.requestSubmit();
  })()`);
  await waitFor(text("Creation could not be confirmed."));
  assert.equal(posts.length, 1);
  assert.equal(posts[0].status, 201);
  assert.ok(posts[0].key);
  assert.equal(await read(`${match(nameField)}.readOnly`), true);
  assert.equal(await read(text("Inactive scheme created.")), false);
  assert.deepEqual(
    requests.slice(before).map((item) => item.method),
    ["POST"],
  );
  await click(submit);
  await waitFor(`!${match(modal)}`);
  await waitFor(
    `[...document.querySelectorAll(".scheme-table tbody tr")].filter(row=>row.innerText.includes(${JSON.stringify(name)})).length === 1`,
  );
  assert.deepEqual(posts, [
    { status: 201, key: posts[0].key },
    { status: 201, key: posts[0].key },
  ]);
  assert.deepEqual(
    requests.slice(before).map((item) => item.method),
    ["POST", "POST", "GET"],
  );
  assert.equal(await read("location.search.slice(1)"), filters);
  assert.equal(await read("fixtureDocument === document.documentElement"), true);

  await click(trigger);
  await visible(nameField);
  await fill(nameField, name.toLowerCase());
  await submitForm();
  await waitFor(text("A scheme with this name already exists."));
  assert.equal(await read(`${match(nameField)}.getAttribute("aria-invalid")`), "true");
  await key("Escape", "Escape");
  await clickModalButton("Discard");
  await waitFor(`!${match(modal)}`);
  await command("Fetch.disable");

  await read(`(() => {
    const status = document.querySelector(".scheme-manager__toolbar select");
    status.value = "all";
    status.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor("!new URLSearchParams(location.search).has('status')");
  await click(trigger);
  await visible(nameField);
  await fill(nameField, "Unsaved scheme");
  await read("history.back()");
  await waitFor(text("Discard this form?"));
  await clickModalButton("Discard");
  await waitFor(`!${match(modal)} && location.search.slice(1) === ${JSON.stringify(filters)}`);

  await command("Emulation.setDeviceMetricsOverride", {
    width: 360,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await read(`document.querySelector('[aria-label="Switch to dark theme"]')?.click()`);
  await click(trigger);
  await visible(nameField);
  assert.equal(await read(`document.querySelector('.gw-admin-shell').dataset.theme`), "dark");
  assert.equal(await read(`${match(modal)}.getBoundingClientRect().width < 360`), true);
  await fill(nameField, "Browser denial " + name);
  denyNextRequest = true;
  await command("Fetch.enable", { patterns: [{ urlPattern: endpoint, requestStage: "Request" }] });
  await submitForm();
  await waitFor(text("Scheme creation denied."));
  assert.equal(await read(`${match(nameField)}.readOnly`), false);
  assert.equal(await read(`Boolean(${match(modal)})`), true);
  await clickModalButton("Cancel");
  await clickModalButton("Discard");
  await waitFor(`!${match(modal)}`);
  console.log(
    "Passed creation URL, modal focus and keyboard, validation, unsaved input and Back, concurrent submissions, committed-response loss and retry, cache refresh, duplicate names, permission error, dark mode and mobile layout.",
  );
} finally {
  await command("Fetch.disable").catch(() => {});
  await command("Emulation.clearDeviceMetricsOverride").catch(() => {});
  await command("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  }).catch(() => {});
  socket.close();
}
