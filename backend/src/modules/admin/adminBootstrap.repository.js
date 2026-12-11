import pool from "../../config/db.js";

export async function withBootstrapTransaction(work) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export function claimBootstrap(connection) {
  return connection.execute("INSERT INTO admin_bootstrap (id) VALUES (1)");
}

export async function adminExists(connection) {
  const [rows] = await connection.execute("SELECT id FROM users WHERE role_id = 1 LIMIT 1");
  return rows.length > 0;
}

export async function findOrCreateCompany(connection, name) {
  const [[company]] = await connection.execute("SELECT id FROM companies WHERE name = ? LIMIT 1", [name]);
  if (company) return company.id;
  const [result] = await connection.execute("INSERT INTO companies (name) VALUES (?)", [name]);
  return result.insertId;
}

export async function accountExists(connection, email, mobile) {
  const [rows] = await connection.execute(
    "SELECT id FROM users WHERE email = ? OR mobile = ? LIMIT 1",
    [email, mobile],
  );
  return rows.length > 0;
}

export async function insertAdmin(connection, { name, email, mobile, companyId, passwordHash }) {
  const [result] = await connection.execute(
    `INSERT INTO users
        (name, email, mobile, company_id, role_id, parent_id,
         password_hash, status)
       VALUES (?, ?, ?, ?, 1, NULL, ?, 'active')`,
    [name, email, mobile, companyId, passwordHash],
  );
  return result.insertId;
}
