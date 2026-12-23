import ApiError from "../../../utils/ApiError.js";
import { actorId, conflict, notFound } from "./validation.js";

export async function rows(db, sql, values = []) {
  const [result] = await db.execute(sql, values);
  return result;
}
export async function one(db, sql, values = []) {
  return (await rows(db, sql, values))[0] ?? null;
}
export async function insertedId(db) {
  return (await one(db, "SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id")).id;
}
export async function transaction(pool, work) {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    const result = await work(db);
    await db.commit();
    return result;
  } catch (error) {
    await db.rollback().catch(() => {});
    if (error.code === "ER_DUP_ENTRY")
      throw conflict("A record already exists. Refresh and review it.");
    throw error;
  } finally {
    db.release();
  }
}
export async function assertActor(db, subject, admin, lock = false) {
  const actor = actorId(subject);
  const account = await one(
    db,
    `SELECT role_id AS roleId, status FROM users WHERE id=? ${lock ? "FOR UPDATE" : ""}`,
    [actor],
  );
  if (
    !account ||
    account.status !== "active" ||
    Number(account.roleId) !== (admin ? 1 : 2)
  )
    throw new ApiError(403, "Access denied");
  return actor;
}
export async function withActor(pool, subject, admin, work) {
  return transaction(pool, async (db) =>
    work(db, await assertActor(db, subject, admin, true)),
  );
}
export async function audit(
  db,
  { type, entity, actor, action, note = null, admin = true },
) {
  await rows(
    db,
    `INSERT INTO ops_audit_events (entity_type,entity_id,actor_id,action,note)
    VALUES (?,?,?,?,?)`,
    [type, entity, actor, action, note],
  );
  if (admin)
    await rows(
      db,
      `INSERT INTO admin_activity_logs
    (actor_user_id,action,record_source,target_ref,method,status,created_at)
    VALUES (?,?,'transaction',?,'DB','success',UTC_TIMESTAMP(3))`,
      [actor, `Operations: ${action}`, `${type.toLowerCase()}:${entity}`],
    );
}
export async function history(db, type, entity) {
  return rows(
    db,
    `SELECT CAST(id AS CHAR) AS id, CAST(actor_id AS CHAR) AS actorId,
    action,note,created_at AS createdAt FROM ops_audit_events
    WHERE entity_type=? AND entity_id=? ORDER BY id DESC LIMIT 100`,
    [type, entity],
  );
}
export function mustFind(row) {
  if (!row) throw notFound();
  return row;
}
// All SQL fragments are module-owned constants; filter values are bound.
// Status totals intentionally ignore the status filter but keep date/search.
export async function pageOf(db, spec, query) {
  const predicates = spec.omitDateRange
    ? [...(spec.where || [])]
    : [`${spec.date}>=?`, `${spec.date}<?`, ...(spec.where || [])];
  const params = spec.omitDateRange
    ? [...(spec.params || [])]
    : [query.start, query.end, ...(spec.params || [])];
  const matches = [
    ...(spec.search || []).map((column) => `${column}=?`),
    ...(spec.searchContains || []).map(
      (column) => `INSTR(LOWER(${column}),LOWER(?))>0`,
    ),
  ];
  if (query.search && matches.length) {
    predicates.push("(" + matches.join(" OR ") + ")");
    params.push(...matches.map(() => query.search));
  }
  const where = predicates.length ? predicates.join(" AND ") : "1=1";
  const counts = await rows(
    db,
    `SELECT ${spec.status} AS status, COUNT(*) AS total
    FROM ${spec.from} WHERE ${where} GROUP BY ${spec.status}`,
    params,
  );
  const summary = Object.fromEntries(
    counts.map((row) => [row.status, Number(row.total)]),
  );
  const status = query.status === "all" ? "" : ` AND ${spec.status}=?`;
  const selected = query.status === "all" ? params : [...params, query.status];
  const total =
    query.status === "all"
      ? Object.values(summary).reduce((a, b) => a + b, 0)
      : summary[query.status] || 0;
  const items = await rows(
    db,
    `SELECT ${spec.columns} FROM ${spec.from}
    WHERE ${where}${status} ORDER BY ${spec.date} DESC,${spec.id} DESC LIMIT ? OFFSET ?`,
    [...selected, query.pageSize, query.offset],
  );
  return {
    rows: items,
    summary,
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}
