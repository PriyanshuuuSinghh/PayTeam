import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { randomUUID } from "node:crypto";
import {
  comparison,
  createFinancialService,
} from "../src/modules/admin/operations/financial.service.js";
import { createNotificationsService } from "../src/modules/admin/operations/notifications.service.js";
import { createSupportService } from "../src/modules/admin/operations/support.service.js";
import { createRiskService } from "../src/modules/admin/operations/risk.service.js";
import {
  createSettingsService,
  validateSettings,
} from "../src/modules/admin/operations/settings.service.js";
import {
  actorId,
  listQuery,
  id,
  paise,
  text,
} from "../src/modules/admin/operations/validation.js";
import {
  pageOf,
  transaction,
  withActor,
} from "../src/modules/admin/operations/repository.js";
import {
  createAdminOperationsRouter,
  createCustomerOperationsRouter,
} from "../src/modules/admin/operations/operations.routes.js";
import { errorHandler } from "../src/middlewares/error.middleware.js";

const now = Date.parse("2026-12-22T00:00:00+05:30");
const activeAdmin = [{ roleId: 1, status: "active" }],
  activeCustomer = [{ roleId: 2, status: "active" }];
const write = { affectedRows: 1 };
function fixture(steps) {
  const calls = [],
    events = [];
  const db = {
    async execute(sql, values) {
      calls.push({ sql, values });
      const next = steps.shift();
      assert.ok(next, `Unexpected SQL: ${sql}`);
      assert.match(sql, next[0]);
      if (next[2]) next[2](values, sql);
      if (next[1] instanceof Error) throw next[1];
      return [next[1]];
    },
    async beginTransaction() {
      events.push("begin");
    },
    async commit() {
      events.push("commit");
    },
    async rollback() {
      events.push("rollback");
    },
    release() {
      events.push("release");
    },
  };
  return {
    pool: { getConnection: async () => db, execute: db.execute },
    db,
    calls,
    events,
    verify() {
      assert.equal(steps.length, 0);
    },
  };
}
const checkError = (status) => (error) => error.statusCode === status;

test("operations validates dates in IST, bounded ranges, IDs and integer paise", () => {
  const day = listQuery({ from: "2026-12-22", to: "2026-12-22" }, [], now);
  assert.equal(day.start, "2026-12-21 18:30:00.000");
  assert.equal(day.end, "2026-12-22 18:30:00.000");
  for (const query of [
    { from: "2026-02-30" },
    { page: "0" },
    { pageSize: "1000" },
    { status: "' OR 1=1" },
    { search: ["1", "2"] },
    { from: "2026-01-01" },
    { to: "2026-12-23" },
    { x: "bad" },
  ])
    assert.throws(() => listQuery(query, [], now), checkError(400));
  assert.equal(id("18446744073709551615"), "18446744073709551615");
  for (const value of ["0", "01", "18446744073709551616", 1, null])
    assert.throws(() => id(value), checkError(400));
  assert.throws(() => actorId(Number.MAX_SAFE_INTEGER + 1), checkError(400));
  assert.throws(() => paise("0", "amount"), checkError(400));
  assert.throws(() => paise("1.01", "amount"), checkError(400));
  assert.throws(() => text("a\0b", 10, "note"), checkError(400));
});
test("all writes roll back on failure and reject wrong role", async () => {
  const f = fixture([[/SELECT role_id/, activeCustomer]]);
  await assert.rejects(
    withActor(f.pool, "2", true, () => assert.fail("must not write")),
    checkError(403),
  );
  assert.deepEqual(f.events, ["begin", "rollback", "release"]);
  f.verify();
  const g = fixture([]);
  await assert.rejects(
    transaction(g.pool, () => {
      throw Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY" });
    }),
    checkError(409),
  );
  assert.deepEqual(g.events, ["begin", "rollback", "release"]);
});
test("page data and summary bind search and status, respect requested bounds", async () => {
  const search = "' OR 1=1 --",
    query = listQuery(
      { search, status: "OPEN", page: "2", pageSize: "10" },
      ["OPEN", "RESOLVED"],
      now,
    );
  const f = fixture([
    [
      /GROUP BY t.status/,
      [
        { status: "OPEN", total: 12 },
        { status: "RESOLVED", total: 2 },
      ],
      (args, sql) => {
        assert.equal(args.at(-1), search);
        assert.ok(!sql.includes(search));
      },
    ],
    [
      /LIMIT \? OFFSET \?/,
      [{ id: "11" }],
      (args) => assert.deepEqual(args.slice(-3), ["OPEN", 10, 10]),
    ],
  ]);
  const result = await pageOf(
    f.db,
    {
      from: "ops_support_tickets t",
      date: "t.created_at",
      id: "t.id",
      status: "t.status",
      columns: "CAST(t.id AS CHAR) AS id",
      search: ["CAST(t.id AS CHAR)"],
    },
    query,
  );
  assert.equal(result.total, 12);
  assert.equal(result.summary.RESOLVED, 2);
  f.verify();
});
test("provider comparison is exact and never treats unknown/reversed as a refund", () => {
  assert.equal(
    comparison({ status: "SUCCESS", amountPaise: "1001" }, "1001", "SUCCESS"),
    "MATCHED",
  );
  assert.equal(
    comparison({ status: "SUCCESS", amountPaise: "1001" }, "1000", "SUCCESS"),
    "MISMATCH_CONFIRMED",
  );
  assert.equal(
    comparison({ status: "UNKNOWN", amountPaise: "1001" }, "1001", "PENDING"),
    "MISMATCH_CONFIRMED",
  );
  assert.equal(
    comparison({ status: "REVERSED", amountPaise: "1001" }, "1001", "REFUNDED"),
    "MISMATCH_CONFIRMED",
  );
});
const source = {
  id: "12",
  customerId: "2",
  requestId: "REQ-1",
  amountPaise: "10000",
  status: "SUCCESS",
};
const caseRow = {
  id: "3",
  service: "PG",
  requestId: "REQ-1",
  status: "OPEN",
  revision: 0,
};
test("financial case creation uses canonical amount and an audited record only", async () => {
  const f = fixture([
    [/SELECT role_id/, activeAdmin],
    [/FROM payment_transactions WHERE request_id/, [source]],
    [/SELECT CAST\(id AS CHAR\) AS id FROM ops_financial_cases/, []],
    [
      /INSERT INTO ops_financial_cases/,
      write,
      (args) =>
        assert.deepEqual(args, [
          "REFUND",
          "12",
          "10000",
          "SUCCESS",
          "Customer complaint",
          "1",
          "1",
        ]),
    ],
    [/LAST_INSERT_ID/, [{ id: "3" }]],
    [/INSERT INTO ops_audit_events/, write],
    [/INSERT INTO admin_activity_logs/, write],
    [/FROM ops_financial_cases c/, [caseRow]],
  ]);
  const result = await createFinancialService(f.pool).create("1", "REFUND", {
    service: "PG",
    requestId: "REQ-1",
    reason: "Customer complaint",
  });
  assert.equal(result.id, "3");
  assert.deepEqual(f.events, ["begin", "commit", "release"]);
  f.verify();
  assert.ok(
    f.calls.every(
      (call) =>
        !/^\s*(UPDATE|INSERT INTO)\s+(wallet_ledger_entries|user_wallets|payment_transactions)\b/i.test(
          call.sql,
        ),
    ),
  );
});
test("external refund evidence cannot exceed original amount or revise stale cases", async () => {
  const body = {
    revision: 0,
    action: "RECORD_EXTERNAL_REFUND",
    note: "Verified in provider",
    evidenceReference: "EXT-1",
    observedAmountPaise: "10001",
    observedStatus: "REFUNDED",
  };
  let f = fixture([
    [/SELECT role_id/, activeAdmin],
    [/SELECT status,revision/, [{ status: "OPEN", revision: 0 }]],
    [/FROM ops_financial_cases c/, [caseRow]],
    [/FROM payment_transactions WHERE request_id/, [source]],
  ]);
  await assert.rejects(
    createFinancialService(f.pool).review("1", "REFUND", "3", body),
    checkError(400),
  );
  assert.deepEqual(f.events, ["begin", "rollback", "release"]);
  f.verify();
  f = fixture([
    [/SELECT role_id/, activeAdmin],
    [/SELECT status,revision/, [{ status: "OPEN", revision: 1 }]],
  ]);
  await assert.rejects(
    createFinancialService(f.pool).review("1", "REFUND", "3", body),
    checkError(409),
  );
  f.verify();
});
test("reconciliation persists provider evidence and comparison, never moves funds", async () => {
  const f = fixture([
    [/SELECT role_id/, activeAdmin],
    [/SELECT status,revision/, [{ status: "IN_REVIEW", revision: 1 }]],
    [/FROM ops_financial_cases c/, [caseRow]],
    [/FROM payment_transactions WHERE request_id/, [source]],
    [
      /UPDATE ops_financial_cases/,
      write,
      (args) =>
        assert.deepEqual(args.slice(0, 7), [
          "RESOLVED",
          "MISMATCH_CONFIRMED",
          "PROVIDER-1",
          "9999",
          "SUCCESS",
          "10000",
          "SUCCESS",
        ]),
    ],
    [/INSERT INTO ops_audit_events/, write],
    [/INSERT INTO admin_activity_logs/, write],
    [/FROM ops_financial_cases c/, [{ ...caseRow, status: "RESOLVED" }]],
  ]);
  const result = await createFinancialService(f.pool).review(
    "1",
    "RECONCILIATION",
    "3",
    {
      revision: 1,
      action: "COMPARE",
      note: "Mismatch recorded",
      evidenceReference: "PROVIDER-1",
      observedAmountPaise: "9999",
      observedStatus: "SUCCESS",
    },
  );
  assert.equal(result.status, "RESOLVED");
  f.verify();
});
test("customer ticket reads are ownership-bound and exclude internal notes", async () => {
  const customerRow = { id: "4", customerId: "2", revision: 0, status: "OPEN" };
  const f = fixture([
    [/SELECT role_id/, activeCustomer],
    [
      /t.id=\? AND t.customer_id=\?/,
      [customerRow],
      (args) => assert.deepEqual(args, ["4", "2"]),
    ],
    [/visibility='PUBLIC'/, [{ id: "1", body: "Public message" }]],
  ]);
  const record = await createSupportService(f.pool).detail("2", false, "4");
  assert.equal(record.history, undefined);
  assert.equal(record.messages.length, 1);
  f.verify();
  const missing = fixture([
    [/SELECT role_id/, activeCustomer],
    [/t.customer_id=\?/, []],
  ]);
  await assert.rejects(
    createSupportService(missing.pool).detail("2", false, "9"),
    checkError(404),
  );
  missing.verify();
});
test("customer cannot post internal notes or attach another account transaction", async () => {
  const key = randomUUID(),
    body = {
      clientKey: key,
      category: "PAYMENT",
      subject: "Problem",
      requestId: "OTHER",
      message: "Help",
    };
  const f = fixture([
    [/SELECT role_id/, activeCustomer],
    [/FROM ops_support_tickets t JOIN ops_support_messages/, []],
    [/COUNT\(\*\)/, [{ total: 0 }]],
    [/UNION ALL/, []],
  ]);
  await assert.rejects(
    createSupportService(f.pool).create("2", body),
    checkError(400),
  );
  f.verify();
  await assert.rejects(
    createSupportService(f.pool).reply("2", false, "4", {
      clientKey: key,
      revision: 0,
      message: "Hidden",
      visibility: "INTERNAL",
    }),
    checkError(400),
  );
});
test("reply replay is idempotent before stale-revision rejection", async () => {
  const key = randomUUID(),
    ticket = {
      id: "4",
      customerId: "2",
      status: "WAITING_CUSTOMER",
      revision: 3,
    };
  const f = fixture([
    [/SELECT role_id/, activeAdmin],
    [/FOR UPDATE/, [ticket]],
    [/SELECT body,visibility/, [{ body: "Reply", visibility: "PUBLIC" }]],
    [/FROM ops_support_tickets t/, [ticket]],
    [/FROM ops_support_messages/, [{ body: "Reply" }]],
    [/FROM ops_audit_events/, []],
  ]);
  const result = await createSupportService(f.pool).reply("1", true, "4", {
    clientKey: key,
    revision: 2,
    message: "Reply",
    visibility: "PUBLIC",
  });
  assert.equal(result.revision, 3);
  f.verify();
  assert.ok(f.calls.every((c) => !c.sql.startsWith("INSERT")));
});
test("admin notification history includes older posts and searches titles and IDs literally", async () => {
  const search = "Maintenance%_";
  const record = { id: "8", title: search, recipients: 4, readCount: 2 };
  const f = fixture([
    [
      /FROM ops_notifications n WHERE/,
      [{ status: "INFO", total: 1 }],
      (args, sql) => {
        assert.deepEqual(args, [search, search, search]);
        assert.match(sql, /INSTR\(LOWER\(n.title\),LOWER\(\?\)\)>0/);
        assert.match(sql, /CAST\(n.id AS CHAR\)=\?/);
        assert.match(sql, /CAST\(n.target_customer_id AS CHAR\)=\?/);
        assert.doesNotMatch(sql, /n.created_at[<>]/);
        assert.ok(!sql.includes(search));
      },
    ],
    [
      /WHERE .*ORDER BY n.created_at DESC,n.id DESC LIMIT \? OFFSET \?/,
      [record],
      (args, sql) => {
        assert.deepEqual(args, [search, search, search, 25, 0]);
        assert.doesNotMatch(sql, /n.created_at[<>]/);
      },
    ],
  ]);
  const result = await createNotificationsService(f.pool).list({ search });
  assert.equal(result.total, 1);
  assert.deepEqual(result.rows, [record]);
  f.verify();
});

test("notification history keeps explicit date, severity and pagination filters compatible", async () => {
  const dates = ["2025-11-30 18:30:00.000", "2025-12-02 18:30:00.000"];
  const f = fixture([
    [
      /WHERE n.created_at>=\? AND n.created_at<\?/,
      [{ status: "IMPORTANT", total: 11 }],
      (args) => assert.deepEqual(args, dates),
    ],
    [
      /AND n.severity=\? ORDER BY/,
      [{ id: "1" }],
      (args) => assert.deepEqual(args, [...dates, "IMPORTANT", 10, 10]),
    ],
  ]);
  const result = await createNotificationsService(f.pool).list({
    from: "2025-12-01",
    to: "2025-12-02",
    status: "IMPORTANT",
    page: "2",
    pageSize: "10",
  });
  assert.equal(result.total, 11);
  assert.equal(result.page, 2);
  f.verify();
});

test("unfiltered admin history handles empty results without a date restriction", async () => {
  const f = fixture([
    [/WHERE 1=1 GROUP BY n.severity/, [], (args) => assert.deepEqual(args, [])],
    [/WHERE 1=1 ORDER BY/, [], (args) => assert.deepEqual(args, [25, 0])],
  ]);
  assert.deepEqual(await createNotificationsService(f.pool).list({}), {
    rows: [],
    summary: {},
    total: 0,
    page: 1,
    pageSize: 25,
  });
  f.verify();
});

test("admin notification audience and severity filters scope counts and rows before pagination", async () => {
  for (const audience of ["ALL_ACTIVE", "CUSTOMER"]) {
    const search = "maintenance";
    const record = {
      id: "8",
      audience,
      severity: "IMPORTANT",
      recipients: 4,
      readCount: 2,
    };
    const matches = [audience, search, search, search];
    const f = fixture([
      [
        /WHERE n.audience=\? AND .*GROUP BY n.severity/,
        [
          { status: "IMPORTANT", total: 11 },
          { status: "INFO", total: 3 },
        ],
        (args, sql) => {
          assert.deepEqual(args, matches);
          assert.doesNotMatch(sql, /n.severity=\?/);
          assert.doesNotMatch(sql, /n.created_at[<>]/);
        },
      ],
      [
        /WHERE n.audience=\? AND .* AND n.severity=\? ORDER BY/,
        [record],
        (args) => assert.deepEqual(args, [...matches, "IMPORTANT", 10, 10]),
      ],
    ]);
    const result = await createNotificationsService(f.pool).list({
      audience,
      status: "IMPORTANT",
      search,
      page: "2",
      pageSize: "10",
    });
    assert.equal(result.total, 11);
    assert.deepEqual(result.summary, { IMPORTANT: 11, INFO: 3 });
    assert.deepEqual(result.rows, [record]);
    f.verify();
  }
});

test("invalid notification audience filters are rejected before any SQL", async () => {
  const f = fixture([]);
  for (const audience of [null, "", "ADMIN", ["CUSTOMER"], "' OR 1=1 --"]) {
    await assert.rejects(
      createNotificationsService(f.pool).list({ audience }),
      checkError(400),
    );
  }
  // The customer endpoint remains scoped to the authenticated recipient.
  await assert.rejects(
    createNotificationsService(f.pool).inbox("2", { audience: "ALL_ACTIVE" }),
    checkError(400),
  );
  assert.equal(f.calls.length, 0);
  f.verify();
});

test("customer notification inbox preserves recipient scope and bounded dates", async () => {
  const f = fixture([
    [/SELECT role_id/, activeCustomer],
    [
      /WHERE r.published_at>=\? AND r.published_at<\? AND r.customer_id=\?/,
      [{ status: "UNREAD", total: 1 }],
      (args) => assert.equal(args[2], "2"),
    ],
    [
      /r.customer_id=\?/,
      [{ id: "5", status: "UNREAD" }],
      (args) => assert.deepEqual(args.slice(2), ["2", 25, 0]),
    ],
  ]);
  const result = await createNotificationsService(f.pool).inbox("2", {});
  assert.equal(result.total, 1);
  assert.equal(result.rows[0].id, "5");
  f.verify();
});

test("notification publishing retains active-recipient snapshot, audit and idempotency", async () => {
  for (const customerId of [null, "2"]) {
    const audience = customerId ? "CUSTOMER" : "ALL_ACTIVE";
    const data = {
      clientKey: randomUUID(),
      title: "Update",
      body: "Message",
      severity: "INFO",
      audience,
      customerId,
    };
    const record = {
      id: "5",
      title: data.title,
      body: data.body,
      severity: data.severity,
      audience,
      customerId,
      recipients: customerId ? 1 : 2,
      readCount: 0,
    };
    const f = fixture([
      [/SELECT role_id/, activeAdmin],
      [/FROM ops_notifications WHERE/, []],
      [
        /INSERT INTO ops_notifications/,
        write,
        (args) =>
          assert.deepEqual(args, [
            "1",
            data.clientKey,
            data.title,
            data.body,
            data.severity,
            audience,
            customerId,
          ]),
      ],
      [/LAST_INSERT_ID/, [{ id: "5" }]],
      [
        /INSERT INTO ops_notification_recipients/,
        { affectedRows: record.recipients },
        (args, sql) => {
          assert.match(sql, /role_id=2 AND status='active'/);
          assert.deepEqual(args, customerId ? ["5", customerId] : ["5"]);
          assert.equal(sql.includes(" AND id=?"), Boolean(customerId));
        },
      ],
      [/INSERT INTO ops_audit_events/, write],
      [/INSERT INTO admin_activity_logs/, write],
      [/FROM ops_notifications n WHERE n.id=\?/, [record]],
    ]);
    assert.deepEqual(
      await createNotificationsService(f.pool).publish("1", data),
      record,
    );
    assert.deepEqual(f.events, ["begin", "commit", "release"]);
    f.verify();
    const replay = fixture([
      [/SELECT role_id/, activeAdmin],
      [/FROM ops_notifications WHERE/, [record]],
      [/FROM ops_notifications n WHERE n.id=\?/, [record]],
    ]);
    assert.deepEqual(
      await createNotificationsService(replay.pool).publish("1", data),
      record,
    );
    replay.verify();
  }
});

test("broadcast snapshot is atomic, rejects empty or oversized audiences", async () => {
  const key = randomUUID(),
    body = {
      clientKey: key,
      title: "Maintenance",
      body: "Service update",
      severity: "INFO",
      audience: "ALL_ACTIVE",
      customerId: null,
    };
  for (const count of [0, 10001]) {
    const f = fixture([
      [/SELECT role_id/, activeAdmin],
      [/FROM ops_notifications WHERE/, []],
      [/INSERT INTO ops_notifications/, write],
      [/LAST_INSERT_ID/, [{ id: "5" }]],
      [
        /INSERT INTO ops_notification_recipients/,
        { affectedRows: count },
        (args, sql) => {
          assert.deepEqual(args, ["5"]);
          assert.match(sql, /role_id=2 AND status='active'/);
        },
      ],
    ]);
    await assert.rejects(
      createNotificationsService(f.pool).publish("1", body),
      checkError(400),
    );
    assert.deepEqual(f.events, ["begin", "rollback", "release"]);
    f.verify();
  }
});
test("mark-read cannot alter another customer's recipient and is idempotent", async () => {
  let f = fixture([
    [/SELECT role_id/, activeCustomer],
    [
      /notification_id=\? AND customer_id=\? FOR UPDATE/,
      [],
      (args) => assert.deepEqual(args, ["5", "2"]),
    ],
  ]);
  await assert.rejects(
    createNotificationsService(f.pool).markRead("2", "5"),
    checkError(404),
  );
  f.verify();
  f = fixture([
    [/SELECT role_id/, activeCustomer],
    [/FROM ops_notification_recipients/, [{ readAt: "2026-12-22" }]],
  ]);
  assert.deepEqual(
    await createNotificationsService(f.pool).markRead("2", "5"),
    { id: "5", read: true },
  );
  f.verify();
});
test("risk review requires a flagged log and cannot silently reopen a closed investigation", async () => {
  const f = fixture([
    [/SELECT role_id/, activeAdmin],
    [/FROM login_logs l/, []],
  ]);
  await assert.rejects(
    createRiskService(f.pool).review("1", "9", {
      revision: null,
      status: "OPEN",
      note: "Investigating",
    }),
    checkError(404),
  );
  f.verify();
  const g = fixture([
    [/SELECT role_id/, activeAdmin],
    [/FROM login_logs l/, [{ caseId: "2" }]],
    [/FROM ops_audit_events/, []],
    [
      /FROM ops_risk_cases WHERE login_log_id/,
      [{ id: "2", revision: 2, status: "RESOLVED" }],
    ],
  ]);
  await assert.rejects(
    createRiskService(g.pool).review("1", "9", {
      revision: 2,
      status: "ESCALATED",
      note: "Attempt reopen",
    }),
    checkError(409),
  );
  g.verify();
});
test("settings only accept allowlisted fields and require complete current revision", async () => {
  const valid = {
    revision: 0,
    supportEmail: "help@fixture.invalid",
    supportPhone: "+91 1234567890",
    supportHours: "Mon–Fri",
    supportNotice: "",
  };
  assert.equal(validateSettings(valid).supportNotice, null);
  for (const body of [
    { ...valid, DB_PASSWORD: "secret" },
    { ...valid, supportEmail: "bad" },
    { revision: 0 },
  ])
    assert.throws(() => validateSettings(body), checkError(400));
  const f = fixture([
    [/SELECT role_id/, activeAdmin],
    [/FROM ops_platform_settings WHERE id=1 FOR UPDATE/, [{ revision: 1 }]],
  ]);
  await assert.rejects(
    createSettingsService(f.pool).update("1", valid),
    checkError(409),
  );
  f.verify();
});
test("settings updates audit only changed fields and return the authoritative history", async () => {
  const current = {
    revision: 3,
    supportEmail: "old@fixture.invalid",
    supportPhone: null,
    supportHours: "Mon–Fri",
    supportNotice: null,
  };
  const updated = {
    ...current,
    revision: 4,
    supportEmail: "help@fixture.invalid",
    supportNotice: "Contact support",
  };
  const event = {
    id: "8",
    actorId: "1",
    action: "SUPPORT_SETTINGS_UPDATED",
    note: "supportEmail, supportNotice",
    createdAt: "2026-12-23 04:30:00.000",
  };
  const f = fixture([
    [/SELECT role_id/, activeAdmin],
    [/FROM ops_platform_settings WHERE id=1 FOR UPDATE/, [current]],
    [
      /UPDATE ops_platform_settings/,
      write,
      (args) =>
        assert.deepEqual(args, [
          updated.supportEmail,
          null,
          updated.supportHours,
          updated.supportNotice,
          "1",
        ]),
    ],
    [
      /INSERT INTO ops_audit_events/,
      write,
      (args) =>
        assert.deepEqual(args, [
          "SETTINGS",
          "1",
          "1",
          event.action,
          event.note,
        ]),
    ],
    [/INSERT INTO admin_activity_logs/, write],
    [/FROM ops_platform_settings WHERE id=1/, [updated]],
    [
      /FROM ops_audit_events/,
      [event],
      (args) => assert.deepEqual(args, ["SETTINGS", "1"]),
    ],
  ]);
  const result = await createSettingsService(f.pool).update("1", {
    ...current,
    supportEmail: " help@fixture.invalid ",
    supportNotice: "Contact support",
  });
  assert.deepEqual(result, { ...updated, history: [event] });
  assert.deepEqual(f.events, ["begin", "commit", "release"]);
  f.verify();
});

test("unchanged settings keep audit history without incrementing revision or adding events", async () => {
  const record = {
    revision: 4,
    supportEmail: "help@fixture.invalid",
    supportPhone: null,
    supportHours: null,
    supportNotice: null,
  };
  const event = {
    id: "8",
    actorId: "1",
    action: "SUPPORT_SETTINGS_UPDATED",
    note: "supportEmail",
  };
  const f = fixture([
    [/SELECT role_id/, activeAdmin],
    [/FROM ops_platform_settings WHERE id=1 FOR UPDATE/, [record]],
    [
      /FROM ops_audit_events/,
      [event],
      (args) => assert.deepEqual(args, ["SETTINGS", "1"]),
    ],
  ]);
  assert.deepEqual(
    await createSettingsService(f.pool).update("1", {
      ...record,
      supportEmail: " help@fixture.invalid ",
      supportPhone: "",
    }),
    { ...record, history: [event] },
  );
  assert.ok(f.calls.every(({ sql }) => !/^(UPDATE|INSERT)/.test(sql)));
  f.verify();
});

test("customer support settings never include administrative history or internal revision", async () => {
  const record = {
    revision: 4,
    supportEmail: "help@fixture.invalid",
    supportPhone: null,
    supportHours: null,
    supportNotice: null,
    updatedAt: "2026-12-23",
  };
  const f = fixture([[/FROM ops_platform_settings WHERE id=1/, [record]]]);
  assert.deepEqual(await createSettingsService(f.pool).detail(false), {
    supportEmail: record.supportEmail,
    supportPhone: null,
    supportHours: null,
    supportNotice: null,
  });
  f.verify();
});

test("operation endpoints use existing authentication and reject unauthenticated access", async (t) => {
  const app = express();
  app.use(express.json());
  const never = {
    getConnection() {
      assert.fail("unauthorized database access");
    },
  };
  app.use("/admin", createAdminOperationsRouter({ db: never }));
  app.use("/customer", createCustomerOperationsRouter({ db: never }));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const path of [
    "/admin/refunds",
    "/admin/refunds/history",
    "/admin/refunds/candidate",
    "/admin/reconciliation",
    "/admin/reconciliation/queue",
    "/admin/support",
    "/admin/support/customer",
    "/admin/notifications",
    "/admin/risk",
    "/admin/settings",
    "/customer/support",
    "/customer/notifications",
    "/customer/support-settings",
  ]) {
    const result = await fetch(base + path);
    assert.equal(result.status, 401, path);
  }
  for (const path of [
    "/admin/refunds",
    "/admin/support",
    "/admin/reconciliation/check-status/PG/PT-TEST-001",
  ]) {
    const result = await fetch(base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.ok([401, 403].includes(result.status));
  }
});

test("admin support lookup and creation enforce customer identity and audit the real actor", async () => {
  const account = {
    id: "2",
    name: "Fixture Customer",
    roleId: 2,
    status: "active",
  };
  const input = {
    customerId: "2",
    clientKey: randomUUID(),
    category: "PAYMENT",
    subject: "Payment issue",
    requestId: "PG-1",
    message: "Reported by phone",
  };
  const ticket = {
    id: "8",
    customerId: "2",
    customerName: account.name,
    requestId: "PG-1",
    status: "OPEN",
  };
  const f = fixture([
    [/SELECT role_id/, activeAdmin],
    [
      /FROM users WHERE id=\? FOR UPDATE/,
      [account],
      (args) => assert.deepEqual(args, ["2"]),
    ],
    [
      /JOIN ops_support_messages/,
      [],
      (args) => assert.deepEqual(args, ["1", "2", input.clientKey]),
    ],
    [/COUNT\(\*\)/, [{ total: 0 }]],
    [
      /UNION ALL/,
      [{ found: 1 }],
      (args) => assert.deepEqual(args, ["2", "PG-1", "2", "PG-1", "2", "PG-1"]),
    ],
    [
      /INSERT INTO ops_support_tickets/,
      write,
      (args) => assert.equal(args[0], "2"),
    ],
    [/LAST_INSERT_ID/, [{ id: "8" }]],
    [
      /INSERT INTO ops_support_messages/,
      write,
      (args) =>
        assert.deepEqual(args, [
          "8",
          "1",
          "ADMIN",
          input.clientKey,
          input.message,
        ]),
    ],
    [
      /INSERT INTO ops_audit_events/,
      write,
      (args) =>
        assert.deepEqual(args.slice(0, 4), [
          "SUPPORT",
          "8",
          "1",
          "TICKET_OPENED_BY_ADMIN",
        ]),
    ],
    [/INSERT INTO admin_activity_logs/, write],
    [/JOIN users/, [ticket]],
    [
      /FROM ops_support_messages/,
      [{ authorRole: "ADMIN", visibility: "PUBLIC", body: input.message }],
    ],
    [/FROM ops_audit_events/, []],
    [/UNION ALL/, [{ service: "PG", amountPaise: "10000" }]],
  ]);
  const result = await createSupportService(f.pool).create("1", input, true);
  assert.equal(result.transaction.amountPaise, "10000");
  assert.equal(result.customerName, account.name);
  f.verify();
  const lookup = fixture([
    [/SELECT role_id/, activeAdmin],
    [/FROM users WHERE id/, [account]],
  ]);
  assert.deepEqual(
    await createSupportService(lookup.pool).customer("1", { customerId: "2" }),
    { id: "2", name: account.name },
  );
  lookup.verify();
  const bad = fixture([
    [/SELECT role_id/, activeAdmin],
    [/FROM users WHERE id/, [{ ...account, status: "inactive" }]],
  ]);
  await assert.rejects(
    createSupportService(bad.pool).create("1", input, true),
    checkError(400),
  );
  bad.verify();
  await assert.rejects(
    createSupportService(f.pool).create("2", input),
    checkError(400),
  );
  const wrong = fixture([
    [/SELECT role_id/, activeAdmin],
    [/FROM users WHERE id/, [account]],
    [/JOIN ops_support_messages/, []],
    [/COUNT\(\*\)/, [{ total: 0 }]],
    [/UNION ALL/, []],
  ]);
  await assert.rejects(
    createSupportService(wrong.pool).create("1", input, true),
    checkError(400),
  );
  wrong.verify();
});
