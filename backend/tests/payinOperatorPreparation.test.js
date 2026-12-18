import assert from "node:assert/strict";
import { test } from "node:test";
import pricingModel from "../src/modules/scheme-management/schemePricing.model.js";
import { PAYIN_OPERATOR_CODES } from "../src/modules/schemes/serviceCatalogue.js";

test("Silver 1 standard mappings are staged once without changing existing mappings", async () => {
  const rows = PAYIN_OPERATOR_CODES.map((code, i) => ({
    id: String(i + 1),
    code,
    status: 1,
    operatorType:
      code === "UPI"
        ? "TRANSFER_CHANNEL"
        : code === "CORPORATE"
          ? "PAYMENT_METHOD"
          : "CARD_NETWORK",
  }));
  const mapped = new Set(["1"]);
  const connection = {
    async execute(sql, args) {
      if (sql.includes("FROM operators WHERE code IN")) return [rows];
      if (sql.includes("SELECT id FROM service_operators"))
        return [mapped.has(args[1]) ? [{ id: 1 }] : []];
      if (sql.includes("INSERT INTO service_operators")) {
        assert.equal(args[0], "7");
        assert.match(sql, /, 0\)/);
        mapped.add(args[1]);
        return [{ affectedRows: 1 }];
      }
      assert.fail("Unexpected query: " + sql);
    },
  };
  assert.deepEqual(
    await pricingModel.prepareStandardPayinMappings(connection, "7"),
    PAYIN_OPERATOR_CODES.slice(1),
  );
  assert.deepEqual(
    await pricingModel.prepareStandardPayinMappings(connection, "7"),
    [],
  );
});

test("invalid standard operator is rejected before mappings are inserted", async () => {
  const rows = PAYIN_OPERATOR_CODES.map((code, i) => ({
    id: String(i + 1),
    code,
    status: 0,
    operatorType: "PAYMENT_METHOD",
  }));
  const connection = {
    async execute(sql) {
      assert.match(sql, /FROM operators WHERE code IN/);
      return [rows];
    },
  };
  await assert.rejects(
    pricingModel.prepareStandardPayinMappings(connection, "7"),
    { statusCode: 409 },
  );
});
