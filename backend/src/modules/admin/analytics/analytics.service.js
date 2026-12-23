import { unresolvedPayin } from "./intelligence/cohort.js";
import pool from "../../../config/db.js";
import ApiError from "../../../utils/ApiError.js";
import { getKolkataDayWindow } from "../../../utils/metricRecordWindow.js";

const hour = 3600;
const daySeconds = 24 * hour;
const dayMs = 24 * 60 * 60 * 1000;
const indiaOffsetSeconds = 5.5 * hour; // Asia/Kolkata is UTC+5:30
const MAX_RANGE_DAYS = 31;
const gatewayCode = "SILVER_PG_5";
const initiationEpoch = "UNIX_TIMESTAMP(initiated_at)";
const unresolved = unresolvedPayin("status", "reconciliation_required");
const addMoneyCohort = `gateway_code = '${gatewayCode}'
       AND EXISTS (
         SELECT 1 FROM payment_state_events AS event
         WHERE event.payment_id = payment.id AND event.reason = 'PG5_ORDER_CREATED'
           AND event.previous_state IS NULL AND event.new_state = 'INITIATED'
       )`;
const isoTime = (seconds) => new Date(Math.round(seconds * 1000)).toISOString();
const pageSize = 20;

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
  return new ApiError(
    400,
    "Use a valid IST date range of up to 31 days ending no later than today",
    [],
    "VALIDATION_ERROR",
  );
}

function validatedDayIndex(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date))
    throw invalidRange();
  const index = dayIndexForDate(date);
  if (!Number.isInteger(index) || dateFromDayIndex(index) !== date)
    throw invalidRange();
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
  const grouped = new Map(
    (rows ?? []).map((row) => [Number(row.day_index), row]),
  );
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
    successRate:
      topUpRequests > 0
        ? (successfulRequests / topUpRequests) * 100
        : undefined,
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
 *   INITIATED, PENDING or reconciliation flag -> unresolved (flag takes precedence)
 *
 * Every persisted state maps to exactly one bucket, so no state is dropped.
 * Requests are bucketed by initiation date: a request initiated Monday that
 * succeeds Tuesday contributes to Monday.
 */
export async function getAddMoneySummary(
  { startDate: from, endDate: to, operator, period } = {},
  { now = Date.now() / 1000 } = {},
) {
  if (operator !== undefined) {
    throw new ApiError(
      400,
      "Operator filtering is unavailable for Add Money",
      [],
      "VALIDATION_ERROR",
    );
  }
  if (
    (period !== undefined && period !== "today" && period !== "custom") ||
    (period === "today" && (from !== undefined || to !== undefined)) ||
    (period === "custom" && (from === undefined || to === undefined))
  )
    throw invalidRange();
  const today = period === "today";
  const todayDate = dateFromDayIndex(istDayIndex(now));
  const { start, end, startDate, endDate } = getAnalyticsWindow({
    startDate: today ? todayDate : from,
    endDate: today ? todayDate : to,
    now,
  });
  const cutoff = period ? Math.min(end, now) : end;
  const bucketSeconds = today ? hour : daySeconds;
  const bucketColumn = today ? "hour_index" : "day_index";
  const withinWindow = `${initiationEpoch} >= ? AND ${initiationEpoch} < ?`;

  const [rows] = await pool.execute(
    `SELECT
      FLOOR((${initiationEpoch} + ${indiaOffsetSeconds}) / ${bucketSeconds}) AS ${bucketColumn},
      COUNT(*) AS request_count,
      COUNT(CASE WHEN status = 'SUCCESS' AND reconciliation_required = 0 THEN 1 END) AS successful_count,
      COUNT(CASE WHEN status = 'FAILED' AND reconciliation_required = 0 THEN 1 END) AS failed_count,
      COUNT(CASE WHEN status = 'REVERSED' AND reconciliation_required = 0 THEN 1 END) AS reversed_count,
      COUNT(CASE WHEN ${unresolved} THEN 1 END) AS unresolved_count,
      MIN(CASE WHEN ${unresolved} THEN ${initiationEpoch} END) AS oldest_unresolved,
      CAST(COALESCE(SUM(CASE WHEN status = 'SUCCESS' AND reconciliation_required = 0 THEN wallet_credit_paise ELSE 0 END), 0) AS CHAR)
        AS successful_volume_paise
     FROM payment_transactions AS payment
     WHERE ${addMoneyCohort}
       AND (${withinWindow}${today ? ` OR (${withinWindow})` : ""})
     GROUP BY ${bucketColumn}
     ORDER BY ${bucketColumn} ASC`,
    today
      ? [start, cutoff, start - daySeconds, cutoff - daySeconds]
      : [start, cutoff],
  );

  const firstHour = istDayIndex(start) * 24;
  const currentRows = today
    ? rows.filter((row) => Number(row.hour_index) >= firstHour)
    : rows;
  const hourly = today
    ? buildHourlySeries(currentRows, firstHour, cutoff - start)
    : undefined;
  const hourlyTotals = today ? summarizeDaily(hourly) : undefined;
  const daily = today
    ? [
        {
          date: startDate,
          requestCount: hourlyTotals.topUpRequests,
          successfulCount: hourlyTotals.successfulRequests,
          failedCount: hourlyTotals.failedRequests,
          reversedCount: hourlyTotals.reversedRequests,
          unresolvedCount: hourlyTotals.unresolvedRequests,
          successfulVolumePaise: hourlyTotals.successfulVolumePaise,
        },
      ]
    : buildDailySeries(rows, { startDate, endDate });
  const totals = hourlyTotals ?? summarizeDaily(daily);
  if (
    totals.topUpRequests !==
    totals.successfulRequests +
      totals.failedRequests +
      totals.reversedRequests +
      totals.unresolvedRequests
  ) {
    throw new Error(
      "Add Money reporting cohort contains an unclassified payment status",
    );
  }

  const unresolvedStarts = currentRows
    .filter((row) => row.oldest_unresolved != null)
    .map((row) => Number(row.oldest_unresolved));
  const oldest = Math.min(...unresolvedStarts);
  // The cutoff selects requests. Status and principal come from the current payment rows.
  const baseline = today
    ? rows
        .filter((row) => Number(row.hour_index) < firstHour)
        .reduce((sum, row) => sum + BigInt(row.successful_volume_paise), 0n)
    : undefined;
  return {
    window: { startDate, endDate, timezone: "Asia/Kolkata", start, end },
    totals,
    daily,
    gatewayPerformance: [{ code: gatewayCode, name: "Silver PG 5", totals }],
    operatorAttribution: "unavailable",
    ...(period && {
      asOf: isoTime(now),
      oldestUnresolvedAt: Number.isFinite(oldest) ? isoTime(oldest) : null,
    }),
    ...(today && {
      hourly,
      comparison: {
        basis: "latest-status-matched-request-cohorts",
        yesterdayCutoff: isoTime(cutoff - daySeconds),
        yesterdaySuccessfulVolumePaise: String(baseline),
      },
    }),
  };
}

function buildHourlySeries(rows, firstHour, elapsed) {
  const byHour = new Map(
    rows.map((row) => [Number(row.hour_index) - firstHour, row]),
  );
  return Array.from(
    { length: Math.min(24, Math.floor(elapsed / hour) + 1) },
    (_, index) => {
      const row = byHour.get(index);
      return {
        hour: index,
        requestCount: toCount(row?.request_count),
        successfulCount: toCount(row?.successful_count),
        failedCount: toCount(row?.failed_count),
        reversedCount: toCount(row?.reversed_count),
        unresolvedCount: toCount(row?.unresolved_count),
        successfulVolumePaise: String(row?.successful_volume_paise ?? "0"),
      };
    },
  );
}

export async function getUnresolvedAddMoneyRequests(
  { startDate, endDate, asOf, page = "1" } = {},
  { now = Date.now() / 1000 } = {},
) {
  if (
    startDate === undefined ||
    endDate === undefined ||
    typeof asOf !== "string" ||
    typeof page !== "string" ||
    !/^[1-9]\d{0,5}$/.test(page)
  )
    throw invalidRange();
  const reportTime = Date.parse(asOf) / 1000;
  const { start, end } = getAnalyticsWindow({ startDate, endDate, now });
  if (
    !Number.isFinite(reportTime) ||
    isoTime(reportTime) !== asOf ||
    reportTime > now ||
    reportTime < start
  )
    throw invalidRange();
  const currentPage = Number(page);
  const [rows] = await pool.execute(
    `SELECT request_id, status, reconciliation_required, ${initiationEpoch} AS initiated_epoch
     FROM payment_transactions AS payment
     WHERE ${addMoneyCohort} AND ${unresolved}
       AND ${initiationEpoch} >= ? AND ${initiationEpoch} < ?
     ORDER BY initiated_at ASC, id ASC
     LIMIT ${pageSize + 1} OFFSET ${(currentPage - 1) * pageSize}`,
    [start, Math.min(end, reportTime)],
  );
  return {
    page: currentPage,
    hasMore: rows.length > pageSize,
    requests: rows.slice(0, pageSize).map((row) => ({
      requestId: row.request_id,
      status: row.status,
      reconciliationRequired: Number(row.reconciliation_required) === 1,
      initiatedAt: isoTime(Number(row.initiated_epoch)),
    })),
  };
}

export default { getAddMoneySummary, getAnalyticsWindow };
