import pool from "./src/config/db.js";

const tables = [
  "users",
  "roles",
  "user_wallets",
  "wallet_ledger_entries",
  "payment_transactions",
  "bbps_orders",
  "payouts",
  "kyc_cases",
  "dmt_payout_dispatch_details"
];

try {
  for (const table of tables) {
    const [rows] = await pool.query(
      `SHOW CREATE TABLE \`${table}\``
    );
    console.log(`\n========== ${table} ==========`);
    console.log(rows[0]["Create Table"]);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
