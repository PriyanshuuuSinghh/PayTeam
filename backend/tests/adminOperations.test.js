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
