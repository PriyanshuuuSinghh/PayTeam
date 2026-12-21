import pool from "../../../config/db.js";
import { getKolkataDayWindow } from "../../../utils/metricRecordWindow.js";

function toCount(value) {
  return Number(value ?? 0);
}

function toRate(successful, failed) {
  const resolved = successful + failed;
  return resolved > 0 ? Number(((successful / resolved) * 100).toFixed(2)) : null;
}

async function getCustomerSummary() {
  const [[row]] = await pool.execute(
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

async function getWalletSummary(start, end) {
  const [[balance]] = await pool.execute(
    `SELECT
       CAST(COALESCE(SUM(
         w.mainbalance + w.pgbalance + w.qrbalance + w.settlementwallet
       ), 0.00) AS CHAR) AS total_balance,
       COUNT(*) - COUNT(w.user_id) AS missing_wallets
     FROM users u
     JOIN roles r ON r.id = u.role_id
     LEFT JOIN user_wallets w ON w.user_id = u.id
     WHERE r.slug = 'US'`,
  );

  const [[movement]] = await pool.execute(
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
     FROM wallet_ledger_entries
     WHERE created_at >= FROM_UNIXTIME(?) AND created_at < FROM_UNIXTIME(?)`,
    [start, end],
  );

  return {
    totalBalance: Number(balance.missing_wallets) === 0
      ? balance.total_balance
      : null,
    currency: "INR",
    missingWalletCount: toCount(balance.missing_wallets),
    today: {
      credits: movement.credits,
      debits: movement.debits,
      adjustments: movement.adjustments,
      currency: "INR",
    },
  };
}

async function getAddMoneySummary(start, end) {
  const [[row]] = await pool.execute(
    `SELECT
       COUNT(*) AS total,
       COUNT(CASE WHEN status = 'SUCCESS' THEN 1 END) AS successful,
       COUNT(CASE WHEN status = 'FAILED' THEN 1 END) AS failed,
       COUNT(CASE WHEN status = 'REVERSED' THEN 1 END) AS reversed,
       COUNT(CASE WHEN status IN ('INITIATED', 'PENDING')
         OR reconciliation_required = 1 THEN 1 END) AS unresolved,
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
    unresolved: toCount(row.unresolved),
    volumePaise: row.volume_paise,
    successRate: toRate(successful, failed + reversed),
    successRateBasis: "successful / (successful + failed + reversed)",
  };
}

async function getBbpsSummary(start, end) {
  const [[row]] = await pool.execute(
    `SELECT
       COUNT(*) AS total,
       COUNT(CASE WHEN status = 'SUCCESS' THEN 1 END) AS successful,
       COUNT(CASE WHEN status = 'PENDING' THEN 1 END) AS unresolved,
       CAST(COALESCE(SUM(payable_paise), 0) AS CHAR) AS volume_paise
     FROM bbps_orders
     WHERE created_at >= FROM_UNIXTIME(?) AND created_at < FROM_UNIXTIME(?)`,
    [start, end],
  );

  return {
    service: "BBPS",
    total: toCount(row.total),
    successful: toCount(row.successful),
    failed: null,
    unresolved: toCount(row.unresolved),
    volumePaise: row.volume_paise,
    successRate: null,
    successRateBasis: "unavailable: BBPS persists PENDING and SUCCESS only",
  };
}

async function getDmtSummary(start, end) {
  const [[row]] = await pool.execute(
    `SELECT
       COUNT(*) AS total,
       COUNT(CASE WHEN status = 'SUCCESS' THEN 1 END) AS successful,
       COUNT(CASE WHEN status = 'FAILED' THEN 1 END) AS failed,
       COUNT(CASE WHEN status IN ('PENDING', 'UNKNOWN')
         OR reconciliation_required = 1 THEN 1 END) AS unresolved,
       CAST(COALESCE(SUM(amount_paise), 0) AS CHAR) AS volume_paise
     FROM payouts
     WHERE created_at >= FROM_UNIXTIME(?) AND created_at < FROM_UNIXTIME(?)`,
    [start, end],
  );

  const successful = toCount(row.successful);
  const failed = toCount(row.failed);

  return {
    service: "DMT Payouts",
    total: toCount(row.total),
    successful,
    failed,
    unresolved: toCount(row.unresolved),
    volumePaise: row.volume_paise,
    successRate: toRate(successful, failed),
    successRateBasis: "successful / (successful + failed)",
  };
}

async function getKycSummary() {
  const [[row]] = await pool.execute(
    `SELECT
       COUNT(CASE WHEN kc.status IN ('pending', 'submitted') THEN 1 END) AS pending,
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
  };
}

export async function getDashboardSummary({ now = Date.now() / 1000 } = {}) {
  const { start, end } = getKolkataDayWindow(now);

  const [
    customers,
    wallet,
    addMoney,
    bbps,
    dmt,
    kyc,
  ] = await Promise.all([
    getCustomerSummary(),
    getWalletSummary(start, end),
    getAddMoneySummary(start, end),
    getBbpsSummary(start, end),
    getDmtSummary(start, end),
    getKycSummary(),
  ]);

  const services = [addMoney, bbps, dmt];
  const totalTransactions = services.reduce((sum, item) => sum + item.total, 0);
  const successfulTransactions = services.reduce(
    (sum, item) => sum + item.successful,
    0,
  );
  const failedPayments = addMoney.failed + dmt.failed;
  const unresolvedTransactions = services.reduce(
    (sum, item) => sum + item.unresolved,
    0,
  );

  // BBPS has no persisted FAILED state, so it is excluded from this rate.
  const resolvedForRate =
    addMoney.successful + addMoney.failed + addMoney.reversed +
    dmt.successful + dmt.failed;
  const successRate = resolvedForRate > 0
    ? Number(((addMoney.successful + dmt.successful) / resolvedForRate * 100).toFixed(2))
    : null;

  return {
    window: {
      start,
      end,
      timezone: "Asia/Kolkata",
      date: new Date(start * 1000).toISOString().slice(0, 10),
    },
    customers,
    transactions: {
      total: totalTransactions,
      successful: successfulTransactions,
      failedPayments,
      unresolved: unresolvedTransactions,
      volumePaise: (
        BigInt(addMoney.volumePaise) +
        BigInt(bbps.volumePaise) +
        BigInt(dmt.volumePaise)
      ).toString(),
      currency: "INR",
      successRate,
      successRateBasis: "resolved Add Money and funded DMT outcomes; BBPS excluded because no FAILED state is persisted",
      services,
    },
    kyc,
    wallet,
  };
}

export default { getDashboardSummary };
