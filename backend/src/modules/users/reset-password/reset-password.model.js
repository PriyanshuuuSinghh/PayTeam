import pool from "../../../config/db.js";
import { updatePasswordHash, recordAccountSecurityEvent } from "../../auth/auth.model.js";

async function getConnection() {
  return pool.getConnection();
}

async function findActiveUserForUpdate(connection, userId) {
  const [rows] = await connection.execute(
    "SELECT id, role_id, status FROM users WHERE id = ? AND status = 'active' LIMIT 1 FOR UPDATE",
    [userId],
  );
  return rows[0] || null;
}

async function findTargetForUpdate(connection, userId) {
  const [rows] = await connection.execute(
    `SELECT id, role_id, status
       FROM users WHERE id = ? LIMIT 1 FOR UPDATE`,
    [userId],
  );
  return rows[0] || null;
}

export default { getConnection, findActiveUserForUpdate, findTargetForUpdate, updatePasswordHash, recordAccountSecurityEvent };
