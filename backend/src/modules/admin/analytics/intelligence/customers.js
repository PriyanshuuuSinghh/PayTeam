import { transactionCohort } from "./cohort.js";
import { DAY, OFFSET, sqlTime } from "./window.js";
import { count, ratio } from "./metrics.js";

const WEEK = 7 * DAY;
const weekIndex = epoch => Math.floor((epoch + OFFSET + 3 * DAY) / WEEK);
const weekStart = index => index * WEEK - OFFSET - 3 * DAY;
const weekDate = index => new Date((weekStart(index) + OFFSET) * 1000).toISOString().slice(0,10);
const sqlWeek = column => `FLOOR((TIMESTAMPDIFF(SECOND,'1970-01-01 00:00:00',${column}) + 19800 + 259200) / 604800)`;

export function summarizeCustomers(rows, lastWeek, partialLastWeek = true) {
  const totals = { transacting: 0, firstTime: 0, returning: 0, multiService: 0 };
  const groups = new Map();
  for (const row of rows) {
    const firstWeek = Number(row.first_week);
    const active = count(row.active_count), first = count(row.first_count), multi = count(row.multi_count);
    if (first > active || multi > active) throw new Error("Invalid customer counts");
    totals.transacting += active; totals.firstTime += first; totals.returning += active - first; totals.multiService += multi;
    if (firstWeek < lastWeek - 4 || firstWeek > lastWeek) continue;
    const customers = count(row.customers);
    const weeks = Array.from({ length: 5 }, (_, i) => {
      // The current partial calendar week is displayed with explicit partial metadata.
      if (firstWeek + i > lastWeek) return null;
      const n = count(row["w" + i]);
      if (n > customers) throw new Error("Invalid retention count");
      return { count: n, rate: ratio(n, customers), partial: partialLastWeek && firstWeek + i === lastWeek };
    });
    groups.set(firstWeek, { date: weekDate(firstWeek), customers, weeks });
  }
  const cohorts = Array.from({ length: 5 }, (_, i) => {
    const index = lastWeek - 4 + i;
    return groups.get(index) ?? { date: weekDate(index), customers: 0, weeks: Array(5).fill(null) };
  });
  return { ...totals, returningShare: ratio(totals.returning, totals.transacting), cohorts };
}

export async function readCustomers(db, w) {
  // Scope historical lookup to customers with a successful attempt in the recent
  // five-week or selected range. Historical initiation cohorts use latest outcomes,
  // not an immutable point-in-time reconstruction.
  const lastWeek = weekIndex(w.cutoff - 0.001);
  const recentStart = Math.min(w.start, weekStart(lastWeek - 4));
  const recent = transactionCohort(column => `${column} >= ? AND ${column} < ?`);
  const history = transactionCohort(column => `${column} < ? AND p.user_id IN (SELECT user_id FROM candidates)`);
  const [rows] = await db.execute(`WITH recent AS (${recent}),
    candidates AS (SELECT DISTINCT user_id FROM recent WHERE outcome='successful'),
    history AS (${history}),
    successful AS (SELECT * FROM history WHERE outcome='successful'),
    firsts AS (SELECT user_id, MIN(initiated) AS first_at FROM successful GROUP BY user_id),
    per_user AS (
      SELECT f.user_id, ${sqlWeek("f.first_at")} AS first_week,
        MAX(s.initiated >= b.start_at) AS active,
        MAX(f.first_at >= b.start_at) AS first_time,
        COUNT(DISTINCT CASE WHEN s.initiated >= b.start_at THEN s.service END) AS service_count,
        ${Array.from({ length: 5 }, (_, i) => `MAX(${sqlWeek("s.initiated")} = ${sqlWeek("f.first_at")} + ${i}) AS w${i}`).join(", ")}
      FROM firsts f JOIN successful s ON s.user_id=f.user_id
      CROSS JOIN (SELECT CAST(? AS DATETIME(3)) AS start_at) b
      GROUP BY f.user_id, f.first_at
    )
    SELECT first_week, COUNT(*) AS customers, SUM(active) AS active_count,
      SUM(active AND first_time) AS first_count, SUM(service_count > 1) AS multi_count,
      SUM(w0) AS w0, SUM(w1) AS w1, SUM(w2) AS w2, SUM(w3) AS w3, SUM(w4) AS w4
    FROM per_user GROUP BY first_week`,
    [...Array.from({ length: 3 }, () => [sqlTime(recentStart), sqlTime(w.cutoff)]).flat(),
      ...Array(3).fill(sqlTime(w.cutoff)), sqlTime(w.start)]);
  return summarizeCustomers(rows, lastWeek, w.cutoff < weekStart(lastWeek + 1));
}
