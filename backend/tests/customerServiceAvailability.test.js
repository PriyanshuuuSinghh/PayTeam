import assert from "node:assert/strict";
import test from "node:test";
import { projectCustomerServiceAvailability } from "../src/modules/payments/shared/customerServiceAvailability.js";

const ok = value => ({ status: "fulfilled", value });
const rejected = code => ({ status: "rejected", reason: { code, message: "secret provider details" } });

test("legacy booleans are retained and BBPS follows actual configuration and pricing", () => {
  const localhost = projectCustomerServiceAvailability({ money: ok([{}]), bill: ok(false), transfer: ok(true) });
  assert.deepEqual(localhost, { addMoney: true, bbps: false, payout: true, addMoneyOptions: [], serviceStates: { addMoney: "available", bbps: "unavailable", payout: "available" } });
  const configured = projectCustomerServiceAvailability({ money: ok([]), bill: ok({ pricing: {} }), transfer: ok(false) });
  assert.deepEqual(configured, { addMoney: false, bbps: true, payout: false, addMoneyOptions: [], serviceStates: { addMoney: "unavailable", bbps: "available", payout: "unavailable" } });
});

test("individual read failures are isolated and distinguish known disabled schemes without exposing diagnostics", () => {
  for (const code of ["BBPS_SCHEME_INACTIVE", "BBPS_PRICING_REQUIRED", "BBPS_PRICING_INVALID"]) {
    const result = projectCustomerServiceAvailability({ money: rejected("ETIMEDOUT"), bill: rejected(code), transfer: ok(true) });
    assert.deepEqual(result, { addMoney: false, bbps: false, payout: true, addMoneyOptions: [], serviceStates: { addMoney: "error", bbps: "unavailable", payout: "available" } });
    assert.doesNotMatch(JSON.stringify(result), /secret|ETIMEDOUT|BBPS_/);
  }
  assert.equal(projectCustomerServiceAvailability({ money: ok([]), bill: rejected("ER_NO_SUCH_TABLE"), transfer: ok(false) }).serviceStates.bbps, "error");
});

test("only configured gateway modes and valid bounds enter the explorer projection", () => {
  const modes = [
    { settlementType: "T_PLUS_1", minimum: "100.00", maximum: "5000.00", methods: [{ secret: "private" }] },
    { settlementType: "INSTANT", minimum: "900.00", maximum: "10.00" },
    { settlementType: "INVALID", minimum: "1.00", maximum: "10.00" },
    null,
  ];
  const result = projectCustomerServiceAvailability({
    money: ok([
      { gatewayCode: "PG1", name: "Gateway 1", available: true, modes, secret: "private" },
      { gatewayCode: "PG2", name: "Gateway 2", available: false, modes },
    ]),
    bill: ok(true), transfer: ok(true),
  });
  assert.equal(result.addMoney, true);
  assert.equal(result.bbps, true);
  assert.equal(result.payout, true);
  assert.deepEqual(result.addMoneyOptions, [{ gatewayCode: "PG1", name: "Gateway 1", modes: [
    { settlementType: "T_PLUS_1", minimum: "100.00", maximum: "5000.00" },
  ] }]);
  assert.doesNotMatch(JSON.stringify(result), /private|secret|methods|PG2/);
});
