// Transactional cutover of one pay-in service. Dry-run by default.
import pool from "../src/config/db.js";
import { getPayinGateway } from "../src/modules/payments/payin/payinGateways.js";
import { transitionPayinOperators } from "../src/modules/scheme-management/payinOperatorTransition.js";

let connection;
try {
  const [code, option, ...rest] = process.argv.slice(2);
  if (
    rest.length ||
    (option !== undefined && option !== "--apply") ||
    !getPayinGateway(code)
  ) {
    throw new Error(
      "Specify SILVER_PG_1, SILVER_PG_2, SILVER_PG_3, SILVER_PG_5 or PREMIUM_PG_3, optionally followed by --apply",
    );
  }
  const apply = option === "--apply";
  const config = pool.getDatabaseConfig();
  if (config.database !== "payteam_kyc") throw new Error("Unexpected database");
  if (
    !["localhost", "127.0.0.1", "::1"].includes(config.host) &&
    (!config.ssl?.ca || config.ssl.rejectUnauthorized !== true)
  )
    throw new Error("Remote MySQL requires a trusted CA");
  connection = await pool.getConnection();
  await connection.beginTransaction();
  const result = await transitionPayinOperators(connection, code, { apply, activateSilver1: code === "SILVER_PG_1" });
  console.table(result.report);
  console.table(result.plan);
  if (result.blockers.length) {
    for (const blocker of result.blockers) console.log("BLOCKED:", blocker);
    await connection.rollback();
    process.exitCode = 1;
  } else if (apply) {
    await connection.commit();
    console.log(
      result.preparation
        ? "Five catalogue mappings activated. Premium 3 checkout remains disabled."
        : "Five operator mappings activated; legacy mappings retired for this service only.",
    );
  } else {
    await connection.rollback();
    console.log(
      result.preparation
        ? "Ready for catalogue activation only (checkout stays disabled)."
        : "Ready for operator cutover.",
    );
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
