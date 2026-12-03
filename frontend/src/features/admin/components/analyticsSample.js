// Presentation-only figures from the Analytics mockup, in calendar order.
const examples = [
  ["2026-11-25", 160_000, 310, 15, 5],
  ["2026-11-26", 195_000, 334, 9, 4],
  ["2026-11-27", 173_000, 348, 13, 6],
  ["2026-11-28", 220_000, 380, 16, 8],
  ["2026-11-29", 177_000, 337, 26, 8],
  ["2026-11-30", 242_000, 392, 12, 6],
  ["2026-12-01", 225_000, 378, 16, 4],
];

export function buildAnalyticsSample() {
  const totals = { topUpRequests: 0, successfulRequests: 0, failedRequests: 0, reversedRequests: 0, unresolvedRequests: 0 };
  let paise = 0n;
  const daily = examples.map(([date, rupees, successfulCount, failedCount, unresolvedCount]) => {
    const requestCount = successfulCount + failedCount + unresolvedCount;
    const volume = BigInt(rupees) * 100n;
    totals.topUpRequests += requestCount;
    totals.successfulRequests += successfulCount;
    totals.failedRequests += failedCount;
    totals.unresolvedRequests += unresolvedCount;
    paise += volume;
    return { date, requestCount, successfulCount, failedCount, reversedCount: 0, unresolvedCount, successfulVolumePaise: String(volume) };
  });
  const summary = {
    ...totals,
    successfulVolumePaise: String(paise),
    successRate: totals.topUpRequests ? totals.successfulRequests / totals.topUpRequests * 100 : undefined,
  };
  return {
    window: { startDate: daily[0].date, endDate: daily.at(-1).date, timezone: "Asia/Kolkata" },
    daily,
    totals: summary,
    gatewayPerformance: [{ code: "SILVER_PG_5", name: "Silver PG 5", totals: summary }],
  };
}
