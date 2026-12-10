import pool from "../../../config/db.js";
import { invalid } from "../payment.errors.js";

const PAGE_SIZE = 20;

function rupees(value) {
  const paise = BigInt(value);
  return `${paise / 100n}.${String(paise % 100n).padStart(2, "0")}`;
}

export function createDmtReconciliationQueue({ db = pool } = {}) {
  return async function list({
    offset = 0,
    developmentAvailable = false,
  } = {}) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000)
      throw invalid("Invalid reconciliation offset");
    const [rows] = await db.execute(
      `SELECT source,id,userId,requestId,status,amountPaise,enteredPaise,
      providerReference,createdAt FROM (
        SELECT 'WALLET' AS source,CAST(p.id AS CHAR) AS id,CAST(p.user_id AS CHAR) AS userId,
          p.request_id AS requestId,p.status,CAST(p.amount_paise AS CHAR) AS amountPaise,
          CAST(p.total_debit_paise AS CHAR) AS enteredPaise,p.provider_reference AS providerReference,
          p.created_at AS createdAt
        FROM payouts p JOIN dmt_payout_dispatch_details d ON d.payout_id=p.id AND d.user_id=p.user_id
        JOIN payout_dispatch_outbox o ON o.payout_id=p.id
        WHERE p.status IN ('PENDING','UNKNOWN') AND o.state IN ('SUBMITTING','UNCERTAIN')
        UNION ALL
        SELECT 'DEVELOPMENT_TEST' AS source,CAST(p.id AS CHAR) AS id,CAST(p.user_id AS CHAR) AS userId,
          p.request_id AS requestId,p.status,CAST(p.amount_paise AS CHAR) AS amountPaise,
          CAST(p.amount_paise+p.fee_paise AS CHAR) AS enteredPaise,p.provider_reference AS providerReference,
          p.created_at AS createdAt
        FROM dmt_dev_unfunded_payouts p
        WHERE p.status IN ('PENDING','UNKNOWN') AND p.dispatch_state IN ('SUBMITTING','WAITING')
      ) queue ORDER BY createdAt ASC,source,id LIMIT ? OFFSET ?`,
      [PAGE_SIZE + 1, offset],
    );
    return {
      requests: rows
        .slice(0, PAGE_SIZE)
        .map((row) => ({
          source: row.source,
          payoutId: row.id,
          userId: row.userId,
          requestId: row.requestId,
          status: row.status,
          amount: rupees(row.amountPaise),
          enteredAmount: rupees(row.enteredPaise),
          providerReference: row.providerReference || null,
          initiatedAt: row.createdAt,
          reconciliationAvailable:
            row.source === "WALLET" || developmentAvailable,
        })),
      nextOffset: rows.length > PAGE_SIZE ? offset + PAGE_SIZE : null,
    };
  };
}
