import {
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
  listQuery,
  text,
} from "./validation.js";
const statuses = [
  "UNREVIEWED",
  "OPEN",
  "IN_REVIEW",
  "ESCALATED",
  "RESOLVED",
  "DISMISSED",
];
const from = "login_logs l LEFT JOIN ops_risk_cases c ON c.login_log_id=l.id";
const columns = `CAST(l.id AS CHAR) AS id,CAST(l.user_id AS CHAR) AS customerId,l.risk_reason AS reason,
 l.status AS loginStatus,l.device_type AS device,l.browser,l.created_at AS createdAt,
 CAST(c.id AS CHAR) AS caseId,COALESCE(c.status,'UNREVIEWED') AS status,c.revision`;
async function detail(db, logId) {
  const record = mustFind(
    await one(
      db,
      `SELECT ${columns} FROM ${from} WHERE l.id=? AND l.risk_reason IS NOT NULL AND l.event_stage='outcome'`,
      [logId],
    ),
  );
  return {
    ...record,
    history: record.caseId ? await history(db, "RISK", record.caseId) : [],
  };
}
export function createRiskService(pool) {
  return {
    async list(query) {
      return transaction(pool, (db) =>
        pageOf(
          db,
          {
            from,
            columns,
            date: "l.created_at",
            id: "l.id",
            status: "COALESCE(c.status,'UNREVIEWED')",
            where: ["l.risk_reason IS NOT NULL", "l.event_stage='outcome'"],
            search: [
              "CAST(l.id AS CHAR)",
              "CAST(l.user_id AS CHAR)",
              "CAST(c.id AS CHAR)",
            ],
          },
          listQuery(query, statuses),
        ),
      );
    },
    detail: (logId) => transaction(pool, (db) => detail(db, id(logId))),
    async review(subject, logId, body) {
      id(logId);
      fields(body, ["revision", "status", "note"]);
      const status = choice(body.status, statuses.slice(1), "status"),
        note = text(body.note, 500, "Investigation note");
      return withActor(pool, subject, true, async (db, actor) => {
        await detail(db, logId);
        const current = await one(
          db,
          "SELECT CAST(id AS CHAR) AS id,status,revision FROM ops_risk_cases WHERE login_log_id=? FOR UPDATE",
          [logId],
        );
        let entity;
        if (!current) {
          if (body.revision !== null || status !== "OPEN")
            throw invalid("Open an investigation first");
          await rows(
            db,
            "INSERT INTO ops_risk_cases (login_log_id,created_by,updated_by) VALUES (?,?,?)",
            [logId, actor, actor],
          );
          entity = await insertedId(db);
        } else {
          expectedRevision(current, body.revision);
          if (["RESOLVED", "DISMISSED"].includes(current.status))
            throw conflict("Investigation is closed");
          if (status === current.status || status === "OPEN")
            throw invalid("Choose a new investigation status");
          await rows(
            db,
            "UPDATE ops_risk_cases SET status=?,revision=revision+1,updated_by=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?",
            [status, actor, current.id],
          );
          entity = current.id;
        }
        await audit(db, {
          type: "RISK",
          entity,
          actor,
          action: `RISK_${status}`,
          note,
        });
        return detail(db, logId);
      });
    },
  };
}
