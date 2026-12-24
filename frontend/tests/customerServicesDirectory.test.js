import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";
import { createServiceAvailabilityReader, mapServiceAvailability } from "../src/myapp/services/serviceAvailabilityReader.js";
import { customerServiceCatalog, customerServiceGroups, matchesService, directoryServiceStatus } from "../src/myapp/services/customerServiceCatalog.js";
import { buildWorkspaceSearchItems, filterWorkspaceSearchItems } from "../src/layout/workspace/workspaceSearch.js";

import { serviceFromHash, selectExplorerService } from "../src/myapp/services/serviceExplorer.js";

const local = { addMoney: true, payout: true, bbps: false };
const live = { ...local, bbps: true };
const bbps = customerServiceCatalog.find(service => service.key === "bbps");
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};

test("catalogue preserves all ten services and eight dashboard shortcuts while grouping the directory", () => {
  assert.equal(customerServiceCatalog.length, 10);
  assert.deepEqual(customerServiceCatalog.slice(0, 8).map(x => x.key), ["addMoney", "payout", "bbps", "Mobile recharge", "DTH", "Electricity", "Water", "Broadband"]);
  assert.deepEqual(customerServiceGroups.map(x => customerServiceCatalog.filter(s => s.group === x.key).length), [3, 7]);
  assert.ok(matchesService(bbps, " BBPS "));
  assert.ok(matchesService(bbps, "credit card"));
  assert.ok(!matchesService(bbps, "water"));
  assert.equal(directoryServiceStatus(bbps, { available: live, approved: false, verificationPending: false }), "kyc");
  assert.equal(directoryServiceStatus(bbps, { available: local, approved: true, availabilityStatus: "idle" }), "checking");
  assert.equal(directoryServiceStatus(bbps, { available: local, approved: false, verificationFailed: true }), "error");
  assert.equal(directoryServiceStatus(bbps, { available: local, approved: true, availabilityStatus: "ready" }), "unavailable");
  assert.equal(directoryServiceStatus(bbps, { available: live, approved: true, availabilityStatus: "ready" }), "available");
  assert.equal(directoryServiceStatus(bbps, { available: local, approved: true, availabilityStatus: "ready", serviceStates: { bbps: "error" } }), "error");
});

test("workspace search uses catalogue aliases, preserves KYC and routes unavailable services to their directory tiles", () => {
  const find = (available, term, approved = true) => filterWorkspaceSearchItems(buildWorkspaceSearchItems({ admin: false, customerKycApproved: approved, available }), term);
  assert.ok(find(live, "bbps").some(x => x.to === "/user/payments/bbps" && !x.locked));
  assert.ok(find(local, "bbps").some(x => x.to === "/user/services#service-BBPS" && x.locked));
  assert.ok(find(live, "bbps", false).every(x => x.to !== "/user/payments/bbps"));
  assert.ok(find(live, "add money").some(x => x.to === "/user/payments/add-money" && !x.locked));
  assert.ok(find(live, "payout").some(x => x.to === "/user/payments/dmt" && !x.locked));
  assert.ok(find(live, "mobile recharge").some(x => x.to === "/user/services#service-Mobile%20recharge" && x.locked));
});

test("legacy boolean payloads work, individual errors stay isolated and malformed responses fail closed", () => {
  assert.deepEqual(mapServiceAvailability(live).flags, live);
  assert.deepEqual(mapServiceAvailability({ ...local, serviceStates: { bbps: "error" } }).serviceStates, { addMoney: "available", payout: "available", bbps: "error" });
  assert.throws(() => mapServiceAvailability({ ...live, bbps: "true" }));
  assert.throws(() => mapServiceAvailability({ bbps: true }));
});

test("dashboard, wallet, directory and search share a read, with bounded reuse and foreground revalidation", async () => {
  let calls = 0, time = 1_000, current = deferred();
  const reader = createServiceAvailabilityReader({ load: () => { calls++; return current.promise; }, isCurrent: () => true, now: () => time });
  const off1 = reader.subscribe(() => {}), off2 = reader.subscribe(() => {});
  const promise = reader.refresh();
  assert.equal(reader.refresh(true), promise);
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(reader.getSnapshot().fetching, true);
  current.resolve(live);
  await promise;
  const flags = reader.getSnapshot().flags;
  assert.equal(flags.bbps, true);
  off1(); off2();
  const off3 = reader.subscribe(() => {});
  await reader.refresh();
  assert.equal(calls, 1);
  time += 15_001;
  current = deferred();
  const update = reader.refresh();
  await Promise.resolve();
  assert.equal(calls, 2);
  current.resolve(live);
  await update;
  assert.equal(reader.getSnapshot().flags, flags);
  current = deferred();
  const focus = reader.refreshObserved();
  await Promise.resolve();
  assert.equal(calls, 3);
  current.resolve(local);
  await focus;
  assert.equal(reader.getSnapshot().flags.bbps, false);
  off3();
  await reader.refreshObserved();
  assert.equal(calls, 3);
});

test("failed refresh clears flags, permits retry and ignores cancelled or old-session results", async () => {
  let current = deferred(), session = true, signal;
  const reader = createServiceAvailabilityReader({ load: s => { signal = s; return current.promise; }, isCurrent: () => session });
  let read = reader.refresh();
  current.resolve(live); await read;
  current = deferred(); read = reader.refresh(true); current.reject(new Error("network")); await read;
  assert.deepEqual(reader.getSnapshot().flags, {});
  assert.equal(reader.getSnapshot().status, "error");
  current = deferred(); read = reader.refresh(true); current.resolve(local); await read;
  assert.equal(reader.getSnapshot().status, "ready");
  current = deferred(); read = reader.refresh(true);
  await Promise.resolve();
  reader.invalidate("error");
  assert.equal(signal.aborted, true);
  current.resolve(live); await read;
  assert.deepEqual(reader.getSnapshot().flags, {});
  current = deferred(); read = reader.refresh(true); await Promise.resolve();
  session = false;
  current.resolve(live); await read;
  assert.deepEqual(reader.getSnapshot().flags, {});
});

test("financial KYC denial clears all payment availability and surfaces KYC state", async () => {
  const reader = createServiceAvailabilityReader({ load: async () => { throw { response: { status: 403, data: { code: "FINANCIAL_KYC_REQUIRED" } } }; }, isCurrent: () => true });
  await reader.refresh();
  assert.equal(reader.getSnapshot().status, "kyc");
  assert.deepEqual(reader.getSnapshot().flags, {});
});

test("explorer renders grouped selectable services and only the selected eligible payment action", async () => {
  const server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" });
  try {
    const { CustomerServicesContent } = await server.ssrLoadModule("/src/myapp/services/CustomerServicesPage.jsx");
    const render = (props, path = "/user/services") => renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [path] }, createElement(CustomerServicesContent, props)));
    const localMarkup = render({ approved: true, available: local });
    assert.match(localMarkup, /Money &amp; Transfers/);
    assert.match(localMarkup, /Bills &amp; Recharges/);
    assert.match(localMarkup, /aria-label="Search services"/);
    assert.match(localMarkup, /ptg-panel ptg-service-explorer/);
    assert.match(localMarkup, /href="\/user\/payments\/add-money"/);
    assert.doesNotMatch(localMarkup, /href="\/user\/payments\/dmt"/);
    assert.match(localMarkup, /id="service-BBPS"[^>]*aria-pressed="false"[^>]*data-service-state="unavailable"/);
    const unavailable = render({ approved: true, available: local }, "/user/services#service-BBPS");
    assert.match(unavailable, /id="service-BBPS"[^>]*aria-pressed="true"/);
    assert.doesNotMatch(unavailable, /href="\/user\/payments\//);
    assert.doesNotMatch(localMarkup, /href="\/user\/payments\/bbps"/);
    const liveMarkup = render({ approved: true, available: live }, "/user/services#service-BBPS");
    assert.match(liveMarkup, /id="service-BBPS"[^>]*aria-pressed="true"[^>]*data-service-state="available"/);
    assert.match(liveMarkup, /href="\/user\/payments\/bbps"/);
    assert.doesNotMatch(liveMarkup, /href="\/user\/payments\/add-money"/);
    const paymentOptions = render({ approved: true, available: live, addMoneyOptions: [{ gatewayCode: "PG1", name: "Gateway 1", modes: [{ settlementType: "T_PLUS_1", minimum: "100.00", maximum: "5000.00" }] }] });
    assert.match(paymentOptions, /T\+1 settlement/);
    assert.match(paymentOptions, /₹100\.00/);
    assert.match(paymentOptions, /₹5,000\.00/);
    assert.doesNotMatch(paymentOptions, /> Instant</);
    assert.doesNotMatch(liveMarkup, /href="\/user\/dashboard"/);
    const pending = render({ approved: true, availabilityStatus: "idle" });
    assert.match(pending, /Checking availability/);
    assert.doesNotMatch(pending, /href="\/user\/payments\//);
    const error = render({ approved: true, available: local, serviceStates: { bbps: "error" } });
    assert.match(error, /Temporarily unavailable/);
    assert.match(error, /href="\/user\/payments\/add-money"/);
    const denied = render({ approved: true, availabilityStatus: "kyc" });
    assert.match(denied, /KYC required/);
    assert.doesNotMatch(denied, /href="\/user\/payments\//);
  } finally { await server.close(); }
});

test("explorer selection honors deep links, search matches and default eligible service", () => {
  const context = { available: { addMoney: false, payout: true }, approved: true, availabilityStatus: "ready" };
  assert.equal(serviceFromHash("#service-BBPS"), bbps);
  assert.equal(serviceFromHash("#service-Mobile%20recharge").key, "Mobile recharge");
  assert.equal(serviceFromHash("#%"), null);
  assert.equal(selectExplorerService(customerServiceCatalog, null, context).key, "payout");
  assert.equal(selectExplorerService(customerServiceCatalog, "bbps", context), bbps);
  assert.equal(selectExplorerService([bbps], "payout", context), bbps);
  assert.equal(selectExplorerService([], "payout", context), null);
});

test("explorer amount options are backward compatible, validated and fail closed", async () => {
  const good = { gatewayCode: "PG1", name: "Gateway 1", modes: [{ settlementType: "INSTANT", minimum: "1.00", maximum: "20.00", secret: "private" }] };
  const payload = { ...live, addMoneyOptions: [good, null, { ...good, modes: [{ settlementType: "T_PLUS_1", minimum: "99.00", maximum: "1.00" }] }] };
  const expected = [{ gatewayCode: "PG1", name: "Gateway 1", modes: [{ settlementType: "INSTANT", minimum: "1.00", maximum: "20.00" }] }];
  assert.deepEqual(mapServiceAvailability(payload).addMoneyOptions, expected);
  assert.deepEqual(mapServiceAvailability(live).addMoneyOptions, []);
  assert.deepEqual(mapServiceAvailability({ ...payload, addMoney: false }).addMoneyOptions, []);
  let fail = false;
  const reader = createServiceAvailabilityReader({ load: async () => { if (fail) throw Error("network"); return payload; }, isCurrent: () => true });
  await reader.refresh();
  assert.deepEqual(reader.getSnapshot().addMoneyOptions, expected);
  fail = true;
  await reader.refresh(true);
  assert.deepEqual(reader.getSnapshot().addMoneyOptions, []);
  fail = false;
  await reader.refresh(true);
  reader.invalidate();
  assert.deepEqual(reader.getSnapshot().addMoneyOptions, []);
});
