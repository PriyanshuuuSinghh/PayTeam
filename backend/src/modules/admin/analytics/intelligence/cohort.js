// All payment readers share these predicates. No mutation of payment state.
// DATETIME fields are stored as UTC by the payment lifecycle. Compare literal
// UTC bounds instead of wrapping date columns in UNIX_TIMESTAMP.
export const fundedDmt = `p.beneficiary_gateway = 'PAYTEAM_LOCAL_BANK'
  AND EXISTS (SELECT 1 FROM dmt_payout_dispatch_details d
    WHERE d.payout_id = p.id AND d.user_id = p.user_id)
  AND EXISTS (SELECT 1 FROM wallet_ledger_entries le
    WHERE le.payout_id = p.id AND le.user_id = p.user_id
      AND le.wallet_balance_type = 'MAIN' AND le.entry_type = 'DEBIT'
      AND le.reason = 'PAYOUT_DEBIT' AND le.amount * 100 = p.total_debit_paise)`;

export const addMoneyEvidence = `EXISTS (SELECT 1 FROM payment_state_events e
    WHERE e.payment_id = p.id AND e.reason = 'PG5_ORDER_CREATED'
      AND e.previous_state IS NULL AND e.new_state = 'INITIATED')`;

export const unresolvedPayin = (status, flag) => `(${status} IN ('INITIATED', 'PENDING') OR ${flag} = 1)`;

export const payinOutcome = `CASE WHEN ${unresolvedPayin("p.status", "p.reconciliation_required")}
  THEN 'unresolved' WHEN p.status = 'SUCCESS' THEN 'successful'
  WHEN p.status = 'REVERSED' THEN 'reversed' ELSE 'failed' END`;
export const bbpsOutcome = `CASE p.status WHEN 'SUCCESS' THEN 'successful'
  WHEN 'PENDING' THEN 'unresolved' WHEN 'REFUNDED' THEN 'refunded' ELSE 'failed' END`;
export const dmtOutcome = `CASE WHEN p.reconciliation_required = 1 OR p.status IN ('PENDING','UNKNOWN')
  THEN 'unresolved' WHEN p.status = 'SUCCESS' THEN 'successful'
  WHEN p.status = 'CANCELLED' THEN 'cancelled' ELSE 'failed' END`;

// Caller supplies a trusted SQL predicate builder, never request text.
export function payinCohort(where) {
  return `
    SELECT 'Add Money' AS service, p.gateway_code AS gateway, p.user_id,
      p.initiated_at AS initiated, ${payinOutcome} AS outcome,
      p.wallet_credit_paise AS principal, p.payable_amount_paise AS attempted, p.reconciliation_required AS flagged
    FROM payment_transactions p WHERE (${where("p.initiated_at")}) AND ${addMoneyEvidence}`;
}

export function transactionCohort(where) {
  return `${payinCohort(where)}
    UNION ALL
    SELECT 'BBPS', NULL, p.user_id, p.created_at, ${bbpsOutcome}, p.bill_paise, p.payable_paise, 0
    FROM bbps_orders p WHERE ${where("p.created_at")}
    UNION ALL
    SELECT 'DMT Payouts', NULL, p.user_id, p.created_at, ${dmtOutcome},
      p.amount_paise, p.amount_paise, p.reconciliation_required
    FROM payouts p WHERE ${where("p.created_at")} AND ${fundedDmt}`;
}

export const utcEpoch = column => `TIMESTAMPDIFF(SECOND, '1970-01-01 00:00:00', ${column})`;
export const bounds = column => `${column} >= ? AND ${column} < ?`;
