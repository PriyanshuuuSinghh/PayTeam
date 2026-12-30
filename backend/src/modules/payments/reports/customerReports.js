import ApiError from "../../../utils/ApiError.js";
import { paymentProjectionFields } from "../payin/payin.repository.js";
import { projectPayment } from "../payin/payinLifecycle.service.js";

const DAY = 86_400_000;
const IST = 330 * 60_000;
export const REPORT_EXPORT_LIMIT = 5000;
const REPORTS = new Set(["all", "pg", "payout", "bbps", "offline"]);
const STATUSES = new Set(["all", "SUCCESS", "PENDING", "FAILED"]);
const bad = message => new ApiError(400, message);
const sqlDate = ms => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

function day(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw bad("Select valid report dates");
  const ms = Date.parse(value + "T00:00:00Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value || value < "2000-01-01" || value > "2099-12-31") throw bad("Select valid report dates");
  return ms;
}
function integer(value, fallback, allowed) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^\d{1,7}$/.test(value) || !allowed(Number(value))) throw bad("Invalid pagination");
  return Number(value);
}
export function parseReportQuery(report, query = {}, { admin = false } = {}) {
  const allowed = ["from", "to", "q", "status", "kind", "page", "pageSize", "export"];
  if (admin) allowed.push("method", "trend");
  if (!REPORTS.has(report) || Object.keys(query).some(key => !allowed.includes(key))) throw bad("Invalid report filters");
  const from = day(query.from), to = day(query.to);
  if (to < from || to - from >= 366 * DAY) throw bad("Select an inclusive date range of at most 366 days");
  const q = query.q ?? "", status = query.status ?? "all", kind = query.kind ?? "all";
  if (typeof q !== "string" || q.length > 120 || !STATUSES.has(status) || !["all", "pg", "payout", "bbps", ...(admin ? ["offline"] : [])].includes(kind) || (report !== "all" && kind !== "all")) throw bad("Invalid report filters");
  if (query.export !== undefined && query.export !== "1") throw bad("Invalid export request");
  const exportAll = query.export === "1";
  const page = integer(query.page, 1, n => n >= 1 && n <= 100000);
  const pageSize = integer(query.pageSize, 10, n => [10,25,50,100].includes(n));
  const method = query.method ?? "all";
  if (!["all", "UPI", "Bank Transfer", "Main Wallet"].includes(method)) throw bad("Invalid payment method");
  if (query.trend !== undefined && (query.trend !== "1" || exportAll)) throw bad("Invalid trend request");
  return { report, from: sqlDate(from - IST), to: sqlDate(to + DAY - IST), q: q.trim(), status, kind, page, pageSize, exportAll, method, trend: query.trend === "1" };
}

// Decimal strings stay exact; wallet movement is derived only from posted ledger entries.
const amount = value => {
  const n = BigInt(value), abs = n < 0n ? -n : n;
  return `${n < 0n ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2,"0")}`;
};
const count = value => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid report count");
  return n;
};

export function createCustomerReportsReader(options) {
  return createReportsReader(options, false);
}

// Scope is fixed by the server factory, never by a request parameter.
export function createAdminReportsReader(options) {
  return createReportsReader(options, true);
}

function createReportsReader({ db, gatewayCodes, canCheck = () => false }, admin) {
  if (!Array.isArray(gatewayCodes) || !gatewayCodes.length) throw new Error("Report gateway catalogue missing");
  const placeholders = gatewayCodes.map(() => "?").join(", ");
  return async function readReports({ userId, report, query }) {
    const f = parseReportQuery(report, query, { admin });
    if (!admin) {
    if (typeof userId !== "string" || !/^[1-9]\d{0,19}$/.test(userId)) throw new ApiError(403, "Customer access required");
    // Same active US role / approved KYC / scheme / wallet prerequisites as the
    // existing customer payment repository. No userId is accepted from the URL.
    const [access] = await db.execute(`SELECT u.id FROM users u
      JOIN roles r ON r.id=u.role_id AND r.slug='US'
      JOIN user_wallets w ON w.user_id=u.id
      WHERE u.id=CAST(? AS UNSIGNED) AND u.status='active' AND u.scheme_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM kyc_cases k WHERE k.user_id=u.id AND k.status='approved') LIMIT 1`, [userId]);
    if (!access.length) throw new ApiError(403, "An active customer with approved KYC, an assigned scheme and a wallet is required");
    }
    // Offline credit-card reporting is not connected.
    if (report === "offline" || f.kind === "offline") return { available:false, coverage:[], stats:null, rows:[], page:f.page, pageSize:f.pageSize };

    const sources = [], args = [];
    const ownerScope = admin ? "" : "p.user_id=CAST(? AS UNSIGNED) AND ";
    const customerJoin = admin ? " JOIN users u ON u.id=p.user_id JOIN roles cr ON cr.id=u.role_id AND cr.slug='US'" : "";
    const customerColumns = admin ? ", CAST(u.id AS CHAR) AS customerId, u.name AS customerName" : "";
    const pg = report === "pg" || (report === "all" && ["all", "pg"].includes(f.kind));
    const payout = report === "payout" || (report === "all" && ["all", "payout"].includes(f.kind));
    const bbps = report === "bbps" || (report === "all" && ["all", "bbps"].includes(f.kind));
    if (pg) {
      sources.push(`SELECT 'pg' AS kind, p.id, p.user_id, p.request_id AS requestId,
        p.gateway_code AS gateway, p.provider_order_id AS providerReference, p.utr AS bankReference,
        p.payment_method AS paymentMethod, p.payable_amount_paise AS amountPaise, NULL AS bbpsPayablePaise, p.created_at AS createdAt,
        CAST(p.status AS CHAR) AS rawStatus, p.reconciliation_required AS needsReconciliation,
        CASE WHEN p.status IN ('FAILED','REVERSED') THEN 'FAILED'
             WHEN p.status='SUCCESS' AND p.reconciliation_required=0 THEN 'SUCCESS' ELSE 'PENDING' END AS status,
        'Add Money' AS service${customerColumns}
        FROM payment_transactions p${customerJoin} WHERE ${ownerScope}p.gateway_code IN (${placeholders}) AND p.created_at>=? AND p.created_at<?`);
      args.push(...(admin ? [] : [userId]),...gatewayCodes,f.from,f.to);
    }
    if (payout) {
      sources.push(`SELECT 'payout' AS kind, p.id, p.user_id, p.request_id AS requestId,
        p.beneficiary_gateway AS gateway, p.provider_reference AS providerReference, NULL AS bankReference,
        NULL AS paymentMethod, p.amount_paise AS amountPaise, NULL AS bbpsPayablePaise, p.created_at AS createdAt,
        CAST(p.status AS CHAR) AS rawStatus, p.reconciliation_required AS needsReconciliation,
        CASE WHEN p.status IN ('FAILED','CANCELLED') THEN 'FAILED'
             WHEN p.status='SUCCESS' AND p.reconciliation_required=0 THEN 'SUCCESS' ELSE 'PENDING' END AS status,
        'Payout' AS service${customerColumns}
        FROM payouts p${customerJoin} WHERE ${ownerScope}p.created_at>=? AND p.created_at<?`);
      args.push(...(admin ? [] : [userId]),f.from,f.to);
    }
    if (bbps) {
      sources.push(`SELECT 'bbps' AS kind, p.id, p.user_id, p.request_id AS requestId,
        'Inspay' AS gateway, p.provider_reference AS providerReference, p.provider_operator_reference AS bankReference,
        'Main Wallet' AS paymentMethod, p.bill_paise AS amountPaise, p.payable_paise AS bbpsPayablePaise, p.created_at AS createdAt,
        CAST(p.status AS CHAR) AS rawStatus, (p.status IN ('PENDING','FAILED')) AS needsReconciliation,
        CASE WHEN p.status='REFUNDED' THEN 'FAILED' ELSE CAST(p.status AS CHAR) END AS status, 'Credit Card Bill Payment' AS service${customerColumns}
        FROM bbps_orders p${customerJoin} WHERE ${ownerScope}p.created_at>=? AND p.created_at<?`);
      args.push(...(admin ? [] : [userId]),f.from,f.to);
    }
    const filters = [];
    if (f.status !== "all") { filters.push("status=?"); args.push(f.status); }
    if (f.method === "UPI") filters.push("kind='pg' AND UPPER(paymentMethod)='UPI'");
    if (f.method === "Bank Transfer") filters.push("kind='payout'");
    if (f.method === "Main Wallet") filters.push("kind='bbps'");
    if (f.q) {
      const customerSearch = admin ? ",customerId,customerName" : "";
      filters.push(`INSTR(LOWER(CONCAT_WS(' ',requestId,providerReference,bankReference,gateway,paymentMethod,service,CAST(amountPaise/100 AS DECIMAL(24,2))${customerSearch})),LOWER(?))>0`);
      args.push(f.q);
    }
    const filteredRows = `WITH report_rows AS (${sources.join(" UNION ALL ")}),
      filtered AS (SELECT * FROM report_rows ${filters.length ? "WHERE "+filters.join(" AND ") : ""})`;
    const coverage = [...(pg ? ["pg"] : []), ...(payout ? ["payout"] : []), ...(bbps ? ["bbps"] : [])];

    if (f.trend) {
      const [daily] = await db.execute(`${filteredRows}
        SELECT DATE_FORMAT(DATE_ADD(createdAt, INTERVAL 330 MINUTE), '%Y-%m-%d') AS date,
          COUNT(*) AS total,
          COALESCE(SUM(status='SUCCESS'),0) AS successful,
          COALESCE(SUM(status='PENDING'),0) AS pending,
          COALESCE(SUM(status='FAILED'),0) AS failed
        FROM filtered
        GROUP BY date ORDER BY date`, args);
      const counts = new Map(daily.map(row => [row.date, {
        total: count(row.total), successful: count(row.successful),
        pending: count(row.pending), failed: count(row.failed),
      }]));
      const points = [];
      const end = day(query.to);
      for (let time = day(query.from); time <= end; time += DAY) {
        const date = new Date(time).toISOString().slice(0, 10);
        points.push({ date, ...(counts.get(date) ?? {
          total: 0, successful: 0, pending: 0, failed: 0,
        }) });
      }
      return { available: true, coverage, daily: points };
    }

    // Read counts and page rows from one statement / snapshot. Apply wallet
    // lookup only to returned rows, and only for the All Reports projection.
    const linkedMainLedger = `FROM wallet_ledger_entries l
      WHERE l.user_id=r.user_id AND l.wallet_balance_type='MAIN'
        AND ((r.kind='pg' AND l.payment_id=r.id) OR (r.kind='payout' AND l.payout_id=r.id) OR (r.kind='bbps' AND l.bbps_order_id=r.id))`;
    const walletDelta = report === "all"
      ? `CAST((SELECT SUM(l.balance_after-l.balance_before) ${linkedMainLedger}) AS CHAR)`
      : "NULL";
    // Admin All Reports shows the historical balance after the latest linked
    // ledger posting, not the customer's current balance or net wallet delta.
    // An absent ledger posting remains NULL. The append-only ID is the posting
    // sequence, including subsequent cashback, reversals or releases.
    const includeWalletBalance = admin && report === "all";
    const walletBalance = includeWalletBalance
      ? `, CAST((SELECT l.balance_after ${linkedMainLedger} ORDER BY l.id DESC LIMIT 1) AS CHAR) AS mainWalletBalance`
      : "";
    const limit = f.exportAll ? REPORT_EXPORT_LIMIT : f.pageSize;
    const offset = f.exportAll ? 0 : (f.page-1)*f.pageSize;
    const [records] = await db.execute(`${filteredRows},
      stats AS (SELECT COUNT(*) AS total, COALESCE(SUM(status='SUCCESS'),0) AS successful,
        COALESCE(SUM(status='PENDING'),0) AS pending, COALESCE(SUM(status='FAILED'),0) AS failed,
        CAST(COALESCE(SUM(amountPaise),0) AS CHAR) AS totalPaise FROM filtered),
      page_rows AS (SELECT * FROM filtered ORDER BY createdAt DESC,kind,id DESC LIMIT ? OFFSET ?)
      SELECT s.*, r.kind, CAST(r.id AS CHAR) AS id, r.requestId, r.gateway, r.providerReference,
        r.bankReference, r.paymentMethod, r.service, CAST(r.amountPaise AS CHAR) AS amountPaise, CAST(r.bbpsPayablePaise AS CHAR) AS bbpsPayablePaise,
        r.rawStatus, r.status, r.needsReconciliation, DATE_FORMAT(r.createdAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt,
        ${walletDelta} AS walletDelta${walletBalance}${admin ? ", r.customerId, r.customerName" : ""} FROM stats s LEFT JOIN page_rows r ON TRUE
        ORDER BY r.createdAt DESC,r.kind,r.id DESC`, [...args,limit,offset]);
    const first = records[0];
    if (!first) throw new Error("Report summary unavailable");
    const stats = { total:count(first.total), successful:count(first.successful), pending:count(first.pending), failed:count(first.failed), value:amount(first.totalPaise) };
    if (f.exportAll && stats.total > REPORT_EXPORT_LIMIT) throw bad(`Export is limited to ${REPORT_EXPORT_LIMIT} records. Narrow the date range or filters.`);
    const rows = records.filter(row => row.id != null).map(row => ({
      id:row.id, kind:row.kind, requestId:row.requestId, gateway:row.gateway,
      providerReference:row.providerReference, bankReference:row.bankReference,
      paymentMethod:row.paymentMethod, service:row.service, amount:amount(row.amountPaise),
      rawStatus:row.rawStatus, status:row.status, needsReconciliation:Boolean(row.needsReconciliation), createdAt:row.createdAt,
      ...(row.kind === "bbps" && row.bbpsPayablePaise != null ? { customerPayable: amount(row.bbpsPayablePaise) } : {}),
      ...(report === "all" ? { walletDelta:row.walletDelta } : {}),
      ...(includeWalletBalance ? { mainWalletBalance: row.mainWalletBalance } : {}),
      ...(admin ? { customerId: row.customerId, customerName: row.customerName } : {}),
      ...(admin && row.kind === "pg" && !f.exportAll ? {
        statusCheckAvailable: canCheck({ service: "PG", gateway: row.gateway, status: row.rawStatus }),
      } : {}),
    }));
    return { available:true, coverage, stats, rows, page:f.page, pageSize:f.pageSize };
  };
}

// Admin invoice lookup is exact, read-only and independent of report date filters.
// Never accept a table name, customer identifier or SQL fragment from the caller.
export function createAdminInvoiceReader({ db }) {
  const sources = {
    pg: { table: "payment_transactions", ledger: "payment_id" },
    payout: {
      table: "payouts", ledger: "payout_id",
      columns: "p.beneficiary_gateway AS gateway, p.provider_reference AS providerReference, p.provider_utr AS bankReference, 'Bank Transfer' AS paymentMethod, CAST(p.amount_paise AS CHAR) AS principalPaise, CAST(p.total_debit_paise AS CHAR) AS totalPaise, p.reconciliation_required AS needsReconciliation",
    },
    bbps: {
      table: "bbps_orders", ledger: "bbps_order_id",
      columns: "'Inspay' AS gateway, p.provider_reference AS providerReference, p.provider_operator_reference AS bankReference, 'Main Wallet' AS paymentMethod, CAST(p.bill_paise AS CHAR) AS principalPaise, CAST(p.payable_paise AS CHAR) AS totalPaise, (p.status IN ('PENDING','FAILED')) AS needsReconciliation, CAST(CASE WHEN p.status='SUCCESS' THEN p.coins_earned ELSE 0 END AS CHAR) AS coinsCredited, p.refunded_at AS refundedAt, p.completed_at AS completedAt",
    },
  };
  return async function readInvoice({ kind, id }) {
    if (!Object.hasOwn(sources, kind) || typeof id !== "string" || !/^[1-9]\d{0,19}$/.test(id) || BigInt(id) > 18446744073709551615n)
      throw bad("Invalid invoice reference");
    if (kind === "pg") {
      // Reuse the exact checkout invoice projection; settlement and pricing
      // come from the persisted evidence, not nonexistent settlement columns.
      const [rows] = await db.execute(`SELECT p.*,
        CAST(u.id AS CHAR) AS customerId, u.name AS customerName, u.mobile AS customerMobile,
        DATE_FORMAT(p.created_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS invoiceCreatedAt,
        CAST((SELECT SUM(l.balance_after-l.balance_before) FROM wallet_ledger_entries l
          WHERE l.user_id=u.id AND l.wallet_balance_type='MAIN' AND l.payment_id=CAST(p.id AS UNSIGNED)) AS CHAR) AS walletDelta
        FROM (SELECT ${paymentProjectionFields} FROM payment_transactions
          WHERE id=CAST(? AS UNSIGNED)) p
        JOIN users u ON u.id=CAST(p.user_id AS UNSIGNED) JOIN roles r ON r.id=u.role_id AND r.slug='US'`, [id]);
      const row = rows[0];
      if (!row) throw new ApiError(404, "Invoice not found");
      const projected = projectPayment({ ...row, created_at: row.invoiceCreatedAt });
      // Never return raw provider evidence, checkout links, or pricing snapshots.
      const fields = ["transactionId", "providerOrderId", "bankReference", "request_id", "gateway",
        "status", "providerStatus", "settlementStatus", "settlementType", "amount", "requestedAmount",
        "walletCredit", "coinsEarned", "totalDeductions", "serviceCharge", "instantCharge",
        "paymentMethod", "cashback", "rewardPoints", "walletCredited", "createdAt",
        "reconciliation_required", "verificationPending"];
      const payment = Object.fromEntries(fields.filter(key => Object.hasOwn(projected, key))
        .map(key => [key, projected[key]]));
      return { kind, id: row.id, customerId: row.customerId, customerName: row.customerName,
        customerMobile: row.customerMobile, walletDelta: row.walletDelta, payment,
        requestId: payment.request_id, gateway: payment.gateway, rawStatus: row.status,
        status: ["FAILED", "REVERSED"].includes(row.status) ? "FAILED" :
          payment.status === "SUCCESS" && !payment.reconciliation_required ? "SUCCESS" : "PENDING",
        needsReconciliation: payment.reconciliation_required, createdAt: payment.createdAt,
        principal: payment.requestedAmount, total: payment.amount,
        providerReference: payment.providerOrderId, bankReference: payment.bankReference,
        paymentMethod: payment.paymentMethod, settlementMode: payment.settlementType,
        settlementStatus: payment.settlementStatus };
    }
    const source = sources[kind];
    const [rows] = await db.execute(`SELECT CAST(p.id AS CHAR) AS id, p.request_id AS requestId,
      CAST(u.id AS CHAR) AS customerId, u.name AS customerName, u.mobile AS customerMobile, CAST(p.status AS CHAR) AS rawStatus,
      DATE_FORMAT(p.created_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt, ${source.columns},
      CAST((SELECT SUM(l.balance_after-l.balance_before) FROM wallet_ledger_entries l
        WHERE l.user_id=p.user_id AND l.wallet_balance_type='MAIN' AND l.${source.ledger}=p.id) AS CHAR) AS walletDelta
      FROM ${source.table} p JOIN users u ON u.id=p.user_id JOIN roles r ON r.id=u.role_id AND r.slug='US'
      WHERE p.id=CAST(? AS UNSIGNED) LIMIT 1`, [id]);
    const row = rows[0];
    if (!row) throw new ApiError(404, "Invoice not found");
    const status = ["FAILED","REFUNDED","REVERSED","CANCELLED"].includes(row.rawStatus) ? "FAILED" :
      row.rawStatus === "SUCCESS" && !Number(row.needsReconciliation) ? "SUCCESS" : "PENDING";
    const { principalPaise, totalPaise, ...details } = row;
    return {
      ...details, kind, status, needsReconciliation: Boolean(Number(row.needsReconciliation)),
      principal: amount(principalPaise), total: totalPaise == null ? null : amount(totalPaise),
      ...(kind === "bbps" ? { serviceCharge: amount(BigInt(totalPaise) - BigInt(principalPaise)) } : {}),
    };
  };
}
