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

import {
  adminSupportQueue,
  parseSupportQueue,
  supportCategories as categories,
  supportStatuses as statuses,
  supportPriorities as priorities,
} from "./supportQueue.js";

const columns = `CAST(t.id AS CHAR) AS id,CAST(t.customer_id AS CHAR) AS customerId,t.category,t.subject,t.priority,t.status,t.revision,
 t.transaction_reference AS requestId,t.created_at AS createdAt,t.updated_at AS updatedAt,t.resolved_at AS resolvedAt`;
async function ticket(db, entity, owner = null, lock = false) {
  return mustFind(
    await one(
      db,
      `SELECT ${columns}${!owner && !lock ? ", u.name AS customerName" : ""} FROM ops_support_tickets t${!owner && !lock ? " JOIN users u ON u.id=t.customer_id" : ""} WHERE t.id=?${owner ? " AND t.customer_id=?" : ""}${lock ? " FOR UPDATE" : ""}`,
      owner ? [entity, owner] : [entity],
    ),
  );
}
async function verifyReference(db, customer, ref, admin = false) {
  if (!ref) return;
  const row = await one(
    db,
    `SELECT 1 AS found FROM payment_transactions WHERE user_id=? AND request_id=?
    UNION ALL SELECT 1 FROM payouts WHERE user_id=? AND request_id=?
    UNION ALL SELECT 1 FROM bbps_orders WHERE user_id=? AND request_id=? LIMIT 1`,
    [customer, ref, customer, ref, customer, ref],
  );
  if (!row)
    throw invalid(
      admin
        ? "Transaction reference does not belong to the selected customer"
        : "Transaction reference does not belong to your account",
    );
}
async function customer(db, customerId, lock = false) {
  const account = await one(
    db,
    `SELECT CAST(id AS CHAR) AS id,name,role_id AS roleId,status FROM users WHERE id=?${lock ? " FOR UPDATE" : ""}`,
    [customerId],
  );
  if (!account || Number(account.roleId) !== 2 || account.status !== "active")
    throw invalid("Select an active customer");
  return { id: account.id, name: account.name };
}
const comparable = (column) =>
  `CONVERT(${column} USING utf8mb4) COLLATE utf8mb4_0900_ai_ci`;
async function linkedTransaction(db, customerId, ref) {
  const matches = await rows(
    db,
    `SELECT 'PG' AS service,${comparable("request_id")} AS requestId,gateway_code AS gateway,${comparable("status")} AS status,CAST(payable_amount_paise AS CHAR) AS amountPaise,${comparable("provider_order_id")} AS providerReference
    FROM payment_transactions WHERE user_id=? AND request_id=?
    UNION ALL SELECT 'DMT',${comparable("request_id")},NULL,${comparable("status")},CAST(amount_paise AS CHAR),${comparable("provider_reference")} FROM payouts WHERE user_id=? AND request_id=?
    UNION ALL SELECT 'BBPS',${comparable("request_id")},NULL,${comparable("status")},CAST(payable_paise AS CHAR),${comparable("provider_reference")} FROM bbps_orders WHERE user_id=? AND request_id=? LIMIT 2`,
    [customerId, ref, customerId, ref, customerId, ref],
  );
  return matches.length === 1 ? matches[0] : null;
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
    ...(owner
      ? {}
      : {
          history: await history(db, "SUPPORT", entity),
          ...(current.requestId
            ? {
                transaction: await linkedTransaction(
                  db,
                  current.customerId,
                  current.requestId,
                ),
              }
            : {}),
        }),
  };
}
export function createSupportService(pool) {
  return {
    async list(subject, admin, query) {
      const filter = admin
        ? parseSupportQueue(query)
        : listQuery(query, statuses);
      return transaction(pool, async (db) => {
        const actor = await assertActor(db, subject, admin);
        if (admin) return adminSupportQueue(db, filter, columns);
        return pageOf(
          db,
          {
            from: "ops_support_tickets t",
            columns,
            date: "t.created_at",
            id: "t.id",
            status: "t.status",
            where: ["t.customer_id=?"],
            params: [actor],
            search: ["CAST(t.id AS CHAR)", "t.transaction_reference"],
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
    async customer(subject, query) {
      fields(query, ["customerId"]);
      const customerId = id(query.customerId, "Customer ID");
      return transaction(pool, async (db) => {
        await assertActor(db, subject, true);
        return customer(db, customerId);
      });
    },
    async create(subject, body, admin = false) {
      fields(body, [
        "clientKey",
        "category",
        "subject",
        "requestId",
        "message",
        ...(admin ? ["customerId"] : []),
      ]);
      const clientKey = key(body.clientKey),
        category = choice(body.category, categories, "category"),
        title = text(body.subject, 160, "Subject"),
        requestId =
          body.requestId == null || body.requestId === ""
            ? null
            : reference(body.requestId),
        message = text(body.message, 2000, "Message");
      const target = admin ? id(body.customerId, "Customer ID") : null;
      return withActor(pool, subject, admin, async (db, actor) => {
        const customerId = admin
          ? (await customer(db, target, true)).id
          : actor;
        const existing = await one(
          db,
          `SELECT CAST(t.id AS CHAR) AS id,t.subject,t.category,t.transaction_reference AS requestId,m.body
          FROM ops_support_tickets t JOIN ops_support_messages m ON m.ticket_id=t.id AND m.actor_id=? AND m.client_key=t.client_key
          WHERE t.customer_id=? AND t.client_key=?`,
          [actor, customerId, clientKey],
        );
        if (existing) {
          if (
            existing.subject !== title ||
            existing.category !== category ||
            existing.requestId !== requestId ||
            existing.body !== message
          )
            throw conflict("Request key already used");
          return loadDetail(db, existing.id, admin ? null : actor);
        }
        const recent = await one(
          db,
          "SELECT COUNT(*) AS total FROM ops_support_tickets WHERE customer_id=? AND created_at>=UTC_TIMESTAMP(3)-INTERVAL 1 HOUR",
          [customerId],
        );
        if (Number(recent.total) >= 5)
          throw conflict(
            "Ticket limit reached. Reply to an existing ticket or try again later.",
          );
        await verifyReference(db, customerId, requestId, admin);
        await rows(
          db,
          `INSERT INTO ops_support_tickets (customer_id,client_key,category,subject,transaction_reference)
          VALUES (?,?,?,?,?)`,
          [customerId, clientKey, category, title, requestId],
        );
        const entity = await insertedId(db);
        await rows(
          db,
          `INSERT INTO ops_support_messages (ticket_id,actor_id,author_role,client_key,body)
          VALUES (?,?,?,?,?)`,
          [entity, actor, admin ? "ADMIN" : "CUSTOMER", clientKey, message],
        );
        await audit(db, {
          type: "SUPPORT",
          entity,
          actor,
          action: admin ? "TICKET_OPENED_BY_ADMIN" : "TICKET_OPENED",
          admin,
        });
        return loadDetail(db, entity, admin ? null : actor);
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
