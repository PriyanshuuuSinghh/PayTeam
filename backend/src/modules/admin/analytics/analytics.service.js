import pool from "../../../config/db.js";
import ApiError from "../../../utils/ApiError.js";
import { getKolkataDayWindow } from "../../../utils/metricRecordWindow.js";

const hour = 3600;
const daySeconds = 24 * hour;
const dayMs = 24 * 60 * 60 * 1000;
const indiaOffsetSeconds = 5.5 * hour; // Asia/Kolkata is UTC+5:30
const MAX_RANGE_DAYS = 31;

/**
 * Reporting window: the last seven IST calendar days including today.
 * Inclusive start, exclusive end. Computed on the backend with Asia/Kolkata.
 */
export function getAnalyticsWindow({ startDate, endDate, now } = {}) {
  const today = istDayIndex(getKolkataDayWindow(now).start);
  const hasCustomRange = startDate !== undefined || endDate !== undefined;
  const first = hasCustomRange ? validatedDayIndex(startDate) : today - 6;
  const last = hasCustomRange ? validatedDayIndex(endDate) : today;
  if (first > last || last > today || last - first + 1 > MAX_RANGE_DAYS) {
    throw invalidRange();
  }
  return {
    start: first * daySeconds - indiaOffsetSeconds,
    end: (last + 1) * daySeconds - indiaOffsetSeconds,
    startDate: dateFromDayIndex(first),
    endDate: dateFromDayIndex(last),
  };
}

function invalidRange() {
  return new ApiError(400, "Use a valid IST date range of up to 31 days ending no later than today", [], "VALIDATION_ERROR");
}

function validatedDayIndex(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw invalidRange();
  const index = dayIndexForDate(date);
  if (!Number.isInteger(index) || dateFromDayIndex(index) !== date) throw invalidRange();
  return index;
}

// Convert an absolute epoch timestamp to an IST calendar-day index.
export function istDayIndex(epochSeconds) {
  return Math.floor((Number(epochSeconds) + indiaOffsetSeconds) / daySeconds);
}

export function dayIndexForDate(dateStr) {
  return Date.parse(`${dateStr}T00:00:00Z`) / dayMs;
}

export function dateFromDayIndex(index) {
  return new Date(Number(index) * dayMs).toISOString().slice(0, 10);
}

function toCount(value) {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Expand grouped rows into one bucket per IST calendar date in the applied
 * window, in ascending order, filling dates with no activity with zeros.
 */
export function buildDailySeries(rows, { startDate, endDate }) {
  const grouped = new Map((rows ?? []).map((row) => [Number(row.day_index), row]));
  const first = dayIndexForDate(startDate);
  const last = dayIndexForDate(endDate);
  const daily = [];

  for (let index = first; index <= last; index += 1) {
    const row = grouped.get(index);
    daily.push({
      date: dateFromDayIndex(index),
      requestCount: toCount(row?.request_count),
      successfulCount: toCount(row?.successful_count),
      failedCount: toCount(row?.failed_count),
      reversedCount: toCount(row?.reversed_count),
      unresolvedCount: toCount(row?.unresolved_count),
      successfulVolumePaise: String(row?.successful_volume_paise ?? "0"),
    });
  }

  return daily;
}

// Headline totals are derived from the same daily buckets so the cards and the
// charts cannot disagree.
export function summarizeDaily(daily) {
  let topUpRequests = 0;
  let successfulRequests = 0;
  let failedRequests = 0;
  let reversedRequests = 0;
  let unresolvedRequests = 0;
  let successfulVolume = 0n;

  for (const bucket of daily) {
    topUpRequests += bucket.requestCount;
    successfulRequests += bucket.successfulCount;
    failedRequests += bucket.failedCount;
    reversedRequests += bucket.reversedCount;
    unresolvedRequests += bucket.unresolvedCount;
    successfulVolume += BigInt(bucket.successfulVolumePaise ?? "0");
  }

  return {
    topUpRequests,
    successfulRequests,
    failedRequests,
    reversedRequests,
    unresolvedRequests,
    successfulVolumePaise: successfulVolume.toString(),
    successRate: topUpRequests > 0 ? (successfulRequests / topUpRequests) * 100 : undefined,
  };
}

/**
 * Add Money summary for the reporting period.
 *
 * One cohort: every persisted Add Money request initiated in [start, end).
 * The Silver PG5 Add Money writer records PG5_ORDER_CREATED in the same
 * transaction as the payment row. Require that marker as well as the gateway
 * code. EXISTS cannot multiply requests even when they have multiple events.
 *
 * wallet_credit_paise records the top-up principal, excluding fees and
 * rewards. For T+1, the principal can be recorded before wallet funding.
 *
 * Statuses (payment_transactions.status):
 *   SUCCESS           -> successful
 *   FAILED, REVERSED  -> failed or reversed (terminal, not successful)
 *   INITIATED, PENDING -> unresolved (nonterminal)
 *
 * Every persisted state maps to exactly one bucket, so no state is dropped.
 * Requests are bucketed by initiation date: a request initiated Monday that
 * succeeds Tuesday contributes to Monday.
 */
export async function getAddMoneySummary({ startDate: from, endDate: to, operator } = {}, { now } = {}) {
  if (operator !== undefined) {
    throw new ApiError(400, "Operator filtering is unavailable for Add Money", [], "VALIDATION_ERROR");
  }
  const { start, end, startDate, endDate } = getAnalyticsWindow({ startDate: from, endDate: to, now });

  const [rows] = await pool.execute(
    `SELECT
      FLOOR((UNIX_TIMESTAMP(initiated_at) + ${indiaOffsetSeconds}) / ${daySeconds}) AS day_index,
      COUNT(*) AS request_count,
      COUNT(CASE WHEN status = 'SUCCESS' THEN 1 END) AS successful_count,
      COUNT(CASE WHEN status = 'FAILED' THEN 1 END) AS failed_count,
      COUNT(CASE WHEN status = 'REVERSED' THEN 1 END) AS reversed_count,
      COUNT(CASE WHEN status IN ('INITIATED', 'PENDING') THEN 1 END) AS unresolved_count,
      CAST(COALESCE(SUM(CASE WHEN status = 'SUCCESS' THEN wallet_credit_paise ELSE 0 END), 0) AS CHAR)
        AS successful_volume_paise
     FROM payment_transactions AS payment
     WHERE gateway_code = 'SILVER_PG_5'
       AND UNIX_TIMESTAMP(initiated_at) >= ?
       AND UNIX_TIMESTAMP(initiated_at) < ?
       AND EXISTS (
         SELECT 1 FROM payment_state_events AS event
         WHERE event.payment_id = payment.id AND event.reason = 'PG5_ORDER_CREATED'
           AND event.previous_state IS NULL AND event.new_state = 'INITIATED'
       )
     GROUP BY day_index
     ORDER BY day_index ASC`,
    [start, end],
  );

  const daily = buildDailySeries(rows, { startDate, endDate });
  const totals = summarizeDaily(daily);
  if (totals.topUpRequests !== totals.successfulRequests + totals.failedRequests +
    totals.reversedRequests + totals.unresolvedRequests) {
    throw new Error("Add Money reporting cohort contains an unclassified payment status");
  }

  return {
    window: { startDate, endDate, timezone: "Asia/Kolkata", start, end },
    totals,
    daily,
    gatewayPerformance: [{ code: "SILVER_PG_5", name: "Silver PG 5", totals }],
    operatorAttribution: "unavailable",
  };
}

export default { getAddMoneySummary, getAnalyticsWindow };
