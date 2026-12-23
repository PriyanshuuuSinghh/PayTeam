import {
  assertActor,
  audit,
  insertedId,
  mustFind,
  one,
  pageOf,
  rows,
  transaction,
  withActor,
} from "./repository.js";
import {
  choice,
  conflict,
  fields,
  id,
  invalid,
  key,
  listQuery,
  text,
} from "./validation.js";

const severities = ["INFO", "IMPORTANT", "URGENT"];
const maxRecipients = 10000;
const columns = `CAST(n.id AS CHAR) AS id,n.title,n.body,n.severity,n.audience,
 CAST(n.target_customer_id AS CHAR) AS customerId,n.created_at AS createdAt,
 (SELECT COUNT(*) FROM ops_notification_recipients r WHERE r.notification_id=n.id) AS recipients,
 (SELECT COUNT(*) FROM ops_notification_recipients r WHERE r.notification_id=n.id AND r.read_at IS NOT NULL) AS readCount`;
async function detail(db, entity) {
  return mustFind(
    await one(db, `SELECT ${columns} FROM ops_notifications n WHERE n.id=?`, [
      entity,
    ]),
  );
}
export function createNotificationsService(pool) {
  return {
    async list(query) {
      fields(query, [
        "from",
        "to",
        "page",
        "pageSize",
        "status",
        "search",
        "audience",
      ]);
      const { audience: requestedAudience, ...filters } = query;
      const audience = choice(
        requestedAudience === undefined ? "all" : requestedAudience,
        ["all", "ALL_ACTIVE", "CUSTOMER"],
        "audience",
      );
      const filter = listQuery(filters, severities);
      return transaction(pool, (db) =>
        pageOf(
          db,
          {
            from: "ops_notifications n",
            columns,
            date: "n.created_at",
            // With no explicit dates, history must not hide older announcements.
            // Existing API clients can still supply a bounded date range.
            omitDateRange: query.from === undefined && query.to === undefined,
            searchContains: ["n.title"],
            // Filter the full history before taking a page; counts and rows
            // use the same audience scope.
            where: audience === "all" ? [] : ["n.audience=?"],
            params: audience === "all" ? [] : [audience],
            id: "n.id",
            status: "n.severity",
            search: [
              "CAST(n.id AS CHAR)",
              "CAST(n.target_customer_id AS CHAR)",
            ],
          },
          filter,
        ),
      );
    },
    async publish(subject, body) {
      fields(body, [
        "clientKey",
        "title",
        "body",
        "severity",
        "audience",
        "customerId",
      ]);
      const clientKey = key(body.clientKey),
        title = text(body.title, 120, "Title"),
        message = text(body.body, 1000, "Message"),
        severity = choice(body.severity, severities, "severity"),
        audience = choice(
          body.audience,
          ["ALL_ACTIVE", "CUSTOMER"],
          "audience",
        );
      const customerId =
        audience === "CUSTOMER" ? id(body.customerId, "Customer ID") : null;
      if (audience === "ALL_ACTIVE" && body.customerId != null)
        throw invalid("Unexpected customer ID");
      return withActor(pool, subject, true, async (db, actor) => {
        const existing = await one(
          db,
          `SELECT CAST(id AS CHAR) AS id,title,body,severity,audience,CAST(target_customer_id AS CHAR) AS customerId
          FROM ops_notifications WHERE created_by=? AND client_key=?`,
          [actor, clientKey],
        );
        if (existing) {
          if (
            existing.title !== title ||
            existing.body !== message ||
            existing.severity !== severity ||
            existing.audience !== audience ||
            existing.customerId !== customerId
          )
            throw conflict("Request key already used");
          return detail(db, existing.id);
        }
        const where =
          "role_id=2 AND status='active'" + (customerId ? " AND id=?" : "");
        const args = customerId ? [customerId] : [];
        await rows(
          db,
          `INSERT INTO ops_notifications (created_by,client_key,title,body,severity,audience,target_customer_id)
           VALUES (?,?,?,?,?,?,?)`,
          [actor, clientKey, title, message, severity, audience, customerId],
        );
        const entity = await insertedId(db);
        // Snapshot actual active recipients in the publishing transaction. The
        // upper bound avoids unexpectedly huge transactions; no partial send.
        const result = await rows(
          db,
          `INSERT INTO ops_notification_recipients (notification_id,customer_id)
          SELECT ?,id FROM users WHERE ${where} ORDER BY id LIMIT ${maxRecipients + 1}`,
          [entity, ...args],
        );
        if (!result.affectedRows)
          throw invalid("No active recipients match this audience");
        if (result.affectedRows > maxRecipients)
          throw invalid(
            "Audience is too large for one broadcast; use a targeted notification",
          );
        await audit(db, {
          type: "NOTIFICATION",
          entity,
          actor,
          action: "BROADCAST_PUBLISHED",
          note: `${result.affectedRows} in-app recipients`,
        });
        return detail(db, entity);
      });
    },
    async inbox(subject, query) {
      const filter = listQuery(query, ["READ", "UNREAD"]);
      return transaction(pool, async (db) => {
        const actor = await assertActor(db, subject, false);
        return pageOf(
          db,
          {
            from: "ops_notification_recipients r JOIN ops_notifications n ON n.id=r.notification_id",
            columns: `CAST(n.id AS CHAR) AS id,n.title,n.body,n.severity,r.published_at AS createdAt,r.read_at AS readAt,
             CASE WHEN r.read_at IS NULL THEN 'UNREAD' ELSE 'READ' END AS status`,
            date: "r.published_at",
            id: "r.notification_id",
            status: "CASE WHEN r.read_at IS NULL THEN 'UNREAD' ELSE 'READ' END",
            where: ["r.customer_id=?"],
            params: [actor],
            search: ["CAST(n.id AS CHAR)"],
          },
          filter,
        );
      });
    },
    async markRead(subject, entity) {
      id(entity);
      return withActor(pool, subject, false, async (db, actor) => {
        const found = mustFind(
          await one(
            db,
            "SELECT read_at AS readAt FROM ops_notification_recipients WHERE notification_id=? AND customer_id=? FOR UPDATE",
            [entity, actor],
          ),
        );
        if (!found.readAt)
          await rows(
            db,
            "UPDATE ops_notification_recipients SET read_at=UTC_TIMESTAMP(3) WHERE notification_id=? AND customer_id=?",
            [entity, actor],
          );
        return { id: entity, read: true };
      });
    },
  };
}
