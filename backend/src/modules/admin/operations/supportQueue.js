import { one, rows } from "./repository.js";
import { choice, fields, invalid, listQuery } from "./validation.js";

export const supportCategories = [
  "PAYMENT",
  "PAYOUT",
  "BBPS",
  "REFUND",
  "KYC",
  "WALLET",
  "ACCOUNT",
  "TECHNICAL",
  "OTHER",
];
export const supportStatuses = [
  "OPEN",
  "IN_PROGRESS",
  "WAITING_CUSTOMER",
  "RESOLVED",
];
export const supportPriorities = ["NORMAL", "HIGH", "URGENT"];

// No implicit 30-day limit for the admin queue: older open tickets must
// remain visible. Explicit creation-date ranges retain the shared 90-day cap.
export function parseSupportQueue(query, now = Date.now()) {
  fields(query, [
    "from",
    "to",
    "page",
    "pageSize",
    "status",
    "search",
    "category",
    "priority",
    "resolvedToday",
  ]);
  const {
    category = "all",
    priority = "all",
    resolvedToday = "0",
    ...base
  } = query;
  if (
    [base.from, base.to].some(
      (value) => value !== undefined && typeof value !== "string",
    )
  )
    throw invalid("Invalid date range");
  if (Boolean(base.from) !== Boolean(base.to))
    throw invalid("Choose both dates or clear the date range");
  const hasDates = Boolean(base.from);
  if (!hasDates) {
    delete base.from;
    delete base.to;
  }
  const filter = listQuery(base, supportStatuses, now);
  const today = listQuery(
    {
      from: new Date(now + 19800000).toISOString().slice(0, 10),
      to: new Date(now + 19800000).toISOString().slice(0, 10),
    },
    supportStatuses,
    now,
  );
  const todayOnly = choice(resolvedToday, ["0", "1"], "resolved today") === "1";
  if (todayOnly && (filter.status !== "RESOLVED" || hasDates))
    throw invalid("Resolved today uses the current IST day");
  return {
    ...filter,
    hasDates,
    todayOnly,
    todayStart: today.start,
    todayEnd: today.end,
    category: choice(category, ["all", ...supportCategories], "category"),
    priority: choice(priority, ["all", ...supportPriorities], "priority"),
  };
}

export async function adminSupportQueue(db, filter, columns) {
  const from = "ops_support_tickets t JOIN users u ON u.id=t.customer_id";
  const common = [],
    params = [];
  if (filter.category !== "all") {
    common.push("t.category=?");
    params.push(filter.category);
  }
  if (filter.priority !== "all") {
    common.push("t.priority=?");
    params.push(filter.priority);
  }
  if (filter.search) {
    common.push(
      "(CAST(t.id AS CHAR)=? OR CAST(t.customer_id AS CHAR)=? OR t.transaction_reference=? OR INSTR(LOWER(u.name),LOWER(?))>0)",
    );
    params.push(...Array(4).fill(filter.search));
  }
  const predicate = (items) =>
    items.length ? " WHERE " + items.join(" AND ") : "";
  const dated = [...common],
    datedParams = [...params];
  if (filter.hasDates) {
    dated.push("t.created_at>=?", "t.created_at<?");
    datedParams.push(filter.start, filter.end);
  }
  const today = [
    ...common,
    "t.status='RESOLVED'",
    "t.resolved_at>=?",
    "t.resolved_at<?",
  ];
  const todayParams = [...params, filter.todayStart, filter.todayEnd];
  const counts = await rows(
    db,
    `SELECT t.status,COUNT(*) AS total FROM ${from}${predicate(dated)} GROUP BY t.status`,
    datedParams,
  );
  const summary = Object.fromEntries(
    counts.map((row) => [row.status, Number(row.total)]),
  );
  const resolved = await one(
    db,
    `SELECT COUNT(*) AS total FROM ${from}${predicate(today)}`,
    todayParams,
  );
  const resolvedToday = Number(resolved.total);
  const selected = filter.todayOnly ? today : [...dated];
  const selectedParams = filter.todayOnly ? todayParams : [...datedParams];
  if (!filter.todayOnly && filter.status !== "all") {
    selected.push("t.status=?");
    selectedParams.push(filter.status);
  }
  const total = filter.todayOnly
    ? resolvedToday
    : filter.status === "all"
      ? Object.values(summary).reduce((sum, n) => sum + n, 0)
      : summary[filter.status] || 0;
  const items = await rows(
    db,
    `SELECT ${columns}, u.name AS customerName FROM ${from}${predicate(selected)}
    ORDER BY t.updated_at DESC,t.id DESC LIMIT ? OFFSET ?`,
    [...selectedParams, filter.pageSize, filter.offset],
  );
  return {
    rows: items,
    summary,
    resolvedToday,
    total,
    page: filter.page,
    pageSize: filter.pageSize,
  };
}
