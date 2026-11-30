import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const origin = new URL(process.env.SCHEME_BROWSER_ORIGIN);
assert.equal(origin.protocol, "http:");
assert.equal(origin.hostname, "127.0.0.1");
assert.equal(process.env.SCHEME_BROWSER_ISOLATED, "1", "Use a deployment connected to disposable MySQL");
const port = Number(process.env.SCHEME_BROWSER_CDP_PORT || "9337");
assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
const devtools = `http://127.0.0.1:${port}`;
const login = process.env.SCHEME_BROWSER_LOGIN_PATH && new URL(process.env.SCHEME_BROWSER_LOGIN_PATH, origin);
if (login) assert.equal(login.origin, origin.origin);
const tab = login ? await (await fetch(devtools + "/json/new?about:blank", { method: "PUT" })).json() :
  (await (await fetch(devtools + "/json/list")).json()).find(item => item.type === "page" && item.url.startsWith(origin.origin + "/"));
assert.ok(tab?.webSocketDebuggerUrl, "A Chromium browser tab is required");
const socket = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});

let sequence = 0;
const responses = new Map();
const requests = [];
const assignmentStatuses = [];
let interceptionError;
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
  const { id, method, params, error, result } = JSON.parse(data);
  if (responses.has(id)) {
    const reply = responses.get(id);
    responses.delete(id);
    clearTimeout(reply.timeout);
    if (error) reply.reject(new Error(error.message)); else reply.resolve(result);
  }
  if (method === "Network.requestWillBeSent") requests.push(params.request);
  if (method !== "Fetch.requestPaused") return;
  const { requestId, responseStatusCode } = params;
  const first = params.request.method === "POST" && assignmentStatuses.length === 0;
  if (params.request.method === "POST") assignmentStatuses.push(responseStatusCode);
  const operation = first ? command("Fetch.failRequest", { requestId, errorReason: "ConnectionClosed" }) :
    command("Fetch.continueResponse", { requestId });
  void operation.catch(failure => { interceptionError = failure; });
});

async function evaluate(expression) {
  const result = await command("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
  return result.result.value;
}
async function until(expression) {
  for (let i = 0; i < 100; i++) {
    if (interceptionError) throw interceptionError;
    if (await evaluate(expression)) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${expression}\n${await evaluate("document.body.innerText")}`);
}
const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
const click = selector => evaluate(query(selector) + ".click()");
const visible = selector => until(`Boolean(${query(selector)})`);
const hasText = text => `document.body.innerText.includes(${JSON.stringify(text)})`;
const modal = 'dialog[aria-label="Add Service"][open]';
const input = modal + ' input[type="search"]';
const trigger = '.scheme-manager button[aria-haspopup="dialog"]';
const option = name => `[...${query(modal)}.querySelectorAll("label.scheme-service-option")].find(row=>row.querySelector("strong").textContent === ${JSON.stringify(name)})`;
const fill = value => evaluate(`(() => {
  const field = ${query(input)};
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
  field.dispatchEvent(new Event("input", { bubbles: true }));
})()`);

try {
  await command("Page.enable");
  await command("Network.enable");
  await command("Network.setCacheDisabled", { cacheDisabled: true });
  await command("Network.emulateNetworkConditions", { offline: false, latency: 100, downloadThroughput: 500000, uploadThroughput: 125000 });
  if (login) {
    await command("Page.navigate", { url: login.href });
    await visible('.scheme-manager button[aria-haspopup="dialog"]');
  }
  const testName = "Browser service assignment " + randomUUID().slice(0, 8);
  const schemeId = await evaluate(`(async () => {
    const response = await fetch("/api/admin/schemes", { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + localStorage.getItem("accessToken") },
      body: JSON.stringify({ name: ${JSON.stringify(testName)} }) });
    return response.status === 201 ? (await response.json()).data.id : null;
  })()`);
  assert.match(schemeId, /^\d+$/);
  const endpoint = new URL(`/api/admin/schemes/${schemeId}/services`, origin).href;
  const options = request => request.url.includes(`/schemes/${schemeId}/service-options?`);
  await command("Page.navigate", { url: new URL(`/admin/schemes/${schemeId}/services`, origin).href });
  await visible(trigger);
  assert.equal(requests.some(options), false);
  assert.equal(requests.some(request => request.url.includes("/assets/AddSchemeServiceModal-")), false);
  await click(trigger);
  await visible(input);
  await until(`document.activeElement === ${query(input)}`);
  await until(`Boolean(${option("Silver 1")})`);
  assert.equal(requests.some(request => request.url.includes("/assets/AddSchemeServiceModal-")), true);

  const network = { latency: 100, downloadThroughput: 500000, uploadThroughput: 125000 };
  await command("Network.emulateNetworkConditions", { ...network, offline: true });
  await fill("Browser offline check");
  await until(hasText("Retry catalogue"));
  await command("Network.emulateNetworkConditions", { ...network, offline: false });
  await until(hasText("No matching services."));

  await fill("BBPS");
  await until(`Boolean(${option("BBPS")})`);
  assert.equal(await evaluate(`${option("BBPS")}.querySelector("input").disabled`), true);
  assert.equal(await evaluate(`${option("BBPS")}.innerText.includes("Gateway mapping unverified")`), true);
  const searchStart = requests.length;
  for (const search of ["D", "Dia", "Diamond 4"]) await fill(search);
  await until(`Boolean(${option("Diamond 4")})`);
  assert.deepEqual(requests.slice(searchStart).filter(options).map(request => new URL(request.url).searchParams.get("search")), ["Diamond 4"]);
  assert.equal(await evaluate(`${option("Diamond 4")}.innerText.includes("PREMIUM_PG_3 · Gateway unavailable")`), true);
  await evaluate(`${option("Diamond 4")}.querySelector("input").click()`);

  await command("Fetch.enable", { patterns: [{ urlPattern: endpoint, requestStage: "Response" }] });
  const writeStart = requests.length;
  await evaluate(`(() => { const form = ${query(modal + " form")}; form.requestSubmit(); form.requestSubmit(); })()`);
  await until(hasText("Assignment could not be confirmed."));
  assert.deepEqual(assignmentStatuses, [200]);
  assert.equal(await evaluate(hasText("Service assignment confirmed.")), false);
  await click(modal + ' button[type="submit"]');
  await until(`!${query(modal)} && document.activeElement === ${query(trigger)}`);
  await until(hasText("Diamond 4"));
  await visible(".scheme-table--services tbody tr");
  assert.deepEqual(assignmentStatuses, [200, 200]);
  const writes = requests.slice(writeStart).filter(request => request.method === "POST");
  assert.equal(writes.length, 2);
  assert.equal(writes[0].postData, writes[1].postData);
  assert.equal(requests.slice(writeStart).filter(request => request.method === "GET" && request.url.startsWith(endpoint + "?")).length, 1);
  assert.equal(requests.slice(writeStart).some(request => new URL(request.url).pathname === "/api/admin/schemes"), false);
  await command("Fetch.disable");

  await command("Emulation.setDeviceMetricsOverride", { width: 360, height: 720, deviceScaleFactor: 1, mobile: false });
  await evaluate(`document.querySelector('[aria-label="Switch to dark theme"]')?.click()`);
  await click(trigger);
  await visible(input);
  assert.equal(await evaluate(`${query(modal)}.getBoundingClientRect().width < 360 && document.querySelector('.gw-admin-shell').dataset.theme === 'dark'`), true);
  await fill("Diamond 4");
  await until(`${option("Diamond 4")}?.innerText.includes("Assigned")`);
  assert.equal(await evaluate(`${option("Diamond 4")}.querySelector("input").disabled`), true);
  await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await until(`!${query(modal)}`);
  await click('.scheme-table--services tbody tr a');
  await until(hasText("Gateway unavailable"));
  assert.equal(await evaluate("[...document.querySelectorAll('button')].find(item=>item.textContent === 'Enable in Draft').disabled"), true);
  const failures = await evaluate(`(async () => {
    const headers = { "Content-Type": "application/json" };
    const base = { method: "POST", headers, body: JSON.stringify({ serviceId: "invalid" }) };
    const unauthenticated = await fetch(${JSON.stringify(endpoint)}, base);
    const invalid = await fetch(${JSON.stringify(endpoint)}, { ...base, headers: { ...headers, Authorization: "Bearer " + localStorage.getItem("accessToken") } });
    return [unauthenticated.status, invalid.status];
  })()`);
  assert.deepEqual(failures, [401, 400]);
  console.log("Passed on-demand catalogue loading, debounced search, offline recovery, mapped and unmapped services, inactive assignment, duplicate submit, committed-response loss and retry, scoped refresh, focus, dark mobile layout, authorization, invalid identifiers and unavailable activation.");
} finally {
  await command("Fetch.disable").catch(() => {});
  await command("Emulation.clearDeviceMetricsOverride").catch(() => {});
  await command("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => {});
  socket.close();
}
