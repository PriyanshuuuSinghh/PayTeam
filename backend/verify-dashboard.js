import pool from "./src/config/db.js";
import { getDashboardSummary } from "./src/modules/admin/dashboard/dashboard.service.js";

try {
  const data = await getDashboardSummary();
  console.log(JSON.stringify(data, null, 2));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
