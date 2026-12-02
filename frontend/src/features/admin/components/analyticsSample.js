// Presentation-only examples for empty, successfully loaded date ranges.
const examples = [
  [160_000, 310, 15, 5],
  [195_000, 334, 9, 4],
  [173_000, 348, 13, 6],
  [220_000, 380, 16, 8],
  [177_000, 337, 26, 8],
  [242_000, 392, 12, 6],
  [225_000, 378, 16, 4],
];

export function buildAnalyticsSample(buckets) {
  const totals = { topUpRequests: 0, successfulRequests: 0, unresolvedRequests: 0 };
  let paise = 0n;
  const daily = buckets.map(({ date }, index) => {
    const [rupees, successfulCount, failedCount, unresolvedCount] = examples[index % examples.length];
    const requestCount = successfulCount + failedCount + unresolvedCount;
    const volume = BigInt(rupees) * 100n;
    totals.topUpRequests += requestCount;
    totals.successfulRequests += successfulCount;
    totals.unresolvedRequests += unresolvedCount;
    paise += volume;
    return { date, requestCount, successfulCount, failedCount, reversedCount: 0, unresolvedCount, successfulVolumePaise: String(volume) };
  });
  return {
    daily,
    totals: {
      ...totals,
      successfulVolumePaise: String(paise),
      successRate: totals.topUpRequests ? totals.successfulRequests / totals.topUpRequests * 100 : undefined,
    },
  };
}
