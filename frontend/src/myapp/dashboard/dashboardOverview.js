import { mapTransactionRow } from "../transactions/transactionHistory.js";
const moneyPattern = /^\d+\.\d{2}$/;
const dayFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
});
function money(value) {
  if (typeof value !== "string" || !moneyPattern.test(value))
    throw new Error("Invalid dashboard amount");
  return value;
}
function chartAmount(value) {
  const exact = BigInt(money(value).replace(".", ""));
  if (exact > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(exact) / 100;
}
export function mapDashboardBalances(data) {
  return {
    balance: money(data?.balance),
    settlementBalance: money(data?.settlementBalance),
  };
}

export function mapDashboardAnalytics(data, { isolateHistory = true } = {}) {
  if (
    !data ||
    !/^\d+$/.test(String(data.transactionCount)) ||
    !/^\d+(?:\.\d{1,6})?$/.test(String(data.coinsCredited)) ||
    !Array.isArray(data.categories) ||
    ![2, 3].includes(data.categories.length) ||
    !Array.isArray(data.trend) ||
    data.trend.length !== 7 ||
    !Array.isArray(data.transactions)
  )
    throw new Error("Invalid dashboard response");
  // Older backends have only a lifetime count. Never label that as monthly.
  const monthCount = data.monthTransactionCount == null ? null : String(data.monthTransactionCount);
  if (monthCount !== null && !/^\d+$/.test(monthCount))
    throw new Error("Invalid monthly transaction count");
  const monthly = monthCount === null ? null : BigInt(monthCount);
  const count = BigInt(data.transactionCount);
  if (count > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Unsupported transaction count");
  if (monthly !== null && (monthly > count || monthly > BigInt(Number.MAX_SAFE_INTEGER)))
    throw new Error("Unsupported monthly transaction count");
  const categories = data.categories.map(chartAmount);
  // Temporary backward compatibility with the existing production dashboard.
  if (categories.length === 2) categories.push(0);
  const trend = data.trend.map((row) => ({
    label: dayFormat.format(new Date(row.day + "T00:00:00Z")),
    amount: chartAmount(row.amount),
  }));
  let transactions;
  try {
    transactions = data.transactions.map(mapTransactionRow);
  } catch (error) {
    if (!isolateHistory) throw error;
    transactions = null;
  }
  return {
    ...(transactions === null ? { partial: true } : {}),
    transactionCount: Number(count),
    monthTransactionCount: monthly === null ? null : Number(monthly),
    monthSpent: money(data.monthSpent),
    savings: money(data.savings),
    coinsCredited: String(data.coinsCredited),
    categories: categories.every((v) => v !== null) ? categories : null,
    trend: trend.every((v) => v.amount !== null) ? trend : null,
    transactions,
  };
}

export function mapDashboardOverview(data) {
  const analytics = mapDashboardAnalytics(data, { isolateHistory: false });
  return { ...mapDashboardBalances(data), ...analytics };
}

// These are independent owner-scoped summary reads.
export function overviewKind(pathname) {
  const path = pathname.toLowerCase().replace(/\/+$/, "");
  return path === "/user/dashboard" ? "dashboard" : path === "/user/wallet" ? "wallet" : null;
}

export function isOverviewPage(pathname) {
  return overviewKind(pathname) !== null;
}
