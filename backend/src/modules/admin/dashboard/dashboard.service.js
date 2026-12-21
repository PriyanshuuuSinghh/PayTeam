import pool from "../../../config/db.js";
import { getKolkataDayWindow } from "../../../utils/metricRecordWindow.js";

function toCount(value) {
  return Number(value ?? 0);
}

function toRate(successful, failed) {
  const resolved = successful + failed;
  return resolved > 0 ? Number(((successful / resolved) * 100).toFixed(2)) : null;
}

async function getCustomerSummary(db) {
  const [[row]] = await db.execute(
    `SELECT
       COUNT(*) AS total,
       COUNT(CASE WHEN u.status = 'active' THEN 1 END) AS active
     FROM users u
     JOIN roles r ON r.id = u.role_id
     WHERE r.slug = 'US'`,
  );

  return {
    total: toCount(row.total),
    active: toCount(row.active),
  };
}

async function getWalletSummary(start, end, db) {
  const [[balance]] = await db.execute(
    `SELECT
       CAST(COALESCE(SUM(
         w.mainbalance + w.pgbalance + w.qrbalance + w.settlementwallet
       ), 0.00) AS CHAR) AS total_balance,
       CAST(COALESCE(SUM(w.mainbalance), 0.00) AS CHAR) AS main_balance,
       CAST(COALESCE(SUM(w.pgbalance), 0.00) AS CHAR) AS pg_balance,
       CAST(COALESCE(SUM(w.qrbalance), 0.00) AS CHAR) AS qr_balance,
       CAST(COALESCE(SUM(w.settlementwallet), 0.00) AS CHAR) AS settlement_balance,
       CAST(COALESCE(SUM(w.lockamount), 0.00) AS CHAR) AS locked_amount,
       COUNT(*) - COUNT(w.user_id) AS missing_wallets
     FROM users u
     JOIN roles r ON r.id = u.role_id
     LEFT JOIN user_wallets w ON w.user_id = u.id
     WHERE r.slug = 'US'`,
  );

  const [[movement]] = await db.execute(
    `SELECT
       CAST(COALESCE(SUM(CASE
         WHEN entry_type IN ('CREDIT', 'CASHBACK') THEN amount ELSE 0 END
       ), 0.00) AS CHAR) AS credits,
       CAST(COALESCE(SUM(CASE
         WHEN entry_type IN ('DEBIT', 'REVERSAL') THEN amount ELSE 0 END
       ), 0.00) AS CHAR) AS debits,
       CAST(COALESCE(SUM(CASE
         WHEN entry_type = 'ADJUSTMENT' THEN amount ELSE 0 END
       ), 0.00) AS CHAR) AS adjustments
     FROM wallet_ledger_entries le
     JOIN users u ON u.id = le.user_id
     JOIN roles r ON r.id = u.role_id
     WHERE r.slug = 'US'
       AND le.wallet_balance_type = 'MAIN'
       AND le.created_at >= FROM_UNIXTIME(?)
       AND le.created_at < FROM_UNIXTIME(?)`,
    [start, end],
  );

  return {
    totalBalance: Number(balance.missing_wallets) === 0
      ? balance.total_balance
      : null,
    currency: "INR",
    missingWalletCount: toCount(balance.missing_wallets),
    // lockamount may overlap spendable balances; never add it again.
    balanceBasis: "sum of MAIN, PG, QR and settlement customer balances; locked amount excluded",
    balances: {
      main: balance.main_balance,
      pg: balance.pg_balance,
      qr: balance.qr_balance,
      settlement: balance.settlement_balance,
      locked: balance.locked_amount,
    },
    today: {
      credits: movement.credits,
      debits: movement.debits,
      adjustments: movement.adjustments,
      currency: "INR",
      walletBalanceType: "MAIN",
      movementBasis: "gross MAIN customer ledger movements posted today, not all-wallet activity or net cash flow",
      creditsBasis: "CREDIT and CASHBACK entries, including refunds and payout releases",
      debitsBasis: "DEBIT and REVERSAL entries, including payout holds and Add Money reversals",
      adjustmentsBasis: "gross ADJUSTMENT entry amounts, not signed net adjustments",
    },
  };
}

async function getAddMoneySummary(start, end, db) {
  const [[row]] = await db.execute(
    `SELECT
       COUNT(*) AS total,
       COUNT(CASE WHEN status = 'SUCCESS' AND reconciliation_required = 0 THEN 1 END) AS successful,
       COUNT(CASE WHEN status = 'FAILED' AND reconciliation_required = 0 THEN 1 END) AS failed,
       COUNT(CASE WHEN status = 'REVERSED' AND reconciliation_required = 0 THEN 1 END) AS reversed,
       COUNT(CASE WHEN status IN ('INITIATED', 'PENDING')
         OR reconciliation_required = 1 THEN 1 END) AS unresolved,
       COUNT(CASE WHEN reconciliation_required = 1 THEN 1 END) AS reconciliation_required,
       CAST(COALESCE(SUM(payable_amount_paise), 0) AS CHAR) AS volume_paise
     FROM payment_transactions
     WHERE initiated_at >= FROM_UNIXTIME(?) AND initiated_at < FROM_UNIXTIME(?)`,
    [start, end],
  );

  const successful = toCount(row.successful);
  const failed = toCount(row.failed);
  const reversed = toCount(row.reversed);

  return {
    service: "Add Money",
    total: toCount(row.total),
    successful,
    failed,
    reversed,
    reconciliationRequired: toCount(row.reconciliation_required),
    unresolved: toCount(row.unresolved),
    volumePaise: row.volume_paise,
    volumeBasis: "payable amount of today's initiated Add Money requests, including unresolved attempts",
    successRate: toRate(successful, failed + reversed),
    successRateBasis: "successful / (successful + failed + reversed); excludes unresolved and reconciliation-flagged records",
  };
}

async function getBbpsSummary(start, end, db) {
  const [[row]] = await db.execute(
    `SELECT
       COUNT(*) AS total,
       COUNT(CASE WHEN status = 'SUCCESS' THEN 1 END) AS successful,
       COUNT(CASE WHEN status = 'FAILED' THEN 1 END) AS failed,
       COUNT(CASE WHEN status = 'REFUNDED' THEN 1 END) AS refunded,
       COUNT(CASE WHEN status = 'PENDING' THEN 1 END) AS unresolved,
       CAST(COALESCE(SUM(payable_paise), 0) AS CHAR) AS volume_paise
     FROM bbps_orders
     WHERE created_at >= FROM_UNIXTIME(?) AND created_at < FROM_UNIXTIME(?)`,
    [start, end],
  );

  const successful = toCount(row.successful);
  const failed = toCount(row.failed);
  const refunded = toCount(row.refunded);

  return {
    service: "BBPS",
    total: toCount(row.total),
    successful,
    failed,
    refunded,
    unresolved: toCount(row.unresolved),
    volumePaise: row.volume_paise,
    volumeBasis: "payable amount of today's BBPS orders, including pending orders",
    successRate: toRate(successful, failed + refunded),
    successRateBasis: "successful / (successful + failed + refunded); excludes pending",
  };
}

async function getDmtSummary(start, end, db) {
  // Confirmation atomically persists DMT dispatch details and the original MAIN
  // debit. Finalization consumes or releases that hold; it never removes the
  // original debit. Do not require a currently held reservation or net debit.
  const [[row]] = await db.execute(
    `SELECT
       COUNT(*) AS total,
       COUNT(CASE WHEN status = 'SUCCESS' AND reconciliation_required = 0 THEN 1 END) AS successful,
       COUNT(CASE WHEN status = 'FAILED' AND reconciliation_required = 0 THEN 1 END) AS failed,
       COUNT(CASE WHEN status = 'CANCELLED' AND reconciliation_required = 0 THEN 1 END) AS cancelled,
       COUNT(CASE WHEN status IN ('PENDING', 'UNKNOWN')
         OR reconciliation_required = 1 THEN 1 END) AS unresolved,
       COUNT(CASE WHEN reconciliation_required = 1 THEN 1 END) AS reconciliation_required,
       CAST(COALESCE(SUM(amount_paise), 0) AS CHAR) AS volume_paise
     FROM payouts p
     WHERE p.created_at >= FROM_UNIXTIME(?) AND p.created_at < FROM_UNIXTIME(?)
       AND p.beneficiary_gateway = 'PAYTEAM_LOCAL_BANK'
       AND EXISTS (
         SELECT 1 FROM dmt_payout_dispatch_details d
         WHERE d.payout_id = p.id AND d.user_id = p.user_id
       )
       AND EXISTS (
         SELECT 1 FROM wallet_ledger_entries le
         WHERE le.payout_id = p.id AND le.user_id = p.user_id
           AND le.wallet_balance_type = 'MAIN'
           AND le.entry_type = 'DEBIT' AND le.reason = 'PAYOUT_DEBIT'
           AND le.amount * 100 = p.total_debit_paise
       )`,
    [start, end],
  );

  const successful = toCount(row.successful);
  const failed = toCount(row.failed);

  return {
    service: "DMT Payouts",
    total: toCount(row.total),
    successful,
    failed,
    cancelled: toCount(row.cancelled),
    reconciliationRequired: toCount(row.reconciliation_required),
    unresolved: toCount(row.unresolved),
    volumePaise: row.volume_paise,
    fundingBasis: "immutable PAYTEAM_LOCAL_BANK payout snapshot, owner-matched DMT dispatch details and original MAIN PAYOUT_DEBIT matching total debit; retained after release",
    volumeBasis: "principal of today's confirmed wallet-funded DMT attempts, including unresolved, failed and cancelled attempts; excludes development-unfunded payouts",
    successRate: toRate(successful, failed),
    successRateBasis: "successful / (successful + failed); excludes unresolved, reconciliation-flagged and pre-dispatch cancelled records",
  };
}

async function getKycSummary(db) {
  const [[row]] = await db.execute(
    `SELECT
       COUNT(CASE WHEN kc.status = 'submitted' THEN 1 END) AS pending,
       COUNT(CASE WHEN kc.status = 'under_review' THEN 1 END) AS under_review
     FROM kyc_cases kc
     JOIN users u ON u.id = kc.user_id
     JOIN roles r ON r.id = u.role_id
     WHERE r.slug = 'US'`,
  );

  return {
    pending: toCount(row.pending),
    underReview: toCount(row.under_review),
    unit: "KYC applications",
    pendingBasis: "submitted applications awaiting review; draft/pending onboarding excluded",
  };
}

export async function getDashboardSummary({ now = Date.now() / 1000, db = pool } = {}) {
  const { start, end } = getKolkataDayWindow(now);

  const [
    customers,
    wallet,
    addMoney,
    bbps,
    dmt,
    kyc,
  ] = await Promise.all([
    getCustomerSummary(db),
    getWalletSummary(start, end, db),
    getAddMoneySummary(start, end, db),
    getBbpsSummary(start, end, db),
    getDmtSummary(start, end, db),
    getKycSummary(db),
  ]);

  const services = [addMoney, bbps, dmt];
  const totalTransactions = services.reduce((sum, item) => sum + item.total, 0);
  const successfulTransactions = services.reduce(
    (sum, item) => sum + item.successful,
    0,
  );
  const failedPayments = addMoney.failed + bbps.failed + bbps.refunded + dmt.failed;
  const unresolvedTransactions = services.reduce(
    (sum, item) => sum + item.unresolved,
    0,
  );

  // A cancellation before dispatch is not a provider outcome. Reversals and
  // BBPS refunds are resolved non-successes, counted once in the denominator.
  const successRate = toRate(successfulTransactions, failedPayments + addMoney.reversed);

  return {
    window: {
      start,
      end,
      timezone: "Asia/Kolkata",
      date: new Date((start + 19800) * 1000).toISOString().slice(0, 10),
    },
    customers,
    transactions: {
      total: totalTransactions,
      successful: successfulTransactions,
      failedPayments,
      reversed: addMoney.reversed,
      refunded: bbps.refunded, // subset of failedPayments
      cancelled: dmt.cancelled,
      reconciliationRequired: addMoney.reconciliationRequired + dmt.reconciliationRequired,
      unresolved: unresolvedTransactions,
      volumePaise: (
        BigInt(addMoney.volumePaise) +
        BigInt(bbps.volumePaise) +
        BigInt(dmt.volumePaise)
      ).toString(),
      currency: "INR",
      volumeBasis: "sum of payable Add Money attempts, payable BBPS orders and funded DMT principal for today; includes unresolved attempts, not revenue",
      failedPaymentsBasis: "resolved FAILED Add Money, FAILED/REFUNDED BBPS and FAILED funded DMT; excludes reversals, cancellations and reconciliation-flagged records",
      reconciliationRequiredBasis: "flagged Add Money and funded DMT attempts initiated today; subset of unresolved",
      unresolvedBasis: "pending/initiated/unknown or reconciliation-flagged records initiated today; flags take precedence over outcomes; not the historical backlog",
      successRate,
      successRateBasis: "successful / (successful + failedPayments + Add Money reversals) across Add Money, BBPS and funded DMT; excludes unresolved and pre-dispatch cancelled records",
      services,
    },
    kyc,
    wallet,
  };
}

export default { getDashboardSummary };
