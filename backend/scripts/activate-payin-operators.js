// Transactional cutover of one pay-in service. Dry-run by default.
// Usage: node scripts/activate-payin-operators.js GATEWAY_CODE [--apply]
// Never enable a payment gateway or change scheme pricing in this script.
import pool from "../src/config/db.js";
import { PAYIN_OPERATOR_CODES } from "../src/modules/schemes/serviceCatalogue.js";
import { getPayinGateway, gatewayReady, payinPolicyEnv } from "../src/modules/payments/payinGateways.js";
import { readCheckoutPolicy, assertMappedMethods } from "../src/modules/payments/shared/checkoutPolicy.js";
import { parseActivePricing } from "../src/modules/scheme-management/schemePricing.validator.js";

let connection;
try {
  const [code, option, ...rest] = process.argv.slice(2);
  if (rest.length || (option !== undefined && option !== "--apply") || !getPayinGateway(code)) {
    throw new Error("Specify SILVER_PG_2, SILVER_PG_3, SILVER_PG_5 or PREMIUM_PG_3, optionally followed by --apply");
  }
  const apply = option === "--apply";
  const profile = getPayinGateway(code);
  const config = pool.getDatabaseConfig();
  if (config.database !== "payteam_kyc") throw new Error("Unexpected database");
  if (!["localhost", "127.0.0.1", "::1"].includes(config.host) &&
      (!config.ssl?.ca || config.ssl.rejectUnauthorized !== true)) throw new Error("Remote MySQL requires a trusted CA");
  connection = await pool.getConnection();
  await connection.beginTransaction();
  const [[service]] = await connection.execute(
    "SELECT CAST(id AS CHAR) AS id, status FROM services WHERE code = ? FOR UPDATE", [profile.service]);
  if (!service || Number(service.status) !== 1) throw new Error("Master service is missing or inactive");
  const [[gateway]] = await connection.execute(
    "SELECT enabled, endpoint_suffix FROM payment_gateway_configs WHERE gateway_code = ? FOR UPDATE", [code]);
  if (!gateway || gateway.endpoint_suffix !== profile.endpoint) throw new Error("Gateway registration mismatch");
  const [mappings] = await connection.execute(
    "SELECT CAST(m.id AS CHAR) AS id, CAST(o.id AS CHAR) AS operatorId, o.code, o.status AS operatorStatus, m.status FROM service_operators m JOIN operators o ON o.id = m.operator_id WHERE m.service_id = ? FOR UPDATE",
    [service.id]);
  const selected = PAYIN_OPERATOR_CODES.map(operatorCode => mappings.find(row => row.code === operatorCode));
  if (selected.some(row => !row || Number(row.operatorStatus) !== 1)) {
    throw new Error("All five master operators and service mappings must exist; run preparation first");
  }
  const [versions] = await connection.execute(
    "SELECT CAST(s.id AS CHAR) AS schemeId, s.name AS schemeName, CAST(v.id AS CHAR) AS versionId FROM schemes s JOIN scheme_versions v ON v.scheme_id = s.id AND v.status = 'published' AND v.published_at IS NOT NULL AND v.published_by IS NOT NULL JOIN scheme_services ss ON ss.scheme_version_id = v.id AND ss.service_id = ? AND ss.status = 1 WHERE s.status = 1 ORDER BY s.id FOR UPDATE",
    [service.id]);
  const blockers = [];
  if (!versions.length) blockers.push("No active scheme has this service enabled in a published version");
  if (new Set(versions.map(row => row.schemeId)).size !== versions.length) blockers.push("Multiple published versions detected for a scheme");
  const report = [];
  for (const version of versions) {
    const [prices] = await connection.execute(
      "SELECT CAST(operator_id AS CHAR) AS operatorId, charge, cashback, commission, instant_charge AS instantCharge, coins_multiplier AS coinsMultiplier FROM scheme_operator_pricing WHERE scheme_version_id = ? AND service_id = ? FOR UPDATE",
      [version.versionId, service.id]);
    for (const operator of selected) {
      const row = prices.find(price => price.operatorId === operator.operatorId);
      let valid = false;
      try {
        if (row) {
          const { operatorId, ...rules } = row;
          const pricing = parseActivePricing(rules);
          valid = pricing.cashback.type === "disabled";
        }
      } catch { /* invalid or missing pricing */ }
      report.push({ scheme: version.schemeName, version: version.versionId, operator: operator.code, publishedPricing: valid ? "valid" : "missing/invalid", mapping: Number(operator.status) === 1 ? "active" : "staged" });
      if (!valid) blockers.push(version.schemeName + " / " + operator.code + ": publish valid pricing");
    }
  }
  // Premium 3 may finish catalogue setup while explicitly disabled at BOTH
  // layers. This cannot activate checkout or permit any wallet credit.
  const preparation = code === "PREMIUM_PG_3" && Number(gateway.enabled) === 0 &&
    process.env.NIXASOFT_PREMIUM_PG3_ENABLED === "false";
  if (!preparation) {
    if (Number(gateway.enabled) !== 1 || !gatewayReady(code)) blockers.push("Gateway runtime is not ready; verify its existing provider configuration");
    try {
      const policy = readCheckoutPolicy(payinPolicyEnv(code));
      if (policy.uniformOperatorCodes) throw new Error("Uniform pricing is not allowed for this transition");
      assertMappedMethods(selected.map(row => ({ operator: { code: row.code } })), policy);
    } catch {
      blockers.push("Confirmed provider mode map must cover exactly UPI, VISA, RUPAY, MASTERCARD and CORPORATE; do not guess provider values");
    }
  }
  console.table(report);
  console.table(mappings.map(row => ({ operator: row.code, current: Number(row.status), target: PAYIN_OPERATOR_CODES.includes(row.code) ? 1 : 0 })));
  if (blockers.length) {
    for (const blocker of blockers) console.log("BLOCKED:", blocker);
    await connection.rollback();
    process.exitCode = 1;
  } else if (apply) {
    // Scope every update to this service. Never update the global operator status
    // or delete a mapping, a scheme price, or any historical payment.
    for (const row of mappings) {
      const index = PAYIN_OPERATOR_CODES.indexOf(row.code);
      if (index === -1) {
        await connection.execute("UPDATE service_operators SET status = 0 WHERE service_id = ? AND id = ?", [service.id, row.id]);
      } else {
        await connection.execute("UPDATE service_operators SET status = 1, display_order = ? WHERE service_id = ? AND id = ?", [index + 1, service.id, row.id]);
      }
    }
    await connection.commit();
    console.log(preparation ? "Five catalogue mappings activated. Premium 3 checkout remains disabled." : "Five operator mappings activated; legacy mappings retired for this service only.");
  } else {
    await connection.rollback();
    console.log(preparation ? "Ready for catalogue activation only (checkout stays disabled)." : "Ready for operator cutover.");
    console.log("No changes made. Use --apply after reviewing the plan.");
  }
} catch (error) {
  if (connection) await connection.rollback().catch(() => {});
  console.error("Operator activation stopped:", error.code || error.message);
  process.exitCode = 1;
} finally {
  if (connection) connection.release();
  await pool.end();
}
