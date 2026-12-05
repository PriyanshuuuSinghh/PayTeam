import assert from "node:assert/strict";
import test from "node:test";
import { applicableDisplayModes, publishedSelectionChange, watchPublishedRates } from "./publishedRates.js";

const gateway = (code, rate, available = true) => ({
  gatewayCode: code, available,
  modes: [{ settlementType: "INSTANT", minimum: "100.00", maximum: "100000.00",
    methods: [{ operator: { code: "VISA" }, charge: { type: "percentage", value: rate },
      instantCharge: { type: "percentage", value: "0.5000" }, coinsMultiplier: "1.0000" }] }],
});
const initial = [gateway("A", "1.5000"), gateway("B", "2.0000")];
test("only changes to the selected offer invalidate the reviewed pricing", () => {
  assert.equal(publishedSelectionChange(initial, structuredClone(initial), "A", "INSTANT"), null);
  assert.equal(publishedSelectionChange(initial, [initial[0], gateway("B", "3.0000")], "A", "INSTANT"), null);
  assert.equal(publishedSelectionChange(initial, [gateway("A", "2.5000"), initial[1]], "A", "INSTANT"), "rates");
  const updated = structuredClone(initial);
  updated[0].modes[0].methods[0].coinsMultiplier = "2.0000";
  assert.equal(publishedSelectionChange(initial, updated, "A", "INSTANT"), "rates");
  updated[0].modes[0].methods[0].instantCharge.value = "1.0000";
  assert.equal(publishedSelectionChange(initial, updated, "A", "INSTANT"), "rates");
});
test("withdrawn gateways and loading modes invalidate the appropriate selection", () => {
  assert.equal(publishedSelectionChange(initial, [initial[1]], "A", "INSTANT"), "gateway");
  assert.equal(publishedSelectionChange(initial, [gateway("A", "1.5000", false)], "A", "INSTANT"), "gateway");
  assert.equal(publishedSelectionChange(initial, [{ ...initial[0], modes: [] }], "A", "INSTANT"), "mode");
  assert.equal(publishedSelectionChange(initial, [], "", ""), null);
});
test("rate watcher refreshes on visible returns and removes all listeners", () => {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  let calls = 0;
  const stop = watchPublishedRates(win, doc, () => calls++);
  win.dispatchEvent(new Event("focus"));
  doc.visibilityState = "hidden";
  doc.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("focus"));
  assert.equal(calls, 1);
  doc.visibilityState = "visible";
  doc.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("pageshow"));
  assert.equal(calls, 3);
  stop();
  win.dispatchEvent(new Event("focus"));
  doc.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("pageshow"));
  assert.equal(calls, 3);
});

test("only payable rates are displayed, and uniform legacy methods use one honest label", () => {
  const legacy = gateway("A", "1.5000");
  legacy.modes[0].uniformPricing = true;
  const rate = legacy.modes[0].methods[0];
  legacy.modes[0].methods = [
    { ...rate, operator: { code: "CFG_credit", name: "Credit card" } },
    { ...rate, operator: { code: "CFG_debit", name: "Debit card" } },
  ];
  legacy.publishedModes = [gateway("A", "9.0000").modes[0]];
  const displayed = applicableDisplayModes(legacy);
  assert.equal(displayed[0].methods.length, 1);
  assert.equal(displayed[0].methods[0].operator.name, "All payment methods");
  assert.equal(displayed[0].methods[0].charge.value, "1.5000");
  assert.equal(legacy.modes[0].methods.length, 2);
  assert.deepEqual(applicableDisplayModes({ ...legacy, available: false }), []);
  legacy.modes[0].methods[1] = { ...legacy.modes[0].methods[1], coinsMultiplier: "2.0000" };
  assert.equal(applicableDisplayModes(legacy)[0].methods.length, 2);
});
test("standard operator prices remain individual and appear in the approved order", () => {
  const offer = gateway("A", "1.5000");
  const method = offer.modes[0].methods[0];
  offer.modes[0].uniformPricing = true;
  offer.modes[0].methods = ["CORPORATE", "RUPAY", "MASTERCARD", "VISA", "UPI"].map(code => ({ ...method, operator: { code } }));
  assert.deepEqual(applicableDisplayModes(offer)[0].methods.map(item => item.operator.code),
    ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"]);
});
