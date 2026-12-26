import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import dotenv from "dotenv";
import mysql from "mysql2/promise";

const filename = fileURLToPath(import.meta.url);
const directory = path.dirname(filename);
dotenv.config({ path: path.resolve(directory, "../.env") });
const EXPECTED_DATABASE = "payteam_kyc";
const LOCK = "payteam_kyc:migrations";
// These migrations were released on separate branches with the same number.
const ADMIN_BOOTSTRAP_MIGRATION = "014_admin_bootstrap.sql";
const HISTORICAL_014 = new Set([
  ADMIN_BOOTSTRAP_MIGRATION,
  "014_silver_pg5_checkout_operator.sql",
]);
const BASE_TABLES = [
  "roles",
  "companies",
  "schemes",
  "users",
  "user_wallets",
  "auth_password_reset_tokens",
  "auth_rate_limits",
  "auth_pending_registrations",
  "auth_otp_challenges",
  "kyc_cases",
  "kyc_steps",
  "kyc_verifications",
  "bank_accounts",
  "media_assets",
  "agreement_acceptances",
  "kyc_status_history",
  "kyc_identity_data",
  "kyc_digilocker_sessions",
  "api_request_metrics",
];

async function getMigrationFiles() {
  const folder = path.join(directory, "migrations");
  const entries = await fs.readdir(folder, { withFileTypes: true });
  const files = [];
  const numbers = new Map();
  for (const { name } of entries.filter(
    (entry) => entry.isFile() && /\.sql$/i.test(entry.name),
  )) {
    const match = /^(\d+)_[a-z0-9_]+\.sql$/.exec(name);
    if (!match || BigInt(match[1]) === 0n) {
      throw new Error(
        `Invalid SQL migration filename: ${name}. Expected a positive number followed by an underscore and name.`,
      );
    }
    const number = BigInt(match[1]);
    const previous = numbers.get(number);
    if (
      previous &&
      !(HISTORICAL_014.has(previous) && HISTORICAL_014.has(name))
    ) {
      throw new Error(
        `Duplicate migration number ${number}: ${previous}, ${name}.`,
      );
    }
    numbers.set(number, name);
    files.push({ name, number });
  }
  if (!files.length) throw new Error("No numbered SQL migrations found.");
  files.sort((left, right) =>
    left.number === right.number
      ? left.name.localeCompare(right.name)
      : left.number < right.number
        ? -1
        : 1,
  );
  return Promise.all(
    files.map(async ({ name, number }) => {
      const sql = await fs.readFile(path.join(folder, name), "utf8");
      // Normalize CRLF so Windows checkout does not change the checksum.
      const normalized = sql.replace(/\r\n/g, "\n");
      return {
        name,
        number,
        sql: normalized,
        sha256: createHash("sha256").update(normalized).digest("hex"),
      };
    }),
  );
}

function getPendingMigrations(files, records, existingTables) {
  const filesByName = new Map(files.map((file) => [file.name, file]));
  const missing = records.filter(
    (record) => !filesByName.has(record.migration),
  );
  if (missing.length) {
    const names = missing
      .map((record) => record.migration)
      .sort()
      .join(", ");
    throw new Error(
      `Applied migration files are missing: ${names}. Restore the exact files from Git history.`,
    );
  }

  const applied = new Set();
  let latestApplied = 0n;
  for (const { migration, sha256 } of records) {
    const file = filesByName.get(migration);
    if (file.sha256 !== sha256) {
      throw new Error(
        `Migration checksum mismatch: ${migration}. Never modify an applied migration.`,
      );
    }
    applied.add(migration);
    if (file.number > latestApplied) latestApplied = file.number;
  }

  const pending = files.filter((file) => !applied.has(file.name));
  // Admin bootstrap creates and initializes its own table from the current
  // users. Later migrations do not depend on that table or alter it.
  if (
    pending.some((file) => file.name === ADMIN_BOOTSTRAP_MIGRATION) &&
    existingTables.has("admin_bootstrap")
  ) {
    throw new Error(
      "Admin bootstrap table exists without its migration record. Inspect the schema and migration history before retrying.",
    );
  }
  const outOfOrder = pending.find(
    (file) =>
      file.number < latestApplied && file.name !== ADMIN_BOOTSTRAP_MIGRATION,
  );
  if (outOfOrder) {
    throw new Error(
      `Out-of-order pending migration: ${outOfOrder.name}. New migrations must follow the applied history.`,
    );
  }
  return pending;
}

async function getApplicationTables(connection) {
  const [rows] = await connection.query(`SELECT TABLE_NAME AS name
    FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_TYPE = 'BASE TABLE' AND TABLE_NAME <> 'schema_migrations'`);
  return new Set(rows.map((row) => row.name));
}

async function runMigrations() {
  let connection;
  let locked = false;
  try {
    if (process.env.DB_NAME !== EXPECTED_DATABASE) {
      throw new Error(
        `DB_NAME must be exactly ${EXPECTED_DATABASE}; no AquaPay database is permitted.`,
      );
    }
    if (process.argv.slice(2).some((arg) => arg !== "--seed")) {
      throw new Error(
        "Unsupported option. Use node database/migrate.js (initial master data is included).",
      );
    }
    const files = await getMigrationFiles();
    // Reuse AquaPay's config validation and TLS settings, not its production credentials.
    const { getDatabaseConfig } = await import("../src/config/db.js");
    const config = getDatabaseConfig();
    if (config.database !== EXPECTED_DATABASE)
      throw new Error("Unexpected database configuration.");
    const localHost = ["localhost", "127.0.0.1", "::1"].includes(config.host);
    if (
      !localHost &&
      (!config.ssl || !config.ssl.ca || config.ssl.rejectUnauthorized !== true)
    ) {
      throw new Error(
        "Remote MySQL requires a trusted provider CA via DB_SSL_CA.",
      );
    }
    connection = await mysql.createConnection({
      ...config,
      ...(config.ssl ? { ssl: { ...config.ssl, verifyIdentity: true } } : {}),
      connectTimeout: 30000,
      multipleStatements: true,
      timezone: "Z",
    });
    await connection.query("SET time_zone = '+00:00'");
    if (!localHost) {
      const [[tls]] = await connection.query(
        "SHOW SESSION STATUS LIKE 'Ssl_cipher'",
      );
      if (!tls?.Value)
        throw new Error("Remote MySQL connection is not encrypted.");
    }
    const [[server]] = await connection.query(
      "SELECT DATABASE() AS db, VERSION() AS version",
    );
    if (server.db !== EXPECTED_DATABASE)
      throw new Error("Connected to an unexpected database.");
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(server.version);
    if (
      !match ||
      /mariadb/i.test(server.version) ||
      Number(match[1]) < 8 ||
      (Number(match[1]) === 8 &&
        Number(match[2]) === 0 &&
        Number(match[3]) < 16)
    ) {
      throw new Error("Oracle MySQL 8.0.16 or later is required.");
    }
    const [[lock]] = await connection.query(
      "SELECT GET_LOCK(?, 30) AS acquired",
      [LOCK],
    );
    if (Number(lock.acquired) !== 1)
      throw new Error("Could not acquire migration lock.");
    locked = true;
    await connection.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      migration VARCHAR(255) NOT NULL PRIMARY KEY,
      sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
    const [records] = await connection.query(
      "SELECT migration, sha256 FROM schema_migrations",
    );
    const existing = await getApplicationTables(connection);
    if (!records.length && existing.size) {
      throw new Error(
        "Untracked application tables exist. Stop: inspect partial migrations or use a new empty database.",
      );
    }
    const pending = getPendingMigrations(files, records, existing);
    if (
      records.length &&
      (BASE_TABLES.some((name) => !existing.has(name)) ||
        existing.has("role_hierarchy"))
    ) {
      throw new Error(
        "Baseline tables are missing or the old role hierarchy remains. Inspect schema drift.",
      );
    }
    for (const file of pending) {
      console.log(`Applying ${file.name}...`);
      // MySQL DDL implicitly commits. Never mark incomplete SQL as applied.
      await connection.query(file.sql);
      await connection.execute(
        "INSERT INTO schema_migrations (migration, sha256) VALUES (?, ?)",
        [file.name, file.sha256],
      );
      console.log(`Applied ${file.name}`);
    }
    const { registerServices } = await import("../src/modules/scheme-management/serviceRegistry.js");
    await registerServices(connection);
    console.log("PayTeam migrations are up to date.");
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    console.error("Migration stopped:", error.message);
    console.error(
      "If SQL execution began, inspect the schema before retrying; DDL may have committed.",
    );
    process.exitCode = 1;
  } finally {
    if (connection) {
      if (locked)
        await connection
          .query("SELECT RELEASE_LOCK(?)", [LOCK])
          .catch(() => {});
      await connection.end();
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === filename)
  await runMigrations();
export { getPendingMigrations, runMigrations };
export default { runMigrations };
