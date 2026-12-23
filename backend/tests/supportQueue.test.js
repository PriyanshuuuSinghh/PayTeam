import assert from "node:assert/strict";
import test from "node:test";
import {
  adminSupportQueue,
  parseSupportQueue,
} from "../src/modules/admin/operations/supportQueue.js";
const now = Date.parse("2026-12-22T18:35:00Z");
test("support filters keep historical tickets and calculate the current IST day", () => {
  const all = parseSupportQueue({}, now);
  assert.equal(all.hasDates, false);
  assert.equal(all.todayStart, "2026-12-22 18:30:00.000");
  assert.equal(all.todayEnd, "2026-12-23 18:30:00.000");
  assert.equal(parseSupportQueue({ from: "", to: "" }, now).hasDates, false);
  for (const query of [
    { from: "2026-12-22" },
    { from: null, to: null },
    { from: "2026-02-30", to: "2026-12-22" },
    { category: "UNKNOWN" },
    { priority: "LOW" },
    { resolvedToday: "1" },
    {
      resolvedToday: "1",
      status: "RESOLVED",
      from: "2026-12-22",
      to: "2026-12-22",
    },
  ]) {
    assert.throws(
      () => parseSupportQueue(query, now),
      (e) => e.statusCode === 400,
    );
  }
});
test("queue filters bind all input and resolved today uses resolution date instead of creation date", async () => {
  const calls = [];
  const db = {
    async execute(sql, params) {
      calls.push({ sql, params });
      return [
        [
          ...[
            [
              { status: "OPEN", total: 4 },
              { status: "RESOLVED", total: 3 },
            ],
            [{ total: 2 }],
            [{ id: "9", customerName: "Fixture" }],
          ][calls.length - 1],
        ],
      ];
    },
  };
  const filter = parseSupportQueue(
    {
      status: "RESOLVED",
      resolvedToday: "1",
      category: "PAYMENT",
      priority: "HIGH",
      search: "O'Neil",
      page: "2",
      pageSize: "10",
    },
    now,
  );
  const result = await adminSupportQueue(db, filter, "t.id");
  assert.equal(result.total, 2);
  assert.equal(result.summary.OPEN, 4);
  assert.equal(result.resolvedToday, 2);
  assert.equal(result.rows[0].customerName, "Fixture");
  assert.ok(
    calls.every(
      (c) => !c.sql.includes("O'Neil") && !c.sql.includes("t.created_at>="),
    ),
  );
  assert.match(calls[2].sql, /t.resolved_at>=\?.*t.resolved_at<\?/);
  assert.deepEqual(calls[2].params, [
    "PAYMENT",
    "HIGH",
    ...Array(4).fill("O'Neil"),
    filter.todayStart,
    filter.todayEnd,
    10,
    10,
  ]);
});
test("explicit range filters creation time, while today metric stays independent", async () => {
  const calls = [];
  const db = {
    async execute(sql, params) {
      calls.push({ sql, params });
      return [
        [
          ...(calls.length === 1
            ? [{ status: "OPEN", total: 3 }]
            : calls.length === 2
              ? [{ total: 1 }]
              : []),
        ],
      ];
    },
  };
  const filter = parseSupportQueue(
    { from: "2026-12-01", to: "2026-12-02", status: "OPEN" },
    now,
  );
  const result = await adminSupportQueue(db, filter, "t.id");
  assert.equal(result.total, 3);
  assert.match(calls[0].sql, /t.created_at>=\?/);
  assert.doesNotMatch(calls[1].sql, /t.created_at>=\?/);
  assert.deepEqual(calls[2].params, [filter.start, filter.end, "OPEN", 25, 0]);
});
