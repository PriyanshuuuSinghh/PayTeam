import assert from "node:assert/strict";
import test from "node:test";
import pool from "../src/config/db.js";
import {
  buildDailySeries,
  dateFromDayIndex,
  dayIndexForDate,
  getAddMoneySummary,
  getAnalyticsWindow,
  getUnresolvedAddMoneyRequests,
  istDayIndex,
  summarizeDaily,
} from "../src/modules/admin/analytics/analytics.service.js";

const now = Date.parse("2026-11-27T08:30:00Z") / 1000; // 27 Nov 2026 14:00 IST

function runWithPool(extract) {
  const original = pool.execute;
  return (async () => {
    try {
      return await extract(pool);
    } finally {
      pool.execute = original;
    }
  })();
}

function groupedRow(
  dayIndex,
  {
    requestCount = 0,
    successfulCount = 0,
    failedCount = 0,
    reversedCount = 0,
    unresolvedCount = 0,
    successfulVolumePaise = "0",
  } = {},
) {
  return {
    day_index: String(dayIndex),
    request_count: String(requestCount),
    successful_count: String(successfulCount),
    failed_count: String(failedCount),
    reversed_count: String(reversedCount),
    unresolved_count: String(unresolvedCount),
    successful_volume_paise: String(successfulVolumePaise),
  };
}

test("analytics window is seven inclusive IST calendar days ending today", () => {
  const { start, end, startDate, endDate } = getAnalyticsWindow({ now });
  assert.equal(startDate, "2026-11-21");
  assert.equal(endDate, "2026-11-27");
  assert.equal(start, Date.parse("2026-11-20T18:30:00Z") / 1000); // 21 Nov 00:00 IST
  assert.equal(end, Date.parse("2026-11-27T18:30:00Z") / 1000); // 28 Nov 00:00 IST
  assert.equal(end - start, 7 * 86400);
});

test("SQL groups the same cohort by IST initiation date with every persisted state", async () => {
  const rows = [groupedRow(dayIndexForDate("2026-11-21"))];
  let capturedSql, capturedParams, result;
  await runWithPool(async () => {
    pool.execute = async (sql, params) => {
      capturedSql = sql;
      capturedParams = params;
      return [rows];
    };
    result = await getAddMoneySummary({}, { now });
    assert.equal(capturedParams[0], Date.parse("2026-11-20T18:30:00Z") / 1000);
    assert.equal(capturedParams[1], Date.parse("2026-11-27T18:30:00Z") / 1000);
  });

  assert.match(capturedSql, /FROM payment_transactions/);
  assert.match(capturedSql, /gateway_code = 'SILVER_PG_5'/);
  assert.match(
    capturedSql,
    /EXISTS\s*\(\s*SELECT 1 FROM payment_state_events AS event/,
  );
  assert.match(
    capturedSql,
    /event\.payment_id = payment.id AND event.reason = 'PG5_ORDER_CREATED'/,
  );
  assert.match(
    capturedSql,
    /UNIX_TIMESTAMP\(initiated_at\)\s*>=\s*\?\s+AND\s+UNIX_TIMESTAMP\(initiated_at\)\s*<\s*\?/,
  );
  assert.match(
    capturedSql,
    /FLOOR\(\(UNIX_TIMESTAMP\(initiated_at\) \+ 19800\) \/ 86400\) AS day_index/,
  );
  assert.match(capturedSql, /GROUP BY day_index\s+ORDER BY day_index ASC/);
  assert.doesNotMatch(capturedSql, /JOIN/);
  // Requests are bucketed by initiation date, never by completion date.
  assert.doesNotMatch(capturedSql, /completed_at/);
  for (const status of [
    "SUCCESS",
    "FAILED",
    "REVERSED",
    "INITIATED",
    "PENDING",
  ]) {
    assert.match(capturedSql, new RegExp(`'${status}'`));
  }
  // Principal is wallet_credit_paise; fees and rewards are never summed.
  assert.match(
    capturedSql,
    /SUM\(CASE WHEN status = 'SUCCESS' AND reconciliation_required = 0 THEN wallet_credit_paise ELSE 0 END\)/,
  );
  assert.doesNotMatch(
    capturedSql,
    /requested_amount_paise|payable_amount_paise|cashback_paise|reward_points/,
  );

  assert.equal(result.daily.length, 7);
  assert.equal(result.daily[0].date, "2026-11-21");
  assert.equal(result.daily[6].date, "2026-11-27");
  assert.deepEqual(result.gatewayPerformance, [
    { code: "SILVER_PG_5", name: "Silver PG 5", totals: result.totals },
  ]);
});

test("unknown persisted outcomes cannot silently leave chart totals unreconciled", async () => {
  await runWithPool(async () => {
    pool.execute = async () => [
      [groupedRow(dayIndexForDate("2026-11-21"), { requestCount: 1 })],
    ];
    await assert.rejects(
      getAddMoneySummary({}, { now }),
      /unclassified payment status/,
    );
  });
});

test("fills missing days with zeros and derives totals from the same buckets", async () => {
  const first = dayIndexForDate("2026-11-21");
  const later = dayIndexForDate("2026-11-24");
  const rows = [
    groupedRow(first, {
      requestCount: 4,
      successfulCount: 2,
      failedCount: 1,
      reversedCount: 0,
      unresolvedCount: 1,
      successfulVolumePaise: "1000000",
    }),
    groupedRow(later, {
      requestCount: 2,
      successfulCount: 1,
      failedCount: 0,
      reversedCount: 1,
      unresolvedCount: 0,
      successfulVolumePaise: "500000",
    }),
  ];

  const result = await runWithPool(async () => {
    pool.execute = async () => [rows];
    return getAddMoneySummary({}, { now });
  });

  assert.equal(result.daily.length, 7);
  assert.deepEqual(result.gatewayPerformance[0].totals, result.totals);
  // 22 and 23 Nov had no activity.
  assert.deepEqual(result.daily[1], {
    date: "2026-11-22",
    requestCount: 0,
    successfulCount: 0,
    failedCount: 0,
    reversedCount: 0,
    unresolvedCount: 0,
    successfulVolumePaise: "0",
  });
  assert.equal(result.daily[2].date, "2026-11-23");
  assert.equal(result.daily[2].requestCount, 0);

  assert.deepEqual(result.totals, {
    topUpRequests: 6,
    successfulRequests: 3,
    failedRequests: 1,
    reversedRequests: 1,
    unresolvedRequests: 1,
    successfulVolumePaise: "1500000",
    successRate: 50,
  });

  // Daily counts and volume reconcile exactly with the headline totals.
  const sum = result.daily.reduce(
    (acc, day) => ({
      requestCount: acc.requestCount + day.requestCount,
      successfulCount: acc.successfulCount + day.successfulCount,
      failedCount: acc.failedCount + day.failedCount,
      reversedCount: acc.reversedCount + day.reversedCount,
      unresolvedCount: acc.unresolvedCount + day.unresolvedCount,
      volume: acc.volume + BigInt(day.successfulVolumePaise),
    }),
    {
      requestCount: 0,
      successfulCount: 0,
      failedCount: 0,
      reversedCount: 0,
      unresolvedCount: 0,
      volume: 0n,
    },
  );

  assert.equal(sum.requestCount, result.totals.topUpRequests);
  assert.equal(sum.successfulCount, result.totals.successfulRequests);
  assert.equal(sum.failedCount, result.totals.failedRequests);
  assert.equal(sum.reversedCount, result.totals.reversedRequests);
  assert.equal(sum.unresolvedCount, result.totals.unresolvedRequests);
  assert.equal(sum.volume.toString(), result.totals.successfulVolumePaise);
});

test("IST midnight splits records into the correct daily bucket", () => {
  const before = Date.parse("2026-11-21T18:29:59.999Z") / 1000; // 23:59:59.999 IST on 21 Nov
  const at = Date.parse("2026-11-21T18:30:00.000Z") / 1000; // 00:00 IST on 22 Nov

  assert.equal(dateFromDayIndex(istDayIndex(before)), "2026-11-21");
  assert.equal(dateFromDayIndex(istDayIndex(at)), "2026-11-22");
  assert.equal(istDayIndex(at) - istDayIndex(before), 1);
});

test("a request initiated one day and completed the next stays in its initiation bucket", () => {
  // The grouping expression only reads initiated_at, so completion timestamps
  // cannot move a request to another day.
  const initiated = Date.parse("2026-11-21T18:31:00.000Z") / 1000; // 22 Nov 00:01 IST
  assert.equal(dateFromDayIndex(istDayIndex(initiated)), "2026-11-22");
});

test("a fully empty period returns zero buckets and an undefined success rate", async () => {
  const result = await runWithPool(async () => {
    pool.execute = async () => [[]];
    return getAddMoneySummary({}, { now });
  });

  assert.equal(result.daily.length, 7);
  for (const day of result.daily) {
    assert.equal(day.requestCount, 0);
    assert.equal(day.successfulCount, 0);
    assert.equal(day.failedCount, 0);
    assert.equal(day.reversedCount, 0);
    assert.equal(day.unresolvedCount, 0);
    assert.equal(day.successfulVolumePaise, "0");
  }
  assert.deepEqual(result.totals, {
    topUpRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    reversedRequests: 0,
    unresolvedRequests: 0,
    successfulVolumePaise: "0",
    successRate: undefined,
  });
  assert.equal(result.window.timezone, "Asia/Kolkata");
});

test("summarizeDaily counts unresolved and reversed without dropping them", () => {
  const daily = buildDailySeries(
    [
      groupedRow(dayIndexForDate("2026-11-21"), {
        requestCount: 3,
        successfulCount: 1,
        failedCount: 0,
        reversedCount: 1,
        unresolvedCount: 1,
        successfulVolumePaise: "250000",
      }),
    ],
    { startDate: "2026-11-21", endDate: "2026-11-21" },
  );

  assert.deepEqual(summarizeDaily(daily), {
    topUpRequests: 3,
    successfulRequests: 1,
    failedRequests: 0,
    reversedRequests: 1,
    unresolvedRequests: 1,
    successfulVolumePaise: "250000",
    successRate: (1 / 3) * 100,
  });
});

test("custom date filters are inclusive in IST and limited to 31 days", () => {
  const single = getAnalyticsWindow({
    now,
    startDate: "2026-11-27",
    endDate: "2026-11-27",
  });
  assert.equal(single.start, Date.parse("2026-11-26T18:30:00Z") / 1000);
  assert.equal(single.end - single.start, 86400);
  const month = getAnalyticsWindow({
    now,
    startDate: "2026-10-28",
    endDate: "2026-11-27",
  });
  assert.equal(month.end - month.start, 31 * 86400);
});

test("invalid ranges and unsupported operator filters fail before any SQL executes", async (t) => {
  const execute = t.mock.method(pool, "execute", async () => [[]]);
  for (const [startDate, endDate] of [
    ["2026-11-27", undefined],
    [undefined, "2026-11-27"],
    ["2026-02-30", "2026-03-01"],
    ["2026-11-27", "2026-11-26"],
    ["2026-10-27", "2026-11-27"],
    ["2026-11-27", "2026-11-28"],
    [["2026-11-27"], "2026-11-27"],
    ["", ""],
  ]) {
    await assert.rejects(getAddMoneySummary({ startDate, endDate }, { now }), {
      statusCode: 400,
    });
  }
  await assert.rejects(getAddMoneySummary({ operator: "unknown" }, { now }), {
    statusCode: 400,
  });
  assert.equal(execute.mock.callCount(), 0);
});

test("Today uses matched IST cutoffs, includes the partial hour and keeps its baseline outside the totals", async (t) => {
  const reportTime = Date.parse("2026-11-27T08:45:20.450Z") / 1000;
  const start = Date.parse("2026-11-26T18:30:00Z") / 1000;
  const firstHour = dayIndexForDate("2026-11-27") * 24;
  const row = (hour, values) => ({
    ...groupedRow(null, values),
    hour_index: hour,
  });
  const oldest = start + 13 * 3600;
  const execute = t.mock.method(pool, "execute", async () => [
    [
      row(firstHour - 11, {
        requestCount: 1,
        successfulCount: 1,
        successfulVolumePaise: "140001",
      }),
      row(firstHour + 13, {
        requestCount: 3,
        successfulCount: 1,
        failedCount: 1,
        unresolvedCount: 1,
        successfulVolumePaise: "90001",
      }),
      row(firstHour + 14, {
        requestCount: 2,
        successfulCount: 1,
        reversedCount: 1,
        successfulVolumePaise: "70002",
      }),
    ].map((item) => ({
      ...item,
      oldest_unresolved: item.hour_index === firstHour + 13 ? oldest : null,
    })),
  ]);
  const result = await getAddMoneySummary(
    { period: "today" },
    { now: reportTime },
  );
  const [sql, bounds] = execute.mock.calls[0].arguments;
  assert.match(
    sql,
    /FLOOR\(\(UNIX_TIMESTAMP\(initiated_at\) \+ 19800\) \/ 3600\) AS hour_index/,
  );
  assert.deepEqual(bounds, [
    start,
    reportTime,
    start - 86400,
    reportTime - 86400,
  ]);
  assert.equal(result.window.startDate, "2026-11-27");
  assert.equal(result.window.endDate, "2026-11-27");
  assert.equal(result.asOf, "2026-11-27T08:45:20.450Z");
  assert.deepEqual(result.comparison, {
    basis: "latest-status-matched-request-cohorts",
    yesterdayCutoff: "2026-11-26T08:45:20.450Z",
    yesterdaySuccessfulVolumePaise: "140001",
  });
  assert.equal(result.hourly.length, 15);
  assert.equal(result.hourly[14].hour, 14);
  assert.equal(result.hourly[14].successfulVolumePaise, "70002");
  assert.deepEqual(summarizeDaily(result.hourly), result.totals);
  assert.deepEqual(summarizeDaily(result.daily), result.totals);
  assert.deepEqual(result.gatewayPerformance[0].totals, result.totals);
  assert.equal(result.totals.topUpRequests, 5);
  assert.equal(result.totals.successRate, 40);
  assert.equal(result.totals.successfulVolumePaise, "160003");
  assert.equal(result.oldestUnresolvedAt, "2026-11-27T07:30:00.000Z");
});

test("Today rolls from its final hour to a new midnight view", async (t) => {
  const execute = t.mock.method(pool, "execute", async () => [[]]);
  const midnight = Date.parse("2026-11-27T18:30:00.000Z") / 1000;
  const before = await getAddMoneySummary(
    { period: "today" },
    { now: midnight - 0.001 },
  );
  const at = await getAddMoneySummary({ period: "today" }, { now: midnight });
  assert.equal(before.hourly.at(-1).hour, 23);
  assert.equal(before.window.startDate, "2026-11-27");
  assert.deepEqual(
    at.hourly.map((bucket) => bucket.hour),
    [0],
  );
  assert.equal(at.window.startDate, "2026-11-28");
  assert.deepEqual(execute.mock.calls[1].arguments[1], [
    midnight,
    midnight,
    midnight - 86400,
    midnight - 86400,
  ]);
  assert.equal(at.comparison.yesterdaySuccessfulVolumePaise, "0");
});

test("custom summary and unresolved pagination share the same request window and cutoff", async (t) => {
  const execute = t.mock.method(pool, "execute", async () => [[]]);
  const range = { startDate: "2026-11-26", endDate: "2026-11-27" };
  const result = await getAddMoneySummary(
    { period: "custom", ...range },
    { now },
  );
  assert.equal(result.daily.length, 2);
  assert.equal(result.hourly, undefined);
  assert.equal(result.comparison, undefined);
  execute.mock.mockImplementation(async () => [
    Array.from({ length: 21 }, (_, index) => ({
      request_id: `fixture-${index}`,
      status: "PENDING",
      initiated_epoch: now - 100,
    })),
  ]);
  const list = await getUnresolvedAddMoneyRequests(
    { ...range, asOf: result.asOf, page: "2" },
    { now },
  );
  const [sql, bounds] = execute.mock.calls[1].arguments;
  assert.match(sql, /gateway_code = 'SILVER_PG_5'/);
  assert.match(sql, /event.reason = 'PG5_ORDER_CREATED'/);
  assert.match(sql, /status IN \('INITIATED', 'PENDING'\)/);
  assert.match(sql, /ORDER BY initiated_at ASC, id ASC\s+LIMIT 21 OFFSET 20/);
  assert.deepEqual(bounds, execute.mock.calls[0].arguments[1]);
  assert.equal(list.page, 2);
  assert.equal(list.hasMore, true);
  assert.equal(list.requests.length, 20);
  assert.equal(list.requests[0].initiatedAt, "2026-11-27T08:28:20.000Z");
  for (const input of [
    { page: "0" },
    { asOf: "not-a-date" },
    { asOf: "2026-11-27T08:30:01.000Z" },
  ]) {
    await assert.rejects(
      getUnresolvedAddMoneyRequests(
        { ...range, asOf: result.asOf, ...input },
        { now },
      ),
      { statusCode: 400 },
    );
  }
  assert.equal(execute.mock.callCount(), 2);
});
