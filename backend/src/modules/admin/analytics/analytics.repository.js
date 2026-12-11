import pool from "../../../config/db.js";

const hour = 3600;
const daySeconds = 24 * hour;
const indiaOffsetSeconds = 5.5 * hour; // Asia/Kolkata is UTC+5:30
const gatewayCode = "SILVER_PG_5";
const initiationEpoch = "UNIX_TIMESTAMP(initiated_at)";
const unresolved = "status IN ('INITIATED', 'PENDING')";
const addMoneyCohort = `gateway_code = '${gatewayCode}'
       AND EXISTS (
         SELECT 1 FROM payment_state_events AS event
         WHERE event.payment_id = payment.id AND event.reason = 'PG5_ORDER_CREATED'
           AND event.previous_state IS NULL AND event.new_state = 'INITIATED'
       )`;
const pageSize = 20;

export async function findAddMoneyBuckets({ start, cutoff, today }) {
  const bucketSeconds = today ? hour : daySeconds;
  const bucketColumn = today ? "hour_index" : "day_index";
  const withinWindow = `${initiationEpoch} >= ? AND ${initiationEpoch} < ?`;

  const [rows] = await pool.execute(
    `SELECT
      FLOOR((${initiationEpoch} + ${indiaOffsetSeconds}) / ${bucketSeconds}) AS ${bucketColumn},
      COUNT(*) AS request_count,
      COUNT(CASE WHEN status = 'SUCCESS' THEN 1 END) AS successful_count,
      COUNT(CASE WHEN status = 'FAILED' THEN 1 END) AS failed_count,
      COUNT(CASE WHEN status = 'REVERSED' THEN 1 END) AS reversed_count,
      COUNT(CASE WHEN ${unresolved} THEN 1 END) AS unresolved_count,
      MIN(CASE WHEN ${unresolved} THEN ${initiationEpoch} END) AS oldest_unresolved,
      CAST(COALESCE(SUM(CASE WHEN status = 'SUCCESS' THEN wallet_credit_paise ELSE 0 END), 0) AS CHAR)
        AS successful_volume_paise
     FROM payment_transactions AS payment
     WHERE ${addMoneyCohort}
       AND (${withinWindow}${today ? ` OR (${withinWindow})` : ""})
     GROUP BY ${bucketColumn}
     ORDER BY ${bucketColumn} ASC`,
    today ? [start, cutoff, start - daySeconds, cutoff - daySeconds] : [start, cutoff],
  );
  return rows;
}

export async function findUnresolvedAddMoney({ start, cutoff, page: currentPage }) {
  const [rows] = await pool.execute(
    `SELECT request_id, status, ${initiationEpoch} AS initiated_epoch
     FROM payment_transactions AS payment
     WHERE ${addMoneyCohort} AND ${unresolved}
       AND ${initiationEpoch} >= ? AND ${initiationEpoch} < ?
     ORDER BY initiated_at ASC, id ASC
     LIMIT ${pageSize + 1} OFFSET ${(currentPage - 1) * pageSize}`,
    [start, cutoff],
  );
  return rows;
}

export { daySeconds, hour, indiaOffsetSeconds, gatewayCode, pageSize };
