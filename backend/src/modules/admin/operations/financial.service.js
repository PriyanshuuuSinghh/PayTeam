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
  expectedRevision,
  fields,
  id,
  invalid,
  listQuery,
  paise,
  reference,
  text,
  conflict,
} from "./validation.js";

const sources = {
  PG: {
    table: "payment_transactions",
    col: "payment_id",
    amount: "payable_amount_paise",
  },
  PAYOUT: { table: "payouts", col: "payout_id", amount: "amount_paise" },
  BBPS: { table: "bbps_orders", col: "bbps_order_id", amount: "bill_paise" },
};
const caseFrom = `ops_financial_cases c
 LEFT JOIN payment_transactions pg ON pg.id=c.payment_id
 LEFT JOIN payouts p ON p.id=c.payout_id
 LEFT JOIN bbps_orders b ON b.id=c.bbps_order_id`;
const caseColumns = `CAST(c.id AS CHAR) AS id,c.kind,c.status,c.revision,
 CASE WHEN c.payment_id IS NOT NULL THEN 'PG' WHEN c.payout_id IS NOT NULL THEN 'PAYOUT' ELSE 'BBPS' END AS service,
 COALESCE(pg.request_id,p.request_id,b.request_id) AS requestId,
 CAST(COALESCE(pg.user_id,p.user_id,b.user_id) AS CHAR) AS customerId,
 CAST(c.platform_amount_paise AS CHAR) AS amountPaise,c.platform_status AS platformStatus,
 CAST(c.observed_amount_paise AS CHAR) AS observedAmountPaise,c.observed_status AS observedStatus,
 c.resolution,c.evidence_reference AS evidenceReference,c.reason,
 c.created_at AS createdAt,c.updated_at AS updatedAt`;
const statuses = ["OPEN", "IN_REVIEW", "RESOLVED", "REJECTED"];
const kind = (value) =>
  choice(value, ["REFUND", "RECONCILIATION"], "case type");
async function getCase(db, type, entity) {
  return mustFind(
    await one(
      db,
      `SELECT ${caseColumns} FROM ${caseFrom} WHERE c.kind=? AND c.id=?`,
      [type, entity],
    ),
  );
}
async function lookup(db, service, requestId, lock = false) {
  const src = sources[choice(service, Object.keys(sources), "service")];
  return mustFind(
    await one(
      db,
      `SELECT CAST(id AS CHAR) AS id, CAST(user_id AS CHAR) AS customerId,
    CAST(${src.amount} AS CHAR) AS amountPaise,status,request_id AS requestId
    FROM ${src.table} WHERE request_id=? ${lock ? "FOR SHARE" : ""}`,
      [requestId],
    ),
  );
}
function comparableStatus(status) {
  return ["INITIATED", "PENDING"].includes(status)
    ? "PENDING"
    : ["UNKNOWN", "CANCELLED", "REVERSED"].includes(status)
      ? null
      : status;
}
export function comparison(platform, observedAmount, observedStatus) {
  // A reversal is not synonymous with a provider refund. UNKNOWN is not a
  // definitive provider outcome and never establishes a match.
  const normalized = comparableStatus(platform.status);
  return normalized !== null &&
    normalized === observedStatus &&
    BigInt(platform.amountPaise) === BigInt(observedAmount)
    ? "MATCHED"
    : "MISMATCH_CONFIRMED";
}
export function createFinancialService(pool) {
  return {
    async list(type, query) {
      kind(type);
      return transaction(pool, (db) =>
        pageOf(
          db,
          {
            from: caseFrom,
            columns: caseColumns,
            date: "c.created_at",
            id: "c.id",
            status: "c.status",
            where: ["c.kind=?"],
            params: [type],
            search: [
              "pg.request_id",
              "p.request_id",
              "b.request_id",
              "CAST(c.id AS CHAR)",
              "CAST(COALESCE(pg.user_id,p.user_id,b.user_id) AS CHAR)",
            ],
          },
          listQuery(query, statuses),
        ),
      );
    },
    async preview(query) {
      fields(query, ["service", "requestId"]);
      const service = choice(query.service, Object.keys(sources), "service");
      return {
        service,
        ...(await lookup(pool, service, reference(query.requestId))),
      };
    },
    async detail(type, entity) {
      kind(type);
      id(entity);
      return transaction(pool, async (db) => ({
        ...(await getCase(db, type, entity)),
        history: await history(db, type, entity),
      }));
    },
    async create(subject, type, body) {
      kind(type);
      fields(body, ["service", "requestId", "reason"]);
      const service = choice(body.service, Object.keys(sources), "service");
      const requestId = reference(body.requestId),
        reason = text(body.reason, 500, "Reason");
      return withActor(pool, subject, true, async (db, actor) => {
        const source = await lookup(db, service, requestId, true);
        const col = sources[service].col;
        const existing = await one(
          db,
          `SELECT CAST(id AS CHAR) AS id FROM ops_financial_cases WHERE kind=? AND ${col}=?`,
          [type, source.id],
        );
        if (existing)
          throw conflict(
            `Case #${existing.id} already exists for this transaction`,
          );
        await rows(
          db,
          `INSERT INTO ops_financial_cases (kind,${col},platform_amount_paise,platform_status,reason,created_by,updated_by)
          VALUES (?,?,?,?,?,?,?)`,
          [
            type,
            source.id,
            source.amountPaise,
            source.status,
            reason,
            actor,
            actor,
          ],
        );
        const entity = await insertedId(db);
        await audit(db, {
          type,
          entity,
          actor,
          action: "CASE_OPENED",
          note: reason,
        });
        return getCase(db, type, entity);
      });
    },
    async review(subject, type, entity, body) {
      kind(type);
      id(entity);
      fields(body, [
        "revision",
        "action",
        "note",
        "evidenceReference",
        "observedAmountPaise",
        "observedStatus",
      ]);
      const action = choice(
        body.action,
        type === "REFUND"
          ? ["REVIEW", "RECORD_EXTERNAL_REFUND", "REJECT"]
          : ["REVIEW", "COMPARE"],
        "action",
      );
      const note = text(body.note, 500, "Review note");
      return withActor(pool, subject, true, async (db, actor) => {
        const locked = mustFind(
          await one(
            db,
            "SELECT status,revision FROM ops_financial_cases WHERE kind=? AND id=? FOR UPDATE",
            [type, entity],
          ),
        );
        expectedRevision(locked, body.revision);
        if (!["OPEN", "IN_REVIEW"].includes(locked.status))
          throw conflict("This case is closed");
        const current = await getCase(db, type, entity);
        const source = await lookup(
          db,
          current.service,
          current.requestId,
          true,
        );
        let status = "IN_REVIEW",
          resolution = null,
          evidence = null,
          observedAmount = null,
          observedStatus = null;
        if (action === "REVIEW") {
          if (
            locked.status !== "OPEN" ||
            body.evidenceReference != null ||
            body.observedAmountPaise != null ||
            body.observedStatus != null
          )
            throw invalid("Invalid review action");
        } else {
          evidence = text(body.evidenceReference, 128, "Evidence reference");
          if (action === "REJECT") {
            if (body.observedAmountPaise != null || body.observedStatus != null)
              throw invalid("Unexpected refund evidence");
            status = "REJECTED";
            resolution = "NOT_REFUNDABLE";
          } else {
            observedAmount = paise(
              body.observedAmountPaise,
              "Observed amount",
              action === "COMPARE",
            );
            observedStatus = choice(
              body.observedStatus,
              action === "COMPARE"
                ? ["SUCCESS", "FAILED", "PENDING"]
                : ["REFUNDED"],
              "provider status",
            );
            if (
              action === "RECORD_EXTERNAL_REFUND" &&
              BigInt(observedAmount) > BigInt(source.amountPaise)
            )
              throw invalid("Refund amount exceeds transaction amount");
            status = "RESOLVED";
            resolution =
              action === "COMPARE"
                ? comparison(source, observedAmount, observedStatus)
                : "EXTERNAL_REFUND_RECORDED";
          }
        }
        await rows(
          db,
          `UPDATE ops_financial_cases SET status=?,resolution=?,evidence_reference=?,observed_amount_paise=?,
          observed_status=?,platform_amount_paise=?,platform_status=?,updated_by=?,updated_at=UTC_TIMESTAMP(3),revision=revision+1 WHERE id=?`,
          [
            status,
            resolution,
            evidence,
            observedAmount,
            observedStatus,
            source.amountPaise,
            source.status,
            actor,
            entity,
          ],
        );
        await audit(db, {
          type,
          entity,
          actor,
          action: resolution || "CASE_REVIEWED",
          note,
        });
        return getCase(db, type, entity);
      });
    },
    async flaggedPayments(query) {
      // These are the existing engine's reconciliation flags, not new fraud
      // classifications or inferred mismatches. Amount is the provider-facing
      // amount, not wallet credit or a payout reservation.
      const from = `(
        SELECT CONCAT('PG:',pg.id) AS id, 'PG' AS service, pg.request_id, pg.user_id,
          pg.payable_amount_paise AS amount_paise,pg.status,pg.created_at,
          c.id AS case_id FROM payment_transactions pg
          LEFT JOIN ops_financial_cases c ON c.kind='RECONCILIATION' AND c.payment_id=pg.id
          WHERE pg.reconciliation_required=1
        UNION ALL
        SELECT CONCAT('PAYOUT:',p.id), 'PAYOUT',p.request_id,p.user_id,p.amount_paise,p.status,p.created_at,
          c.id FROM payouts p LEFT JOIN ops_financial_cases c ON c.kind='RECONCILIATION' AND c.payout_id=p.id
          WHERE p.reconciliation_required=1
      ) flagged`;
      return transaction(pool, (db) =>
        pageOf(
          db,
          {
            from,
            columns: `flagged.id,flagged.service,flagged.request_id AS requestId,
          CAST(flagged.user_id AS CHAR) AS customerId,CAST(flagged.amount_paise AS CHAR) AS amountPaise,
          flagged.status,CAST(flagged.case_id AS CHAR) AS caseId,flagged.created_at AS createdAt`,
            date: "flagged.created_at",
            id: "flagged.id",
            status: "flagged.status",
            search: [
              "flagged.request_id",
              "CAST(flagged.user_id AS CHAR)",
              "CAST(flagged.case_id AS CHAR)",
            ],
          },
          listQuery(query, [
            "INITIATED",
            "PENDING",
            "UNKNOWN",
            "SUCCESS",
            "FAILED",
            "CANCELLED",
            "REVERSED",
          ]),
        ),
      );
    },
    async walletReleases(query) {
      return transaction(pool, (db) =>
        pageOf(
          db,
          {
            from: "wallet_ledger_entries l JOIN payouts p ON p.id=l.payout_id",
            columns: `CAST(l.id AS CHAR) AS id,p.request_id AS requestId,CAST(l.user_id AS CHAR) AS customerId,
          CAST(CAST(l.amount*100 AS UNSIGNED) AS CHAR) AS amountPaise,'RELEASED' AS status,l.created_at AS createdAt`,
            date: "l.created_at",
            id: "l.id",
            status: "'RELEASED'",
            where: [
              "l.reason='PAYOUT_RELEASE'",
              "l.entry_type='CREDIT'",
              "l.related_entry_id IS NOT NULL",
            ],
            search: ["p.request_id", "CAST(l.user_id AS CHAR)"],
          },
          listQuery(query, ["RELEASED"]),
        ),
      );
    },
  };
}
