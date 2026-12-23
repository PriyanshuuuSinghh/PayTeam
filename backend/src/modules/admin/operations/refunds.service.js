import { rows, transaction } from "./repository.js";
import ApiError from "../../../utils/ApiError.js";
import { fields, invalid, listQuery, reference } from "./validation.js";

// Only posted wallet credits linked to the original payout debit are refunds.
// A failed/pending transaction alone, PG reversal, or BBPS debit is not evidence.
const refundSource = `wallet_ledger_entries credit
  JOIN payouts p ON p.id=credit.payout_id AND p.user_id=credit.user_id
  JOIN wallet_ledger_entries debit ON debit.id=credit.related_entry_id
    AND debit.payout_id=p.id AND debit.user_id=p.user_id
  JOIN users u ON u.id=p.user_id`;
const refundPredicates = [
  "credit.wallet_balance_type='MAIN'",
  "credit.entry_type='CREDIT'",
  "credit.reason='PAYOUT_RELEASE'",
  "debit.wallet_balance_type='MAIN'",
  "debit.entry_type='DEBIT'",
  "debit.reason='PAYOUT_DEBIT'",
  "credit.created_at>=?",
  "credit.created_at<?",
];

const rupees = (value) => {
  const paise = BigInt(value);
  return `${paise / 100n}.${String(paise % 100n).padStart(2, "0")}`;
};

export function createRefundsService(
  pool,
  { enabled = () => process.env.NIXASOFT_DMT_PAYOUT_ENABLED === "true" } = {},
) {
  return {
    // A read-only preview. The existing reconciliation operation rechecks
    // the dispatch and reservation under lock before releasing any money.
    async candidate(query) {
      fields(query, ["requestId"]);
      const requestId = reference(query.requestId);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(requestId))
        throw invalid("Invalid DMT request ID");
      if (!enabled())
        throw new ApiError(
          503,
          "DMT payout reconciliation is disabled",
          [],
          "NOT_CONFIGURED",
        );
      const [row] = await rows(
        pool,
        `SELECT p.request_id AS requestId,
        CAST(p.user_id AS CHAR) AS customerId, u.name AS customerName,
        p.status, p.provider_reference AS providerReference,
        CAST(p.amount_paise AS CHAR) AS amountPaise,
        CAST(r.amount_paise AS CHAR) AS refundPaise
        FROM payouts p
        JOIN users u ON u.id=p.user_id
        JOIN dmt_payout_dispatch_details d ON d.payout_id=p.id AND d.user_id=p.user_id
        JOIN payout_dispatch_outbox o ON o.payout_id=p.id
        JOIN payout_reservations r ON r.payout_id=p.id AND r.user_id=p.user_id
        JOIN wallet_ledger_entries debit ON debit.id=r.debit_entry_id
          AND debit.payout_id=p.id AND debit.user_id=p.user_id
        WHERE p.request_id=? AND p.status IN ('PENDING','UNKNOWN')
          AND o.state IN ('SUBMITTING','UNCERTAIN')
          AND r.state='HELD' AND r.amount_paise=p.total_debit_paise
          AND debit.entry_type='DEBIT' AND debit.reason='PAYOUT_DEBIT'
          AND debit.wallet_balance_type='MAIN' AND debit.amount*100=r.amount_paise
          AND NOT EXISTS (SELECT 1 FROM wallet_ledger_entries credit
            WHERE credit.payout_id=p.id AND credit.entry_type='CREDIT'
              AND credit.reason='PAYOUT_RELEASE')`,
        [requestId],
      );
      if (!row)
        throw new ApiError(
          409,
          "No eligible unresolved wallet-funded DMT payout found. Check the request ID, its final status and refund history.",
          [],
          "REFUND_NOT_ELIGIBLE",
        );
      return {
        ...row,
        source: "WALLET",
        reconciliationAvailable: true,
        amount: rupees(row.amountPaise),
        enteredAmount: rupees(row.refundPaise),
      };
    },
    async history(query) {
      const q = listQuery(query, []);
      const predicates = [...refundPredicates];
      const params = [q.start, q.end];
      if (q.search) {
        predicates.push(`(p.request_id=? OR CAST(p.user_id AS CHAR)=?
          OR CAST(credit.id AS CHAR)=?)`);
        params.push(q.search, q.search, q.search);
      }
      const from = `FROM ${refundSource} WHERE ${predicates.join(" AND ")}`;
      return transaction(pool, async (db) => {
        const [summary] = await rows(
          db,
          `SELECT COUNT(*) AS total,
            CAST(CAST(COALESCE(SUM(credit.amount),0)*100 AS DECIMAL(65,0)) AS CHAR) AS refundedPaise
          ${from}`,
          params,
        );
        const records = await rows(
          db,
          `SELECT CAST(credit.id AS CHAR) AS id,
            p.request_id AS requestId, CAST(p.user_id AS CHAR) AS customerId,
            u.name AS customerName, 'PAYOUT' AS service,
            CAST(p.amount_paise AS CHAR) AS transactionAmountPaise,
            CAST(CAST(credit.amount*100 AS DECIMAL(65,0)) AS CHAR) AS refundedPaise,
            p.status AS transactionStatus, 'REFUNDED' AS status,
            p.created_at AS transactionAt, credit.created_at AS refundedAt,
            CAST(debit.id AS CHAR) AS debitEntryId
          ${from}
          ORDER BY credit.created_at DESC, credit.id DESC LIMIT ? OFFSET ?`,
          [...params, q.pageSize, q.offset],
        );
        return {
          rows: records,
          total: Number(summary.total),
          refundedPaise: summary.refundedPaise,
          page: q.page,
          pageSize: q.pageSize,
        };
      });
    },
  };
}
