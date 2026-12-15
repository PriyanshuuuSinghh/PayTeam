// Stage the mentor-approved operator list without changing live eligibility.
// Usage: node scripts/prepare-payin-operators.js [--apply]
// Never activate a mapping or rewrite published prices in this script.
import pool from "../src/config/db.js";
import {
  PAYIN_OPERATOR_CODES,
  SERVICE_CATALOGUE,
} from "../src/modules/schemes/serviceCatalogue.js";

const args = process.argv.slice(2);
const selected = args.filter((arg) => arg !== "--apply");
const targetGateways = new Set(
  selected.length
    ? selected
    : ["SILVER_PG_2", "SILVER_PG_3", "SILVER_PG_5", "PREMIUM_PG_3"],
);
const services = SERVICE_CATALOGUE.filter((service) =>
  targetGateways.has(service.gateway),
);
const expectedTypes = {
  UPI: "TRANSFER_CHANNEL",
  VISA: "CARD_NETWORK",
  RUPAY: "CARD_NETWORK",
  MASTERCARD: "CARD_NETWORK",
  CORPORATE: "PAYMENT_METHOD",
};
let connection;
try {
  if (
    selected.length > 1 ||
    args.filter((arg) => arg === "--apply").length > 1 ||
    selected.some((arg) => arg !== "SILVER_PG_1")
  )
    throw new Error(
      "Usage: prepare-payin-operators.js [SILVER_PG_1] [--apply]",
    );
  const apply = args.includes("--apply");
  const config = pool.getDatabaseConfig();
  if (config.database !== "payteam_kyc") throw new Error("Unexpected database");
  if (
    !["localhost", "127.0.0.1", "::1"].includes(config.host) &&
    (!config.ssl?.ca || config.ssl.rejectUnauthorized !== true)
  )
    throw new Error("Remote MySQL requires a trusted CA");
  connection = await pool.getConnection();
  await connection.beginTransaction();
  const [serviceRows] = await connection.execute(
    `SELECT id, code, name FROM services WHERE code IN (${services.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`,
    services.map((service) => service.id),
  );
  if (serviceRows.length !== services.length)
    throw new Error("Expected all selected existing payment services");
  const [operators] = await connection.execute(
    "SELECT id, code, name, operator_type, status FROM operators WHERE code IN (?, ?, ?, ?, ?) FOR UPDATE",
    PAYIN_OPERATOR_CODES,
  );
  const byCode = new Map(
    operators.map((operator) => [operator.code, operator]),
  );
  for (const code of PAYIN_OPERATOR_CODES) {
    const operator = byCode.get(code);
    if (!operator && code === "CORPORATE") continue;
    if (
      !operator ||
      operator.status !== 1 ||
      operator.operator_type !== expectedTypes[code]
    )
      throw new Error("Unexpected master operator configuration: " + code);
  }
  if (!byCode.has("CORPORATE")) {
    const [conflicts] = await connection.execute(
      "SELECT code FROM operators WHERE name = ? FOR UPDATE",
      ["Corporate"],
    );
    if (conflicts.length)
      throw new Error(
        "Existing Corporate name uses a different code; review before adding",
      );
    if (apply) {
      const [result] = await connection.execute(
        "INSERT INTO operators (code, name, operator_type, status) VALUES (?, ?, ?, 1)",
        ["CORPORATE", "Corporate", expectedTypes.CORPORATE],
      );
      byCode.set("CORPORATE", { id: result.insertId, code: "CORPORATE" });
    }
    console.log(
      "Corporate master operator:",
      apply ? "created" : "would create",
    );
  }
  const [mappings] = await connection.execute(
    `SELECT m.service_id, o.code, m.status FROM service_operators m JOIN operators o ON o.id=m.operator_id WHERE m.service_id IN (${serviceRows.map(() => "?").join(",")}) FOR UPDATE`,
    serviceRows.map((service) => service.id),
  );
  const existing = new Map(
    mappings.map((row) => [
      String(row.service_id) + ":" + row.code,
      row.status,
    ]),
  );
  const plan = [];
  for (const service of serviceRows) {
    for (const [index, code] of PAYIN_OPERATOR_CODES.entries()) {
      const key = String(service.id) + ":" + code;
      if (existing.has(key)) {
        plan.push({
          service: service.name,
          operator: code,
          action: "keep",
          mappingStatus: existing.get(key),
        });
        continue;
      }
      if (apply)
        await connection.execute(
          "INSERT INTO service_operators (service_id, operator_id, status, display_order) VALUES (?, ?, 0, ?)",
          [service.id, byCode.get(code).id, index + 1],
        );
      plan.push({
        service: service.name,
        operator: code,
        action: apply ? "added" : "would add",
        mappingStatus: 0,
      });
    }
  }
  console.table(plan);
  if (apply) await connection.commit();
  else await connection.rollback();
  console.log(
    apply
      ? "Catalogue preparation committed. Existing mappings and pricing unchanged."
      : "Preview only. Run again with --apply to create missing inactive mappings.",
  );
} catch (error) {
  if (connection) await connection.rollback().catch(() => {});
  console.error("Catalogue preparation stopped:", error.code || error.message);
  process.exitCode = 1;
} finally {
  if (connection) connection.release();
  await pool.end();
}
