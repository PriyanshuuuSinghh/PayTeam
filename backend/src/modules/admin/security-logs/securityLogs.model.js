import pool from "../../../config/db.js";
import { riskReason } from "./securityLogs.utils.js";
import { lookupCity } from "./reverseGeocode.js";
import { riskIpAddress, withRiskLocks, retentionDays, auditMonitor } from "./securityLogs.reliability.js";

export async function findAttemptAccount({ userId, identifier, loginToken }, db = pool) {
  if (userId) {
    const [[row]] = await db.execute("SELECT CAST(id AS CHAR) AS id, mobile FROM users WHERE id = ? LIMIT 1", [userId]);
    return row || null;
  }
  if (loginToken) {
    const [[row]] = await db.execute(`SELECT CAST(u.id AS CHAR) AS id, u.mobile
      FROM auth_otp_challenges c JOIN users u ON u.id = c.user_id
      WHERE c.user_id = ? AND c.login_token_hash = ? AND c.purpose = 'login' LIMIT 1`,
    [loginToken.userId, loginToken.tokenHash]);
    return row || null;
  }
  if (!identifier) return null;
  const column = identifier.type === "email" ? "email" : "mobile";
  const [[row]] = await db.execute(`SELECT CAST(id AS CHAR) AS id, mobile FROM users WHERE ${column} = ? LIMIT 1`, [identifier.identifier]);
  return row || null;
}

async function recentFailures(event, db) {
  // Bound the read to the four previous failures needed by the rule.
  const scopes = [];
  const params = [];
  if (event.userId) { scopes.push("user_id = ?"); params.push(event.userId); }
  if (riskIpAddress(event.ipAddress)) {
    scopes.push("ip_address = ?"); params.push(event.ipAddress);
  }
  if (!scopes.length) return 0;
  const [rows] = await db.execute(`SELECT id FROM login_logs
    WHERE event_stage = 'outcome' AND status = 'failed' AND created_at >= UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE
      AND (${scopes.join(" OR ")}) ORDER BY created_at DESC, id DESC LIMIT 4`, params);
  return rows.length;
}

export async function writeLoginLog(event, db = pool) {
  return withRiskLocks(db, event, async connection => {
    let previous = null;
    let failures = 0;
    const stage = event.stage ?? "outcome";
    if (stage === "outcome") {
      if (event.status === "failed") failures = await recentFailures(event, connection);
      else if (event.eventType === "login" && event.userId) {
        [[previous]] = await connection.execute(`SELECT browser, operating_system, device_type, latitude, longitude, location_accuracy
          FROM login_logs WHERE user_id = ? AND event_stage = 'outcome' AND event_type = 'login' AND status = 'success'
          ORDER BY created_at DESC, id DESC LIMIT 1`, [event.userId]);
      }
    }
    const risk = riskReason(event, previous, failures);
    await connection.execute(`INSERT INTO login_logs
      (user_id, mobile, event_type, event_stage, status, message, ip_address, device_type, browser,
       operating_system, latitude, longitude, location_accuracy, city, state, country, risk_reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`, [
      event.userId, event.mobile, event.eventType, stage, event.status, event.message, event.ipAddress,
      event.deviceType, event.browser, event.operatingSystem, event.latitude, event.longitude,
      event.locationAccuracy, event.city ?? null, event.state ?? null, event.country ?? null, risk,
    ]);
  });
}

export async function writeAdminLog(event, db = pool) {
  await db.execute(`INSERT INTO admin_activity_logs
    (actor_user_id, action, target_ref, method, status, http_status, ip_address, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`, [
    event.actorId, event.action, event.targetRef, event.method, event.status, event.httpStatus, event.ipAddress,
  ]);
}

// Earlier records may have coordinates but no names. Resolve on read without
// changing append-only history, calling a provider or returning coordinates.
function loginRow({ latitude, longitude, ...row }) {
  if (row.city && row.state && row.country) return row;
  const place = lookupCity({ latitude, longitude });
  if (!place) return row;
  const fields = ["city", "state", "country"];
  if (fields.some(key => row[key] && row[key].toLowerCase() !== place[key].toLowerCase())) return row;
  for (const key of fields) row[key] ||= place[key];
  return row;
}

// Query strings are built only from static SQL fragments. All values are bound.
export async function listSecurityLogs(filters, mode = "login", db = pool) {
  const admin = mode === "admin";
  const table = admin ? "admin_activity_logs" : "login_logs";
  const where = ["created_at >= ?", "created_at < ?"];
  const params = [filters.from, filters.to];
  const equals = (column, value) => { where.push(`${column} = ?`); params.push(value); };
  if (filters.status !== "all") equals("status", filters.status);
  if (admin && (filters.source ?? "all") !== "all") equals("record_source", filters.source);
  if (!admin) {
    const stage = filters.stage ?? "outcome";
    if (stage !== "all") equals("event_stage", stage);
    if (filters.event !== "all") equals("event_type", filters.event);
    if (filters.device !== "all") equals("device_type", filters.device);
    if (filters.userId) equals("user_id", filters.userId);
    if (filters.risk !== "all") where.push(filters.risk === "flagged" ? "risk_reason IS NOT NULL" : "risk_reason IS NULL");
  }
  if (filters.q) {
    const columns = admin ? ["CAST(actor_user_id AS CHAR)", "action", "target_ref", "ip_address"]
      : ["mobile", "ip_address", "city", "state", "country", "browser", "operating_system", "device_type", "message"];
    const pattern = `%${filters.q.replace(/[!%_]/g, match => "!" + match)}%`;
    where.push(`(${columns.map(column => `${column} LIKE ? ESCAPE '!'`).join(" OR ")})`);
    params.push(...columns.map(() => pattern));
  }
  const condition = where.join(" AND ");
  const createdAt = "DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt";
  const fields = admin
    ? `CAST(id AS CHAR) AS id, CAST(actor_user_id AS CHAR) AS actorId, action, record_source AS recordSource, target_ref AS targetRef, method, status, http_status AS httpStatus, ip_address AS ipAddress, ${createdAt}`
    : `CAST(id AS CHAR) AS id, CAST(user_id AS CHAR) AS userId, mobile, event_type AS eventType, event_stage AS stage, status, message, ip_address AS ipAddress, device_type AS deviceType, browser, operating_system AS operatingSystem, latitude, longitude, city, state, country, risk_reason AS riskReason, ${createdAt}`;
  const [statsResult, rowsResult] = await Promise.all([
    db.execute(`SELECT COUNT(*) AS total, COALESCE(SUM(status = 'success'), 0) AS successful,
      COALESCE(SUM(status = 'failed'), 0) AS failed, ${admin ? "0" : "COALESCE(SUM(risk_reason IS NOT NULL), 0)"} AS suspicious
      FROM ${table} WHERE ${condition}`, params),
    db.execute(`SELECT ${fields} FROM ${table} WHERE ${condition}
      ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, [...params, filters.pageSize, (filters.page - 1) * filters.pageSize]),
  ]);
  const stats = Object.fromEntries(Object.entries(statsResult[0][0]).map(([key, value]) => [key, Number(value)]));
  return { stats, rows: admin ? rowsResult[0] : rowsResult[0].map(loginRow) };
}

// Read-only maintenance visibility. No application route can purge logs.
export async function readSecurityLogHealth(db = pool, env = process.env) {
  const monitor = auditMonitor.snapshot();
  let days;
  try { days = retentionDays(env); }
  catch { return { monitor, retention: { status: "invalid_configuration", days: null }, storage: "unknown" }; }
  try {
    const [[login], [admin]] = await Promise.all([
      db.execute("SELECT DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS oldest FROM login_logs ORDER BY created_at, id LIMIT 1"),
      db.execute("SELECT DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS oldest FROM admin_activity_logs ORDER BY created_at, id LIMIT 1"),
    ]);
    const oldestLogin = login[0]?.oldest ?? null;
    const oldestAdmin = admin[0]?.oldest ?? null;
    const cutoff = days === null ? null : new Date(Date.now() - days * 86400000).toISOString();
    const overdue = cutoff !== null && [oldestLogin, oldestAdmin].some(value => value && Date.parse(value) < Date.parse(cutoff));
    return { monitor, storage: "available", retention: { status: days === null ? "unconfigured" : overdue ? "review_required" : "within_window", days, cutoff, oldestLogin, oldestAdmin } };
  } catch {
    return { monitor, storage: "unavailable", retention: { status: "unknown", days } };
  }
}
