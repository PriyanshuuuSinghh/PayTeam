import assert from "node:assert/strict";
import { test } from "node:test";
import { standardPayinGroups, transitionPayinOperators } from "./payinOperatorTransition.js";
import { PAYIN_OPERATOR_CODES } from "../schemes/serviceCatalogue.js";

const disabled = { type: "disabled" };
const standardRows = (serviceCode, approved = 0) => PAYIN_OPERATOR_CODES.map(operatorCode => ({
  serviceCode, serviceId: "7", operatorCode, approved,
}));
test("standard grouping is scoped to implemented Silver and Premium gateways", () => {
  const rows = [
    ...standardRows("Diamond 3"),
    ...standardRows("Payout"),
    ...standardRows("MTB"),
    ...standardRows("Diamond 4", 1),
  ];
  const groups = standardPayinGroups(rows);
  assert.deepEqual(groups.map(group => [group.code, group.pending]), [
    ["SILVER_PG_2", true], ["PREMIUM_PG_3", false],
  ]);
  assert.deepEqual(standardPayinGroups(rows.filter(row => row.operatorCode !== "CORPORATE")), []);
  const legacy = { serviceCode: "Diamond 4", serviceId: "7", operatorCode: "CFG_legacy", approved: 1 };
  assert.equal(standardPayinGroups([...rows, legacy]).find(group => group.code === "PREMIUM_PG_3").pending, true);
});

function fixture({ endpoint, enabled, missingPrice = false }) {
  const mappings = PAYIN_OPERATOR_CODES.map((code, index) => ({
    id: String(index + 1), operatorId: String(index + 1), code, operatorStatus: 1, status: 0,
  }));
  mappings.push({ id: "6", operatorId: "6", code: "CFG_legacy", operatorStatus: 1, status: 1 });
  const pricing = mappings.slice(0, missingPrice ? 4 : 5).map(row => ({
    operatorId: row.operatorId, charge: { type: "percentage", value: "1.5000" },
    cashback: disabled, commission: disabled, instantCharge: { type: "percentage", value: "0.5000" },
    coinsMultiplier: "1.0000",
  }));
  const writes = [];
  return { writes, connection: { async execute(sql, args) {
    if (sql.includes("FROM services WHERE")) return [[{ id: "7", status: 1 }]];
    if (sql.includes("FROM payment_gateway_configs")) return [[{ enabled, endpoint_suffix: endpoint }]];
    if (sql.includes("FROM service_operators m")) return [mappings];
    if (sql.includes("FROM schemes s JOIN scheme_versions")) return [[{ schemeId: "1", schemeName: "Default", versionId: "24" }]];
    if (sql.includes("FROM scheme_operator_pricing")) return [pricing];
    if (sql.startsWith("UPDATE service_operators")) { writes.push({ sql, args }); return [{ affectedRows: 1 }]; }
    assert.fail("Unexpected query: " + sql);
  } } };
}

test("Premium catalogue can transition while checkout stays explicitly disabled", async t => {
  const previous = process.env.NIXASOFT_PREMIUM_PG3_ENABLED;
  process.env.NIXASOFT_PREMIUM_PG3_ENABLED = "false";
  t.after(() => {
    if (previous === undefined) delete process.env.NIXASOFT_PREMIUM_PG3_ENABLED;
    else process.env.NIXASOFT_PREMIUM_PG3_ENABLED = previous;
  });
  const { connection, writes } = fixture({ endpoint: "premium-pg-3", enabled: 0 });
  const preview = await transitionPayinOperators(connection, "PREMIUM_PG_3");
  assert.equal(preview.preparation, true);
  assert.deepEqual(preview.blockers, []);
  assert.equal(writes.length, 0);
  const result = await transitionPayinOperators(connection, "PREMIUM_PG_3", { apply: true });
  assert.equal(result.changed, true);
  assert.equal(writes.length, 6);
  assert.ok(writes.every(write => write.sql.includes("WHERE service_id = ? AND id = ?") && write.args.at(-2) === "7"));
});

test("unconfirmed Silver policy does not retire old methods or activate staged mappings", async t => {
  const previous = process.env.PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED;
  delete process.env.PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED;
  t.after(() => {
    if (previous !== undefined) process.env.PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED = previous;
    else delete process.env.PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED;
  });
  const { connection, writes } = fixture({ endpoint: "nixa-silver-5", enabled: 1 });
  const result = await transitionPayinOperators(connection, "SILVER_PG_5", { apply: true });
  assert.ok(result.blockers.some(message => message.includes("Confirmed provider mode map")));
  assert.equal(result.changed, false);
  assert.equal(writes.length, 0);
});

test("missing published pricing prevents every mapping change", async t => {
  const previous = process.env.NIXASOFT_PREMIUM_PG3_ENABLED;
  process.env.NIXASOFT_PREMIUM_PG3_ENABLED = "false";
  t.after(() => {
    if (previous === undefined) delete process.env.NIXASOFT_PREMIUM_PG3_ENABLED;
    else process.env.NIXASOFT_PREMIUM_PG3_ENABLED = previous;
  });
  const { connection, writes } = fixture({ endpoint: "premium-pg-3", enabled: 0, missingPrice: true });
  const result = await transitionPayinOperators(connection, "PREMIUM_PG_3", { apply: true });
  assert.ok(result.blockers.some(message => message.includes("CORPORATE")));
  assert.equal(writes.length, 0);
});

test("Silver 1 catalogue activation with database checkout disabled cannot activate checkout even with transport enabled", async t=>{
  const previous=process.env.NIXASOFT_SILVER_PG_1_ENABLED;
  process.env.NIXASOFT_SILVER_PG_1_ENABLED="true";
  t.after(()=>{if(previous===undefined)delete process.env.NIXASOFT_SILVER_PG_1_ENABLED;else process.env.NIXASOFT_SILVER_PG_1_ENABLED=previous;});
  const {connection,writes}=fixture({endpoint:"nixa-silver-1",enabled:0});
  const result=await transitionPayinOperators(connection,"SILVER_PG_1",{apply:true});
  assert.equal(result.preparation,true);assert.equal(result.changed,true);assert.equal(writes.length,6);
});
