import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const origin = new URL(process.env.SCHEME_BROWSER_ORIGIN);
assert.equal(origin.protocol, "http:");
assert.equal(origin.hostname, "127.0.0.1");
assert.equal(
  process.env.SCHEME_BROWSER_ISOLATED,
  "1",
  "Use a deployment connected to disposable MySQL",
);
const port = Number(process.env.SCHEME_BROWSER_CDP_PORT || "9337");
assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
const devtools = `http://127.0.0.1:${port}`;
const login =
  process.env.SCHEME_BROWSER_LOGIN_PATH && new URL(process.env.SCHEME_BROWSER_LOGIN_PATH, origin);
const readyFixture = process.env.SCHEME_BROWSER_GATEWAY_CONFIGURED === "1";
const verifyDefault = process.env.SCHEME_BROWSER_DEFAULT_SCHEME === "1";
const screenshots = process.env.SCHEME_BROWSER_SCREENSHOTS;
if (login) assert.equal(login.origin, origin.origin);
const tab = login
  ? await (await fetch(devtools + "/json/new?about:blank", { method: "PUT" })).json()
  : (await (await fetch(devtools + "/json/list")).json()).find(
      (item) => item.type === "page" && item.url.startsWith(origin.origin + "/"),
    );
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
let interceptedMethod = "POST";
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
    if (error) reply.reject(new Error(error.message));
    else reply.resolve(result);
  }
  if (method === "Network.requestWillBeSent") requests.push(params.request);
  if (method !== "Fetch.requestPaused") return;
  const { requestId, responseStatusCode } = params;
  const first = params.request.method === interceptedMethod && assignmentStatuses.length === 0;
  if (params.request.method === interceptedMethod) assignmentStatuses.push(responseStatusCode);
  const operation = first
    ? command("Fetch.failRequest", { requestId, errorReason: "ConnectionClosed" })
    : command("Fetch.continueResponse", { requestId });
  void operation.catch((failure) => {
    interceptionError = failure;
  });
});

async function evaluate(expression) {
  const result = await command("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
  return result.result.value;
}
async function until(expression) {
  for (let i = 0; i < 100; i++) {
    if (interceptionError) throw interceptionError;
    if (await evaluate(expression)) return;
    await delay(100);
  }
  throw new Error(
    `Timed out waiting for ${expression}\n${await evaluate("document.body.innerText")}`,
  );
}
const query = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const click = (selector) => evaluate(query(selector) + ".click()");
const visible = (selector) => until(`Boolean(${query(selector)})`);
async function screenshot(name) {
  if (!screenshots) return;
  await mkdir(screenshots, { recursive: true });
  await until("!document.querySelector('[data-sonner-toast][data-visible=true]')");
  const { data } = await command("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(resolve(screenshots, name + ".png"), Buffer.from(data, "base64"));
}
const columns = (selector) =>
  evaluate(`[...${query(selector)}.querySelectorAll("thead th")].map(th=>th.textContent.trim())`);
const hasText = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
const modal = 'dialog[aria-label="Add Service"][open]';
const input = modal + ' input[type="search"]';
const trigger = '.scheme-manager button[aria-haspopup="dialog"]';
const option = (name) =>
  `[...${query(modal)}.querySelectorAll("label.scheme-service-option")].find(row=>row.querySelector("strong").textContent === ${JSON.stringify(name)})`;
const fill = (value) =>
  evaluate(`(() => {
  const field = ${query(input)};
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
  field.dispatchEvent(new Event("input", { bubbles: true }));
})()`);
const button = (label) =>
  `[...document.querySelectorAll("button")].find(button=>button.textContent.trim() === ${JSON.stringify(label)})`;
const press = (label) => evaluate(button(label) + ".click()");
const inputValue = (selector, value) =>
  evaluate(`(() => {
  const field = ${query(selector)};
  if (field.tagName === "SELECT") {
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event("change", { bubbles: true }));
  } else {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
})()`);

try {
  await command("Page.enable");
  await command("Network.enable");
  await command("Network.setCacheDisabled", { cacheDisabled: true });
  await command("Network.emulateNetworkConditions", {
    offline: false,
    latency: 100,
    downloadThroughput: 500000,
    uploadThroughput: 125000,
  });
  if (login) {
    await command("Page.navigate", { url: login.href });
    await visible('.scheme-manager button[aria-haspopup="dialog"]');
  }
  await command("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await visible(".scheme-table tbody tr");
  assert.deepEqual(await columns(".scheme-table"), [
    "Scheme ID",
    "Scheme Name",
    "Status",
    "Manage",
  ]);
  assert.equal(
    await evaluate("Boolean(document.querySelector('.scheme-table tbody td:last-child button'))"),
    false,
  );
  await visible('.scheme-manager__toolbar input[placeholder="Search schemes"]');
  await visible(".scheme-manager__toolbar select");
  await screenshot("01-scheme-manager");
  const testName = "Browser service assignment " + randomUUID().slice(0, 8);
  const schemeId = await evaluate(`(async () => {
    const response = await fetch("/api/admin/schemes", { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + localStorage.getItem("accessToken") },
      body: JSON.stringify({ name: ${JSON.stringify(testName)} }) });
    return response.status === 201 ? (await response.json()).data.id : null;
  })()`);
  assert.match(schemeId, /^\d+$/);
  const endpoint = new URL(`/api/admin/schemes/${schemeId}/services`, origin).href;
  const options = (request) => request.url.includes(`/schemes/${schemeId}/service-options?`);
  await command("Page.navigate", {
    url: new URL(`/admin/schemes/${schemeId}/services`, origin).href,
  });
  await visible(trigger);
  assert.equal(requests.some(options), false);
  assert.equal(
    requests.some((request) => request.url.includes("/assets/AddSchemeServiceModal-")),
    false,
  );
  await click(trigger);
  await visible(input);
  await until(`document.activeElement === ${query(input)}`);
  await until(`Boolean(${option("Silver 1")})`);
  assert.equal(
    requests.some((request) => request.url.includes("/assets/AddSchemeServiceModal-")),
    true,
  );

  const network = { latency: 100, downloadThroughput: 500000, uploadThroughput: 125000 };
  await command("Network.emulateNetworkConditions", { ...network, offline: true });
  await fill("Browser offline check");
  await until(hasText("Retry catalogue"));
  await command("Network.emulateNetworkConditions", { ...network, offline: false });
  await until(hasText("No matching services."));

  await fill("BBPS");
  await until(`Boolean(${option("BBPS")})`);
  assert.equal(await evaluate(`${option("BBPS")}.querySelector("input").disabled`), true);
  assert.equal(
    await evaluate(`${option("BBPS")}.innerText.includes("Gateway mapping unverified")`),
    true,
  );
  const searchStart = requests.length;
  for (const search of ["D", "Dia", "Diamond 4"]) await fill(search);
  await until(`Boolean(${option("Diamond 4")})`);
  assert.deepEqual(
    requests
      .slice(searchStart)
      .filter(options)
      .map((request) => new URL(request.url).searchParams.get("search")),
    ["Diamond 4"],
  );
  assert.equal(
    await evaluate(
      `${option("Diamond 4")}.innerText.includes("PREMIUM_PG_3 · Gateway ${readyFixture ? "configured" : "unavailable"}")`,
    ),
    true,
  );
  await evaluate(`${option("Diamond 4")}.querySelector("input").click()`);

  await command("Fetch.enable", { patterns: [{ urlPattern: endpoint, requestStage: "Response" }] });
  const writeStart = requests.length;
  await evaluate(
    `(() => { const form = ${query(modal + " form")}; form.requestSubmit(); form.requestSubmit(); })()`,
  );
  await until(hasText("Assignment could not be confirmed."));
  assert.deepEqual(assignmentStatuses, [200]);
  assert.equal(await evaluate(hasText("Service assignment confirmed.")), false);
  await click(modal + ' button[type="submit"]');
  await until(`!${query(modal)} && document.activeElement === ${query(trigger)}`);
  await until(hasText("Diamond 4"));
  await visible(".scheme-table--services tbody tr");
  assert.deepEqual(await columns(".scheme-table--services"), [
    "Service UUID",
    "Service Name",
    "Status",
    "Configure",
  ]);
  assert.equal(
    await evaluate("Boolean(document.querySelector('nav[aria-label=\"Scheme administration\"]'))"),
    false,
  );
  await screenshot("02-manage-scheme");
  assert.deepEqual(assignmentStatuses, [200, 200]);
  const writes = requests.slice(writeStart).filter((request) => request.method === "POST");
  assert.equal(writes.length, 2);
  assert.equal(writes[0].postData, writes[1].postData);
  assert.equal(
    requests
      .slice(writeStart)
      .filter((request) => request.method === "GET" && request.url.startsWith(endpoint + "?"))
      .length,
    1,
  );
  assert.equal(
    requests
      .slice(writeStart)
      .some((request) => new URL(request.url).pathname === "/api/admin/schemes"),
    false,
  );
  await command("Fetch.disable");

  await command("Emulation.setDeviceMetricsOverride", {
    width: 360,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await evaluate(`document.querySelector('[aria-label="Switch to dark theme"]')?.click()`);
  await click(trigger);
  await visible(input);
  assert.equal(
    await evaluate(
      `${query(modal)}.getBoundingClientRect().width < 360 && document.querySelector('.gw-admin-shell').dataset.theme === 'dark'`,
    ),
    true,
  );
  await fill("Diamond 4");
  await until(`${option("Diamond 4")}?.innerText.includes("Assigned")`);
  assert.equal(await evaluate(`${option("Diamond 4")}.querySelector("input").disabled`), true);
  await command("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await command("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await until(`!${query(modal)}`);
  const configureStart = requests.length;
  await click(".scheme-table--services tbody tr a");
  await visible('dialog[aria-label="Service availability"]');
  await visible(".scheme-pricing-table");
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.scheme-pricing-table tbody th:not(:has(small))').length",
    ),
    4,
  );
  const configureReads = requests
    .slice(configureStart)
    .filter((request) => request.method === "GET" && request.url.startsWith(endpoint + "/"));
  assert.equal(configureReads.length, 1);
  assert.equal(configureReads[0].url.includes("/operators"), false);
  await until(hasText("Save pricing for every approved operator before enabling this service."));
  assert.equal(await evaluate(button("Enable") + ".disabled"), true);
  await press("Close");

  const selectField = (operator, field) => `select[aria-label="${operator} ${field} type"]`;
  const rateField = (operator) => `input[aria-label="${operator} charge value (INR)"]`;
  await inputValue(selectField("Mastercard", "charge"), "flat");
  await visible(rateField("Mastercard"));
  await inputValue(rateField("Mastercard"), "2");
  await inputValue(selectField("RuPay", "charge"), "slab");
  await click('button[aria-label="Advanced settings for RuPay"]');
  const advanced = 'dialog[aria-label="Advanced pricing for RuPay"]';
  await visible(advanced + " .scheme-slab");
  await inputValue(advanced + " .scheme-slab:nth-of-type(1) input", "100");
  await inputValue(advanced + " .scheme-slab:nth-of-type(1) label:nth-of-type(3) input", "1");
  await inputValue(advanced + " .scheme-slab:nth-of-type(2) label:nth-of-type(3) input", "2");
  await press("Apply settings");
  await evaluate("history.back()");
  await until(hasText("Discard unsaved pricing changes?"));
  await press("Cancel");
  const configPath = await evaluate("location.pathname");
  const draftEndpoint = new URL("/api" + configPath + "/pricing-draft", origin).href;
  interceptedMethod = "PUT";
  assignmentStatuses.length = 0;
  await command("Fetch.enable", {
    patterns: [{ urlPattern: draftEndpoint, requestStage: "Response" }],
  });
  const draftStart = requests.length;
  await evaluate(`${button("Save")}.click(); ${button("Save")}.click()`);
  await until(hasText("The result could not be confirmed."));
  assert.deepEqual(assignmentStatuses, [200]);
  await press("Retry request");
  await until(hasText("Changes saved."));
  assert.deepEqual(assignmentStatuses, [200, 200]);
  const saves = requests
    .slice(draftStart)
    .filter((request) => request.method === "PUT" && request.url === draftEndpoint);
  assert.equal(saves.length, 2);
  assert.equal(saves[0].postData, saves[1].postData);
  assert.equal(JSON.parse(saves[0].postData).rows.length, 2);
  assert.ok(JSON.parse(saves[0].postData).rows.every((row) => !Object.hasOwn(row, "cashback")));
  assert.deepEqual(await columns(".scheme-pricing-table"), [
    "Operator",
    "Commission Type",
    "Retailer",
    "Service Type",
    "Service Charge",
    "Instant Charge",
    "Instant Charge Type",
    "Coins",
    "Action",
  ]);
  assert.equal(
    await evaluate(`[...document.querySelectorAll(".scheme-pricing-table tbody tr")].every(row =>
    [2, 3, 6, 7, 8].every(column => {
      const field = row.cells[column - 1].querySelector("input[readonly], select:disabled");
      return field?.value === "";
    }))`),
    true,
  );
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll(".scheme-workspace-toolbar .scheme-header-actions button")].map(button => button.innerText)`,
    ),
    ["Save", "Publish"],
  );
  assert.equal(await evaluate(hasText("Draft")), false);
  assert.equal(await evaluate(hasText("Pricing simulator")), false);
  assert.equal(
    await evaluate(
      "Boolean(document.querySelector('.scheme-manager .scheme-uuid, .scheme-manager__header a'))",
    ),
    false,
  );
  const pricingRegion = query('[role="region"][aria-label="Operator pricing"]');
  assert.equal(
    await evaluate(`(() => { const table = ${pricingRegion}; table.focus(); table.scrollLeft = table.scrollWidth;
    return document.activeElement === table && table.scrollLeft > 0 && document.documentElement.scrollWidth === innerWidth; })()`),
    true,
  );
  await evaluate(
    `(() => { const table = ${pricingRegion}; table.scrollLeft = 0; table.blur(); })()`,
  );
  await command("Emulation.setDeviceMetricsOverride", {
    width: 430,
    height: 760,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await until(`getComputedStyle(${pricingRegion}.querySelector("tbody th")).position === "sticky"`);
  await screenshot("04-configure-mobile-dark");
  await command("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await evaluate(`document.querySelector('[aria-label="Switch to light theme"]')?.click()`);
  await until("document.querySelector('.gw-admin-shell').dataset.theme === 'light'");
  await screenshot("03-configure-service");
  await command("Fetch.disable");
  await press("Publish");
  await until(hasText("Enable at least one service before publishing"));
  assert.equal(await evaluate(button("Confirm publication") + ".disabled"), true);
  assert.equal(await evaluate(hasText("for the entire scheme")), true);
  await press("Close");
  if (readyFixture) {
    for (const operator of ["Visa", "UPI"]) {
      await inputValue(selectField(operator, "charge"), "percentage");
      const percent = `input[aria-label="${operator} charge value (%)"]`;
      await visible(percent);
      await inputValue(percent, "0.5");
    }
    const rowSubmitStart = requests.length;
    await click('button[aria-label="Submit Visa"]');
    await until(
      `${query('button[aria-label="Submit Visa"]')}.disabled && !${query('button[aria-label="Submit UPI"]')}.disabled`,
    );
    assert.equal(await evaluate(hasText("Unsaved changes")), true);
    const submitted = requests
      .slice(rowSubmitStart)
      .filter((request) => request.method === "PUT" && request.url === draftEndpoint);
    assert.equal(submitted.length, 1);
    assert.equal(JSON.parse(submitted[0].postData).rows.length, 1);
    assert.equal(await evaluate(button("Publish") + ".disabled"), true);
    await press("Save");
    await until(button("Save") + ".disabled");
    await until("!document.body.innerText.includes('Unsaved changes')");
    await click('.scheme-breadcrumbs a[href$="/services"]');
    await visible(".scheme-table--services tbody tr .scheme-status");
    await click(".scheme-table--services tbody tr .scheme-status");
    await until(
      button("Save enable to draft") + " && !" + button("Save enable to draft") + ".disabled",
    );
    await press("Save enable to draft");
    await until("!document.querySelector('dialog[open]')");
    await until(hasText("Draft: Active"));
    await press("Review and Publish");
    await until(
      button("Confirm publication") + " && !" + button("Confirm publication") + ".disabled",
    );
    assert.equal(await evaluate(hasText("Availability: Not linked → Active")), true);
    await press("Confirm publication");
    await until(hasText("Published: Active"));
    await click('.scheme-table--services tbody tr .scheme-button--primary[href*="/services/"]');
    await until(button("Publish"));
    await until(button("Publish") + ".disabled");
  }
  if (verifyDefault) {
    await command("Page.navigate", { url: new URL("/admin/schemes/1/services", origin).href });
    await until(hasText("Default Scheme (1)"));
    await evaluate(`[...document.querySelectorAll(".scheme-table--services tbody tr")].find(row =>
      row.cells[1].textContent.trim() === "Diamond 4").cells[3].querySelector("a").click()`);
    await until(hasText("Default Scheme (1) / Diamond 4"));
    await visible(selectField("Mastercard", "charge"));
  }
  const operatorConfigPath = await evaluate("location.pathname");
  const addOperatorDialog = 'dialog[aria-label="Add Operator"]';
  const operatorName = addOperatorDialog + " input";
  const operatorSubmit = addOperatorDialog + ' button[type="submit"]';
  await click('.scheme-manager__header button[aria-haspopup="dialog"]');
  await visible(operatorName);
  assert.equal(await evaluate(`document.activeElement === ${query(operatorName)}`), true);
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll(${JSON.stringify(addOperatorDialog + " button")})].map(button => button.innerText)`,
    ),
    ["Cancel", "Add Operator"],
  );
  assert.equal(
    await evaluate(
      `document.querySelectorAll(${JSON.stringify(addOperatorDialog + " input")}).length`,
    ),
    1,
  );
  await screenshot("05-add-operator");
  const invalidName = "x".repeat(65);
  await inputValue(operatorName, invalidName);
  await click(operatorSubmit);
  await until(hasText("Enter an operator name with 1 to 64 characters."));
  assert.equal(await evaluate(`${query(operatorName)}.value`), invalidName);
  {
    const newOperator = "Browser operator " + randomUUID().slice(0, 8);
    assert.equal(
      await evaluate(`[...document.querySelectorAll(".scheme-pricing-table tbody th")].some(th =>
      th.textContent.includes(${JSON.stringify(newOperator)}))`),
      false,
    );
    await inputValue(operatorName, newOperator);
    const operatorWriteStart = requests.length;
    await evaluate(
      `(() => { const form = ${query(addOperatorDialog + " form")}; form.requestSubmit(); form.requestSubmit(); })()`,
    );
    await until(`!${query(addOperatorDialog)}`);
    await visible(selectField(newOperator, "charge"));
    await until(`document.activeElement === ${query(selectField(newOperator, "charge"))}`);
    assert.equal(
      requests
        .slice(operatorWriteStart)
        .filter((request) => request.method === "POST" && request.url.endsWith("/operators"))
        .length,
      1,
    );
    const pendingOperator = query(selectField(newOperator, "charge"));
    assert.equal(
      await evaluate(`${pendingOperator}.closest("tr").querySelector("small").textContent`),
      "Unavailable to customers",
    );
    await inputValue(selectField(newOperator, "charge"), "flat");
    await visible(rateField(newOperator));
    await inputValue(rateField(newOperator), "1.25");
    const amount =
      (await evaluate(`${query(rateField("Mastercard"))}?.value`)) === "2.75" ? "3.75" : "2.75";
    await inputValue(selectField("Mastercard", "charge"), "flat");
    await visible(rateField("Mastercard"));
    await inputValue(rateField("Mastercard"), amount);
    const savesBefore = requests.length;
    await press("Save");
    await until("!document.body.innerText.includes('Unsaved changes')");
    const save = requests
      .slice(savesBefore)
      .find((request) => request.method === "PUT" && request.url.endsWith("/pricing-draft"));
    assert.deepEqual(
      JSON.parse(save.postData)
        .rows.map((row) => row.charge.value)
        .sort(),
      ["1.25", amount],
    );
    assert.ok(
      JSON.parse(save.postData).rows.every(
        (row) => Object.keys(row.charge).length === 2 && row.charge.type === "flat",
      ),
    );
    await command("Page.reload");
    await visible(rateField(newOperator));
    assert.equal(await evaluate(`${query(rateField(newOperator))}.value`), "1.25");
    assert.equal(await evaluate(`${query(rateField("Mastercard"))}.value`), amount);
    assert.equal(await evaluate("Boolean(document.querySelector('dialog[open]'))"), false);
    await screenshot(verifyDefault ? "06-default-diamond-4" : "03-configure-service");
  }
  assert.equal(await evaluate("location.pathname"), operatorConfigPath);
  const olderPath =
    configPath +
    "/operators/" +
    (await evaluate(
      "document.querySelector('.scheme-pricing-table tbody tr').id.split('-').pop()",
    )) +
    "/pricing";
  await command("Page.navigate", { url: new URL(olderPath, origin).href });
  await visible(".scheme-pricing-table");
  assert.equal(await evaluate("location.pathname"), configPath);
  assert.match(await evaluate("location.hash"), /^#operator-\d+$/);
  const failures = await evaluate(`(async () => {
    const headers = { "Content-Type": "application/json" };
    const base = { method: "POST", headers, body: JSON.stringify({ serviceId: "invalid" }) };
    const unauthenticated = await fetch(${JSON.stringify(endpoint)}, base);
    const invalid = await fetch(${JSON.stringify(endpoint)}, { ...base, headers: { ...headers, Authorization: "Bearer " + localStorage.getItem("accessToken") } });
    return [unauthenticated.status, invalid.status];
  })()`);
  assert.deepEqual(failures, [401, 400]);
  const listPath = "/admin/schemes?search=" + encodeURIComponent(testName);
  const managePath = `/admin/schemes/${schemeId}/services`;
  await command("Page.navigate", { url: new URL(`/admin/schemes/${schemeId}/audit`, origin).href });
  await until(hasText("Audit History"));
  await evaluate("void (window.schemeWorkspace = document.querySelector('.gw-admin-shell'))");
  await click(`.scheme-manager__header a[href="${managePath}"]`);
  await visible(".scheme-table--services");
  assert.equal(await evaluate(hasText("Draft:")), false);
  assert.equal(
    await evaluate("schemeWorkspace === document.querySelector('.gw-admin-shell')"),
    true,
  );
  await command("Page.navigate", { url: new URL(listPath, origin).href });
  await visible(`.scheme-table a[href="${managePath}"]`);
  assert.equal(await evaluate("location.pathname + location.search"), listPath);
  assert.equal(
    await evaluate("Boolean(document.querySelector('.scheme-table tbody td:last-child button'))"),
    false,
  );
  console.log(
    `Passed assignment, retry, availability, row Submit, publication, Add Operator, and flat pricing without limits for a new operator and Mastercard after reload${
      verifyDefault ? " on Default Scheme (1) / Diamond 4." : "."
    }`,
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
