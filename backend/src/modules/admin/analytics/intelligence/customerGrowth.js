import { transactionCohort } from "./cohort.js";
import { DAY, OFFSET, sqlTime } from "./window.js";
import { count } from "./metrics.js";

export function summarizeCustomerGrowth(rows, w) {
  const dayIndex = Math.floor((w.start + OFFSET) / DAY);
  const previousIndex = Math.floor((w.previousStart + OFFSET) / DAY);
  const days = Array.from({ length: Math.ceil((w.cutoff - w.start) / DAY) }, (_, i) => ({
    date: new Date((dayIndex + i) * DAY * 1000).toISOString().slice(0, 10),
    current: 0, previous: 0,
  }));
  const funnel = { registered: 0, submitted: 0, approved: 0, firstPayment: 0 };
  for (const row of rows) {
    const index = Number(row.day_index);
    const current = index >= dayIndex;
    const day = days[index - (current ? dayIndex : previousIndex)];
    if (!day) throw new Error("Unexpected customer registration date");
    const registered = count(row.registered);
    if (current) {
      const submitted = count(row.submitted), approved = count(row.approved), firstPayment = count(row.firstPayment);
      if (firstPayment > approved || approved > submitted || submitted > registered)
        throw new Error("Inconsistent customer onboarding counts");
      day.current += registered;
      funnel.registered += registered;
      funnel.submitted += submitted;
      funnel.approved += approved;
      funnel.firstPayment += firstPayment;
    } else day.previous += registered;
  }
  return { days, funnel, previousRegistrations: days.reduce((n, d) => n + d.previous, 0) };
}

export async function readCustomerGrowth(db, w) {
  // TIMESTAMP registration dates use epoch conversion (independent of the SQL
  // session time zone); payment DATETIME values follow the UTC lifecycle.
  // Cohort is defined by registration, but progress is current recorded status,
  // not a historical reconstruction. No raw customer details leave MySQL.
  const cohort = transactionCohort(column => `${column} >= ? AND ${column} < ?
    AND p.user_id IN (SELECT user_id FROM registered WHERE selected_period=1 AND kyc_status='approved')`);
  const [rows] = await db.execute(`WITH registered AS (
    SELECT u.id AS user_id, UNIX_TIMESTAMP(u.created_at) AS registered_at,
      UNIX_TIMESTAMP(u.created_at) >= ? AS selected_period, k.status AS kyc_status
    FROM users u JOIN roles r ON r.id=u.role_id
    LEFT JOIN kyc_cases k ON k.user_id=u.id
    WHERE r.slug='US' AND ((u.created_at >= FROM_UNIXTIME(?) AND u.created_at < FROM_UNIXTIME(?))
      OR (u.created_at >= FROM_UNIXTIME(?) AND u.created_at < FROM_UNIXTIME(?)))
  ), transactions AS (${cohort}), first_payment AS (
    SELECT DISTINCT t.user_id FROM transactions t JOIN registered r ON r.user_id=t.user_id
    WHERE t.outcome='successful' AND t.initiated >= TIMESTAMPADD(SECOND, r.registered_at, '1970-01-01 00:00:00')
  ) SELECT FLOOR((r.registered_at + 19800)/86400) AS day_index, COUNT(*) AS registered,
    COUNT(CASE WHEN r.kyc_status IN ('submitted','under_review','approved','rejected') THEN 1 END) AS submitted,
    COUNT(CASE WHEN r.kyc_status='approved' THEN 1 END) AS approved,
    COUNT(CASE WHEN r.kyc_status='approved' AND f.user_id IS NOT NULL THEN 1 END) AS firstPayment
  FROM registered r LEFT JOIN first_payment f ON f.user_id=r.user_id GROUP BY day_index`,
  [w.start, w.start, w.cutoff, w.previousStart, w.previousCutoff,
    ...Array.from({ length: 3 }, () => [sqlTime(w.start), sqlTime(w.now)]).flat()]);
  return summarizeCustomerGrowth(rows, w);
}
