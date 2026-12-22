import {
  assertActor,
  audit,
  history,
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
  expectedRevision,
  fields,
  id,
  invalid,
  key,
  listQuery,
  reference,
  text,
} from "./validation.js";

const categories = [
  "PAYMENT",
  "PAYOUT",
  "BBPS",
  "REFUND",
  "KYC",
  "WALLET",
  "ACCOUNT",
  "TECHNICAL",
  "OTHER",
];
const statuses = ["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER", "RESOLVED"];
const priorities = ["NORMAL", "HIGH", "URGENT"];
const columns = `CAST(t.id AS CHAR) AS id,CAST(t.customer_id AS CHAR) AS customerId,t.category,t.subject,t.priority,t.status,t.revision,
 t.transaction_reference AS requestId,t.created_at AS createdAt,t.updated_at AS updatedAt,t.resolved_at AS resolvedAt`;
async function ticket(db, entity, owner = null, lock = false) {
  return mustFind(
    await one(
      db,
      `SELECT ${columns} FROM ops_support_tickets t WHERE t.id=?${owner ? " AND t.customer_id=?" : ""}${lock ? " FOR UPDATE" : ""}`,
      owner ? [entity, owner] : [entity],
    ),
  );
}
async function verifyReference(db, customer, ref) {
  if (!ref) return;
  const row = await one(
    db,
    `SELECT request_id FROM payment_transactions WHERE user_id=? AND request_id=?
    UNION ALL SELECT request_id FROM payouts WHERE user_id=? AND request_id=?
    UNION ALL SELECT request_id FROM bbps_orders WHERE user_id=? AND request_id=? LIMIT 1`,
    [customer, ref, customer, ref, customer, ref],
  );
  if (!row)
    throw invalid("Transaction reference does not belong to your account");
}
async function loadDetail(db, entity, owner = null) {
  const current = await ticket(db, entity, owner);
  const messages = await rows(
    db,
    `SELECT CAST(id AS CHAR) AS id, author_role AS authorRole,visibility,body,created_at AS createdAt
   FROM ops_support_messages WHERE ticket_id=?${owner ? " AND visibility='PUBLIC'" : ""} ORDER BY id LIMIT 200`,
    [entity],
  );
  return {
    ...current,
    messages,
    ...(owner ? {} : { history: await history(db, "SUPPORT", entity) }),
  };
}
export function createSupportService(pool) {
  return {
    async list(subject, admin, query) {
      const filter = listQuery(query, statuses);
      return transaction(pool, async (db) => {
        const actor = await assertActor(db, subject, admin);
        return pageOf(
          db,
          {
            from: "ops_support_tickets t",
            columns,
            date: "t.created_at",
            id: "t.id",
            status: "t.status",
            where: admin ? [] : ["t.customer_id=?"],
            params: admin ? [] : [actor],
            search: admin
              ? [
                  "CAST(t.id AS CHAR)",
                  "CAST(t.customer_id AS CHAR)",
                  "t.transaction_reference",
                ]
              : ["CAST(t.id AS CHAR)", "t.transaction_reference"],
          },
          filter,
        );
      });
    },
    async detail(subject, admin, entity) {
      id(entity);
      return transaction(pool, async (db) => {
        const actor = await assertActor(db, subject, admin);
        return loadDetail(db, entity, admin ? null : actor);
      });
    },
    async create(subject, body) {
      fields(body, [
        "clientKey",
        "category",
        "subject",
        "requestId",
        "message",
      ]);
      const clientKey = key(body.clientKey),
        category = choice(body.category, categories, "category"),
        title = text(body.subject, 160, "Subject"),
        requestId =
          body.requestId == null || body.requestId === ""
            ? null
            : reference(body.requestId),
        message = text(body.message, 2000, "Message");
      return withActor(pool, subject, false, async (db, actor) => {
        const existing = await one(
          db,
          `SELECT CAST(t.id AS CHAR) AS id,t.subject,t.category,t.transaction_reference AS requestId,m.body
          FROM ops_support_tickets t JOIN ops_support_messages m ON m.ticket_id=t.id AND m.actor_id=t.customer_id AND m.client_key=t.client_key
          WHERE t.customer_id=? AND t.client_key=?`,
          [actor, clientKey],
        );
        if (existing) {
          if (
            existing.subject !== title ||
            existing.category !== category ||
            existing.requestId !== requestId ||
            existing.body !== message
          )
            throw conflict("Request key already used");
          return loadDetail(db, existing.id, actor);
        }
        const recent = await one(
          db,
          "SELECT COUNT(*) AS total FROM ops_support_tickets WHERE customer_id=? AND created_at>=UTC_TIMESTAMP(3)-INTERVAL 1 HOUR",
          [actor],
        );
        if (Number(recent.total) >= 5)
          throw conflict(
            "Ticket limit reached. Reply to an existing ticket or try again later.",
          );
        await verifyReference(db, actor, requestId);
        await rows(
          db,
          `INSERT INTO ops_support_tickets (customer_id,client_key,category,subject,transaction_reference)
          VALUES (?,?,?,?,?)`,
          [actor, clientKey, category, title, requestId],
        );
        const entity = await insertedId(db);
        await rows(
          db,
          `INSERT INTO ops_support_messages (ticket_id,actor_id,author_role,client_key,body)
          VALUES (?,?,'CUSTOMER',?,?)`,
          [entity, actor, clientKey, message],
        );
        await audit(db, {
          type: "SUPPORT",
          entity,
          actor,
          action: "TICKET_OPENED",
          admin: false,
        });
        return loadDetail(db, entity, actor);
      });
    },
    async reply(subject, admin, entity, body) {
      id(entity);
      fields(body, ["clientKey", "revision", "message", "visibility"]);
      const clientKey = key(body.clientKey),
        message = text(body.message, 2000, "Message");
      const visibility = choice(
        body.visibility ?? "PUBLIC",
        admin ? ["PUBLIC", "INTERNAL"] : ["PUBLIC"],
        "visibility",
      );
      return withActor(pool, subject, admin, async (db, actor) => {
        const current = await ticket(db, entity, admin ? null : actor, true);
        const existing = await one(
          db,
          "SELECT body,visibility FROM ops_support_messages WHERE ticket_id=? AND actor_id=? AND client_key=?",
          [entity, actor, clientKey],
        );
        if (existing) {
          if (existing.body !== message || existing.visibility !== visibility)
            throw conflict("Request key already used");
          return loadDetail(db, entity, admin ? null : actor);
        }
        expectedRevision(current, body.revision);
        if (current.status === "RESOLVED")
          throw conflict("The ticket is resolved");
        const count = await one(
          db,
          "SELECT COUNT(*) AS total FROM ops_support_messages WHERE ticket_id=?",
          [entity],
        );
        if (Number(count.total) >= 200)
          throw conflict(
            "This ticket has reached the message limit. Open a follow-up ticket.",
          );
        await rows(
          db,
          `INSERT INTO ops_support_messages (ticket_id,actor_id,author_role,visibility,client_key,body)
          VALUES (?,?,?,?,?,?)`,
          [
            entity,
            actor,
            admin ? "ADMIN" : "CUSTOMER",
            visibility,
            clientKey,
            message,
          ],
        );
        const status =
          visibility === "INTERNAL"
            ? current.status
            : admin
              ? "WAITING_CUSTOMER"
              : "OPEN";
        await rows(
          db,
          "UPDATE ops_support_tickets SET status=?,revision=revision+1,updated_at=UTC_TIMESTAMP(3) WHERE id=?",
          [status, entity],
        );
        await audit(db, {
          type: "SUPPORT",
          entity,
          actor,
          action:
            visibility === "INTERNAL"
              ? "INTERNAL_NOTE_ADDED"
              : "TICKET_REPLY_ADDED",
          admin,
        });
        return loadDetail(db, entity, admin ? null : actor);
      });
    },
    async update(subject, entity, body) {
      id(entity);
      fields(body, ["revision", "status", "priority", "note"]);
      const status = choice(body.status, statuses, "status"),
        priority = choice(body.priority, priorities, "priority"),
        note = text(body.note, 500, "Change reason");
      return withActor(pool, subject, true, async (db, actor) => {
        const current = await ticket(db, entity, null, true);
        expectedRevision(current, body.revision);
        if (current.status === status && current.priority === priority)
          throw invalid("No ticket changes");
        await rows(
          db,
          `UPDATE ops_support_tickets SET status=?,priority=?,resolved_at=CASE WHEN ?='RESOLVED' THEN COALESCE(resolved_at,UTC_TIMESTAMP(3)) ELSE NULL END,
          revision=revision+1,updated_at=UTC_TIMESTAMP(3) WHERE id=?`,
          [status, priority, status, entity],
        );
        await audit(db, {
          type: "SUPPORT",
          entity,
          actor,
          action: "TICKET_UPDATED",
          note: `${current.status}/${current.priority} → ${status}/${priority}: ${note}`,
        });
        return loadDetail(db, entity);
      });
    },
  };
}
