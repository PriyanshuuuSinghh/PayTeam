import assert from "node:assert/strict";
import test from "node:test";
import { applicableDisplayModes, publishedSelectionChange, watchPublishedRates, paymentFlowStep } from "../../../../src/features/payments/add-money/publishedRates.js";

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

test("legacy methods are not collapsed or relabeled as standard rates", () => {
  const legacy = gateway("A", "1.5000");
  legacy.modes[0].methods[0].operator.code = "CFG_credit";
  assert.deepEqual(applicableDisplayModes(legacy), []);
  assert.deepEqual(applicableDisplayModes({ ...legacy, available: false }), []);
});
test("standard operator prices remain individual and appear in the approved order", () => {
  const offer = gateway("A", "1.5000");
  const method = offer.modes[0].methods[0];
  offer.displayModes = [{ ...offer.modes[0], methods: ["CORPORATE", "RUPAY", "MASTERCARD", "VISA", "UPI"].map(code => ({ ...method, operator: { code } })) }];
  assert.deepEqual(applicableDisplayModes(offer)[0].methods.map(item => item.operator.code),
    ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"]);
  assert.deepEqual(applicableDisplayModes({ ...offer, displayModes: [] }), []);
});

test("payment flow advances only with an available gateway and current server quote", () => {
  const selectedGateway = gateway("A", "1.5000");
  const selectedMode = selectedGateway.modes[0];
  const quote = { gatewayCode: "A", settlementType: "INSTANT" };
  const state = { choosingGateway: false, selectedGateway, selectedMode, quote };
  assert.equal(paymentFlowStep({...state, choosingGateway: true}),1);
  assert.equal(paymentFlowStep({...state, selectedGateway: undefined}),1);
  assert.equal(paymentFlowStep({...state, selectedGateway: {...selectedGateway, available:false}}),1);
  assert.equal(paymentFlowStep({...state, quote:null}),2);
  assert.equal(paymentFlowStep({...state, selectedMode:undefined}),2);
  assert.equal(paymentFlowStep({...state, quote:{...quote,gatewayCode:"B"}}),2);
  assert.equal(paymentFlowStep({...state, quote:{...quote,settlementType:"T_PLUS_1"}}),2);
  assert.equal(paymentFlowStep(state),3);
});
