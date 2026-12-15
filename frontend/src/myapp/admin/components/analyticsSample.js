import { analyticsToday } from "./analyticsDateRange.js";

const gateway = { code: "SILVER_PG_5", name: "Silver PG 5" };
const examples = [
  [4200, 5, 1, 0, 0],
  [6500, 8, 1, 0, 0],
  [10300, 12, 2, 1, 0],
  [13250, 15, 2, 0, 0],
  [20000, 23, 3, 1, 0],
  [18400, 20, 2, 1, 6],
  [11600, 13, 1, 0, 3],
];

function bucket([
  rupees,
  successfulCount,
  failedCount,
  reversedCount,
  unresolvedCount,
]) {
  return {
    requestCount:
      successfulCount + failedCount + reversedCount + unresolvedCount,
    successfulCount,
    failedCount,
    reversedCount,
    unresolvedCount,
    successfulVolumePaise: String(rupees * 100),
  };
}

const referenceDay = bucket([84250, 96, 12, 3, 9]);

export function buildAnalyticsSample(range, today = analyticsToday()) {
  const { startDate, endDate } = range ?? { startDate: today, endDate: today };
  const asOf = new Date(`${today}T08:45:00Z`).toISOString();
  const daily = [];
  const sampleRequests = [];
  for (
    let day = new Date(`${startDate}T00:00:00Z`);
    day.toISOString().slice(0, 10) <= endDate;
    day.setUTCDate(day.getUTCDate() + 1)
  ) {
    const date = day.toISOString().slice(0, 10);
    const values =
      date === today
        ? referenceDay
        : bucket(examples[(daily.length + 5) % examples.length]);
    daily.push({ date, ...values });
    const sampleTime = Date.parse(`${date}T08:45:00Z`);
    for (let index = 0; index < values.unresolvedCount; index += 1) {
      sampleRequests.push({
        requestId: `sample-${date}-${index + 1}`,
        status: index % 2 ? "INITIATED" : "PENDING",
        initiatedAt: new Date(
          sampleTime - Math.max(1, 47 - index * 6) * 60_000,
        ).toISOString(),
      });
    }
  }
  const sum = (key) => daily.reduce((total, day) => total + day[key], 0);
  const topUpRequests = sum("requestCount");
  const successfulRequests = sum("successfulCount");
  const totals = {
    topUpRequests,
    successfulRequests,
    failedRequests: sum("failedCount"),
    reversedRequests: sum("reversedCount"),
    unresolvedRequests: sum("unresolvedCount"),
    successRate: topUpRequests
      ? (successfulRequests / topUpRequests) * 100
      : undefined,
    successfulVolumePaise: String(
      daily.reduce(
        (total, day) => total + BigInt(day.successfulVolumePaise),
        0n,
      ),
    ),
  };
  return {
    window: { startDate, endDate, timezone: "Asia/Kolkata" },
    daily,
    totals,
    asOf,
    sampleRequests,
    oldestUnresolvedAt: sampleRequests[0]?.initiatedAt,
    gatewayPerformance: [{ ...gateway, totals }],
    ...(!range && {
      hourly: Array.from({ length: 15 }, (_, hour) => ({
        hour,
        ...bucket(examples[hour - 8] ?? [0, 0, 0, 0, 0]),
      })),
      comparison: {
        basis: "latest-status-matched-request-cohorts",
        yesterdaySuccessfulVolumePaise: "7502226",
        yesterdayCutoff: new Date(Date.parse(asOf) - 86_400_000).toISOString(),
      },
    }),
  };
}
