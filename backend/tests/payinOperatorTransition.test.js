import assert from "node:assert/strict";
import { test } from "node:test";
import {
  standardPayinGroups,
  transitionPayinOperators,
} from "../src/modules/scheme-management/payinOperatorTransition.js";
import { PAYIN_OPERATOR_CODES } from "../src/modules/schemes/serviceCatalogue.js";

const disabled = { type: "disabled" };
const standardRows = (serviceCode, approved = 0) =>
  PAYIN_OPERATOR_CODES.map((operatorCode) => ({
    serviceCode,
    serviceId: "7",
    operatorCode,
    approved,
  }));
test("standard grouping is scoped to implemented Silver and Premium gateways", () => {
  const rows = [
    ...standardRows("Diamond 3"),
    ...standardRows("Payout"),
    ...standardRows("MTB"),
    ...standardRows("Diamond 4", 1),
  ];
  const groups = standardPayinGroups(rows);
  assert.deepEqual(
    groups.map((group) => [group.code, group.pending]),
    [
      ["SILVER_PG_2", true],
      ["PREMIUM_PG_3", false],
    ],
  );
  assert.deepEqual(
    standardPayinGroups(rows.filter((row) => row.operatorCode !== "CORPORATE")),
    [],
  );
  const legacy = {
    serviceCode: "Diamond 4",
    serviceId: "7",
    operatorCode: "CFG_legacy",
    approved: 1,
  };
  assert.equal(
    standardPayinGroups([...rows, legacy]).find(
      (group) => group.code === "PREMIUM_PG_3",
    ).pending,
    true,
  );
});

function fixture({ endpoint, enabled, missingPrice = false }) {
  const mappings = PAYIN_OPERATOR_CODES.map((code, index) => ({
    id: String(index + 1),
    operatorId: String(index + 1),
    code,
    operatorStatus: 1,
    status: 0,
  }));
  mappings.push({
    id: "6",
    operatorId: "6",
    code: "CFG_legacy",
    operatorStatus: 1,
    status: 1,
  });
  const pricing = mappings.slice(0, missingPrice ? 4 : 5).map((row) => ({
    operatorId: row.operatorId,
    charge: { type: "percentage", value: "1.5000" },
    cashback: disabled,
    commission: disabled,
    instantCharge: { type: "percentage", value: "0.5000" },
    coinsMultiplier: "1.0000",
  }));
  const writes = [];
  return {
    writes,
    connection: {
      async execute(sql, args) {
        if (sql.includes("FROM services WHERE"))
          return [[{ id: "7", status: 1 }]];
        if (sql.includes("FROM payment_gateway_configs"))
          return [[{ enabled, endpoint_suffix: endpoint }]];
        if (sql.includes("FROM service_operators m")) return [mappings];
        if (sql.includes("FROM schemes s JOIN scheme_versions"))
          return [[{ schemeId: "1", schemeName: "Default", versionId: "24" }]];
        if (sql.includes("FROM scheme_operator_pricing")) return [pricing];
        if (sql.startsWith("UPDATE payment_gateway_configs")) {
          writes.push({ sql, args });
          return [{ affectedRows: 1 }];
        }
        if (sql.startsWith("UPDATE service_operators")) {
          writes.push({ sql, args });
          return [{ affectedRows: 1 }];
        }
        assert.fail("Unexpected query: " + sql);
      },
    },
  };
}

test("Premium catalogue can transition while checkout stays explicitly disabled", async (t) => {
  const previous = process.env.NIXASOFT_PREMIUM_PG3_ENABLED;
  process.env.NIXASOFT_PREMIUM_PG3_ENABLED = "false";
  t.after(() => {
    if (previous === undefined) delete process.env.NIXASOFT_PREMIUM_PG3_ENABLED;
    else process.env.NIXASOFT_PREMIUM_PG3_ENABLED = previous;
  });
  const { connection, writes } = fixture({
    endpoint: "premium-pg-3",
    enabled: 0,
  });
  const preview = await transitionPayinOperators(connection, "PREMIUM_PG_3");
  assert.equal(preview.preparation, true);
  assert.deepEqual(preview.blockers, []);
  assert.equal(writes.length, 0);
  const result = await transitionPayinOperators(connection, "PREMIUM_PG_3", {
    apply: true,
  });
  assert.equal(result.changed, true);
  assert.equal(writes.length, 6);
  assert.ok(
    writes.every(
      (write) =>
        write.sql.includes("WHERE service_id = ? AND id = ?") &&
        write.args.at(-2) === "7",
    ),
  );
});

test("unconfirmed Silver policy does not retire old methods or activate staged mappings", async (t) => {
  const previous = process.env.PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED;
  delete process.env.PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED;
  t.after(() => {
    if (previous !== undefined)
      process.env.PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED = previous;
    else delete process.env.PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED;
  });
  const { connection, writes } = fixture({
    endpoint: "nixa-silver-5",
    enabled: 1,
  });
  const result = await transitionPayinOperators(connection, "SILVER_PG_5", {
    apply: true,
  });
  assert.ok(
    result.blockers.some((message) =>
      message.includes("Confirmed provider mode map"),
    ),
  );
  assert.equal(result.changed, false);
  assert.equal(writes.length, 0);
});

test("missing published pricing prevents every mapping change", async (t) => {
  const previous = process.env.NIXASOFT_PREMIUM_PG3_ENABLED;
  process.env.NIXASOFT_PREMIUM_PG3_ENABLED = "false";
  t.after(() => {
    if (previous === undefined) delete process.env.NIXASOFT_PREMIUM_PG3_ENABLED;
    else process.env.NIXASOFT_PREMIUM_PG3_ENABLED = previous;
  });
  const { connection, writes } = fixture({
    endpoint: "premium-pg-3",
    enabled: 0,
    missingPrice: true,
  });
  const result = await transitionPayinOperators(connection, "PREMIUM_PG_3", {
    apply: true,
  });
  assert.ok(result.blockers.some((message) => message.includes("CORPORATE")));
  assert.equal(writes.length, 0);
});

test("Silver 1 catalogue activation with database checkout disabled cannot activate checkout even with transport enabled", async (t) => {
  const previous = process.env.NIXASOFT_SILVER_PG_1_ENABLED;
  process.env.NIXASOFT_SILVER_PG_1_ENABLED = "true";
  t.after(() => {
    if (previous === undefined) delete process.env.NIXASOFT_SILVER_PG_1_ENABLED;
    else process.env.NIXASOFT_SILVER_PG_1_ENABLED = previous;
  });
  const { connection, writes } = fixture({
    endpoint: "nixa-silver-1",
    enabled: 0,
  });
  const result = await transitionPayinOperators(connection, "SILVER_PG_1", {
    apply: true,
  });
  assert.equal(result.preparation, true);
  assert.equal(result.changed, true);
  assert.equal(writes.length, 6);
});

test("reviewed Silver 1 publication activates only a verified provider with complete published pricing", async (t) => {
  const env = {
    APP_ENV: "development",
    NODE_ENV: "development",
    PAYTEAM_PAYIN_ROUTES_ENABLED: "true",
    NIXASOFT_SILVER_PG_1_ENABLED: "true",
    NIXASOFT_SILVER_PG_1_API_TOKEN: "synthetic-token",
    NIXASOFT_SILVER_PG_1_STATUS_SERVICE: "Silver-1",
    NIXASOFT_SILVER_PG_1_CHECKOUT_ALLOWED_HOSTS: "checkout.test",
    NIXASOFT_SILVER_PG_1_REDIRECT_URL:
      "http://localhost:5173/user/payments/invoice",
    NIXASOFT_SILVER_PG_1_SETTLEMENT_CONFIRMED: "true",
    PAYTEAM_PG1_CHECKOUT_METHODS_CONFIRMED: "true",
    PAYTEAM_PG1_UNIFORM_OPERATOR_CODES: "",
    PAYTEAM_PG1_PROVIDER_MODE_MAP: JSON.stringify(
      Object.fromEntries(
        PAYIN_OPERATOR_CODES.map((code) => ["synthetic-" + code, code]),
      ),
    ),
    PAYTEAM_PG1_MIN_AMOUNT: "100",
    PAYTEAM_PG1_MAX_AMOUNT: "5000",
    PAYTEAM_PG1_T1_MIN_DELAY_HOURS: "24",
  };
  const old = Object.fromEntries(
    Object.keys(env).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const noReview = fixture({ endpoint: "nixa-silver-1", enabled: 0 });
  assert.equal(
    (
      await transitionPayinOperators(noReview.connection, "SILVER_PG_1", {
        apply: true,
      })
    ).activated,
    false,
  );
  assert.ok(
    noReview.writes.every(
      (write) => !write.sql.includes("UPDATE payment_gateway_configs"),
    ),
  );
  const incomplete = fixture({
    endpoint: "nixa-silver-1",
    enabled: 0,
    missingPrice: true,
  });
  assert.equal(
    (
      await transitionPayinOperators(incomplete.connection, "SILVER_PG_1", {
        apply: true,
        activateSilver1: true,
      })
    ).activated,
    false,
  );
  assert.equal(incomplete.writes.length, 0);
  const ready = fixture({ endpoint: "nixa-silver-1", enabled: 0 });
  assert.equal(
    (
      await transitionPayinOperators(ready.connection, "SILVER_PG_1", {
        apply: true,
        activateSilver1: true,
      })
    ).activated,
    true,
  );
  assert.equal(
    ready.writes.filter((write) =>
      write.sql.includes("UPDATE payment_gateway_configs"),
    ).length,
    1,
  );
  process.env.NIXASOFT_SILVER_PG_1_SETTLEMENT_CONFIRMED = "false";
  const unverified = fixture({ endpoint: "nixa-silver-1", enabled: 0 });
  assert.equal(
    (
      await transitionPayinOperators(unverified.connection, "SILVER_PG_1", {
        apply: true,
        activateSilver1: true,
      })
    ).activated,
    false,
  );
  const extraKeys = [
    "PAYTEAM_PG1_CALLBACK_PRICING",
    "PAYTEAM_PG1_CALLBACK_METHODS_CONFIRMED",
    "PAYTEAM_PG1_CORPORATE_SUBTYPES",
  ];
  const extra = Object.fromEntries(
    extraKeys.map((key) => [key, process.env[key]]),
  );
  t.after(() => {
    for (const [key, value] of Object.entries(extra)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, {
    PAYTEAM_PG1_CALLBACK_PRICING: "true",
    PAYTEAM_PG1_CALLBACK_METHODS_CONFIRMED: "false",
    PAYTEAM_PG1_CORPORATE_SUBTYPES: "",
    PAYTEAM_PG1_CHECKOUT_METHODS_CONFIRMED: "false",
    PAYTEAM_PG1_PROVIDER_MODE_MAP: "{}",
  });
  const dev = fixture({ endpoint: "nixa-silver-1", enabled: 0 });
  assert.equal(
    (
      await transitionPayinOperators(dev.connection, "SILVER_PG_1", {
        apply: true,
        activateSilver1: true,
      })
    ).activated,
    true,
  );
  process.env.APP_ENV = "production";
  process.env.NODE_ENV = "production";
  const prod = fixture({ endpoint: "nixa-silver-1", enabled: 0 });
  assert.equal(
    (
      await transitionPayinOperators(prod.connection, "SILVER_PG_1", {
        apply: true,
        activateSilver1: true,
      })
    ).activated,
    false,
  );
});


test("explicit activation includes the candidate published scheme and rejects a missing candidate", async () => {
  const { connection, writes } = fixture({ endpoint: "nixa-silver-1", enabled: 0 });
  const execute = connection.execute.bind(connection);
  let checked = false;
  connection.execute = async (sql, args) => {
    if (sql.includes("FROM schemes s JOIN scheme_versions")) {
      checked = true;
      assert.match(sql, /OR \(s\.id = \? AND v\.id = \?\)/);
      assert.deepEqual(args.slice(-2), ["999", "999"]);
    }
    return execute(sql, args);
  };
  const result = await transitionPayinOperators(connection, "SILVER_PG_1", {
    apply: true,
    candidate: { schemeId: "999", versionId: "999" },
  });
  assert.equal(checked, true);
  assert.ok(result.blockers.some((message) => message.includes("requested scheme")));
  assert.equal(writes.length, 0);
});


test("legacy commission values do not prevent an otherwise valid operator transition", async (t) => {
  const old = process.env.NIXASOFT_PREMIUM_PG3_ENABLED;
  process.env.NIXASOFT_PREMIUM_PG3_ENABLED = "false";
  t.after(() => {
    if (old === undefined) delete process.env.NIXASOFT_PREMIUM_PG3_ENABLED;
    else process.env.NIXASOFT_PREMIUM_PG3_ENABLED = old;
  });
  const { connection, writes } = fixture({ endpoint: "premium-pg-3", enabled: 0 });
  const execute = connection.execute.bind(connection);
  connection.execute = async (sql, args) => {
    const result = await execute(sql, args);
    if (sql.includes("FROM scheme_operator_pricing"))
      return [result[0].map((row) => ({ ...row, commission: { type: "percentage", value: "2.00" } }))];
    return result;
  };
  const result = await transitionPayinOperators(connection, "PREMIUM_PG_3", { apply: true });
  assert.deepEqual(result.blockers, []);
  assert.equal(result.changed, true);
  assert.equal(writes.length, 6);
});
