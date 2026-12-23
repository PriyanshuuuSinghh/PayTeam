import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import mysql from "mysql2/promise";
import { createFinancialService } from "../src/modules/admin/operations/financial.service.js";
import { createSupportService } from "../src/modules/admin/operations/support.service.js";
import { createNotificationsService } from "../src/modules/admin/operations/notifications.service.js";
import { createRiskService } from "../src/modules/admin/operations/risk.service.js";
import { createSettingsService } from "../src/modules/admin/operations/settings.service.js";

// Match the isolated PG5 fixture convention. Never read .env or application
// database credentials. Both flags required; fixed loopback disposable server.
const enabled =
  process.env.PAYTEAM_OPS_MYSQL_TEST === "1" &&
  process.env.PAYTEAM_OPS_LOCAL_FIXTURE === "1";
const directory = new URL("../database/migrations/", import.meta.url);
test(
  "admin operations on isolated Oracle MySQL 8.4; apply migration and exercise all six modules",
  {
    skip: enabled ? false : "opt-in disposable local MySQL fixture",
    timeout: 300000,
  },
  async (t) => {
    assert.equal(process.env.APP_ENV, "test");
    assert.equal(process.env.NODE_ENV, "test");
    const options = {
      host: "127.0.0.1",
      port: 3318,
      user: "root",
      password: "payteam-disposable-mysql-only",
      timezone: "Z",
      supportBigNumbers: true,
      bigNumberStrings: true,
    };
    const schema = `payteam_ops_test_${randomUUID().replaceAll("-", "")}`;
    const setup = await mysql.createConnection({
      ...options,
      multipleStatements: true,
    });
    let db;
    t.after(async () => {
      if (db) await db.end();
      await setup.end();
      t.diagnostic(`Retained disposable schema ${schema}`);
    });
    const [[server]] = await setup.query(
      "SELECT DATABASE() AS name,VERSION() AS version,@@version_comment AS comment",
    );
    assert.equal(server.name, null);
    assert.match(server.version, /^8\.4\./);
    assert.doesNotMatch(server.comment, /mariadb/i);
    await setup.query(
      `CREATE DATABASE \`${schema}\`; USE \`${schema}\`; SET time_zone='+00:00'`,
    );
    const names = (await readdir(directory))
      .filter((name) => /^\d+_.+\.sql$/.test(name))
      .sort();
    assert.ok(names.includes("060_admin_operations.sql"));
    for (const name of names.filter(
      (name) => name !== "060_admin_operations.sql",
    )) {
      const sql = await readFile(new URL(name, directory), "utf8");
      assert.doesNotMatch(
        sql,
        /^\s*(?:USE\s+|(?:CREATE|DROP|ALTER)\s+(?:DATABASE|SCHEMA)\b)/im,
      );
      await setup.query(sql);
    }
    // Seed the previous-version schema before applying 060 to test upgrades with data.
    await setup.query(`INSERT INTO users (id,name,email,mobile,role_id,scheme_id,password_hash) VALUES
    (1,'Fixture Admin','admin@fixture.invalid','+910000000001',1,NULL,'fixture-only'),
    (2,'Fixture customer A','a@fixture.invalid','+910000000002',2,1,'fixture-only'),
    (3,'Fixture customer B','b@fixture.invalid','+910000000003',2,1,'fixture-only'),
    (4,'Inactive fixture','inactive@fixture.invalid','+910000000004',2,1,'fixture-only');
    UPDATE users SET status='inactive' WHERE id=4;
    INSERT INTO scheme_versions (id,scheme_id,version_number,created_by) VALUES (1,1,1,1);
    INSERT INTO payment_transactions
      (id,request_id,idempotency_key,idempotency_payload_hash,user_id,scheme_id,scheme_version_id,gateway_code,
       requested_amount_paise,payable_amount_paise,wallet_credit_paise,status,charge_snapshot,calculation_snapshot)
      VALUES (1,'OPS-PG-1','fixture-key',REPEAT('a',64),2,1,1,'SILVER_PG_5',10000,10000,10000,'SUCCESS',JSON_OBJECT(),JSON_OBJECT());
    INSERT INTO login_logs (id,user_id,event_type,event_stage,status,message,device_type,browser,operating_system,risk_reason)
      VALUES (1,2,'login','outcome','failed','Fixture failure','Desktop','Chrome','Linux','Repeated failures within 10 minutes');`);
    const migration = await readFile(
      new URL("060_admin_operations.sql", directory),
      "utf8",
    );
    await setup.query(migration);
    const [[tables]] = await setup.execute(
      "SELECT COUNT(*) AS total FROM information_schema.tables WHERE table_schema=? AND table_name LIKE 'ops\\_%'",
      [schema],
    );
    assert.equal(Number(tables.total), 8);
    db = mysql.createPool({ ...options, database: schema, connectionLimit: 4 });
    const [[before]] = await db.execute(
      "SELECT status,CAST(payable_amount_paise AS CHAR) AS amount FROM payment_transactions WHERE id=1",
    );
    const financial = createFinancialService(db),
      support = createSupportService(db),
      notifications = createNotificationsService(db),
      risk = createRiskService(db),
      settings = createSettingsService(db);
    const [refund, comparison] = await Promise.all([
      financial.create("1", "REFUND", {
        service: "PG",
        requestId: "OPS-PG-1",
        reason: "Customer refund review",
      }),
      financial.create("1", "RECONCILIATION", {
        service: "PG",
        requestId: "OPS-PG-1",
        reason: "Provider amount comparison",
      }),
    ]);
    await assert.rejects(
      financial.create("1", "REFUND", {
        service: "PG",
        requestId: "OPS-PG-1",
        reason: "Duplicate",
      }),
      (e) => e.statusCode === 409,
    );
    const reviewed = await financial.review("1", "REFUND", refund.id, {
      revision: 0,
      action: "RECORD_EXTERNAL_REFUND",
      note: "Evidence reviewed",
      evidenceReference: "REF-FIXTURE",
      observedAmountPaise: "500",
      observedStatus: "REFUNDED",
    });
    assert.equal(reviewed.resolution, "EXTERNAL_REFUND_RECORDED");
    const reconciled = await financial.review(
      "1",
      "RECONCILIATION",
      comparison.id,
      {
        revision: 0,
        action: "COMPARE",
        note: "Verified mismatch",
        evidenceReference: "REC-FIXTURE",
        observedAmountPaise: "9999",
        observedStatus: "SUCCESS",
      },
    );
    assert.equal(reconciled.resolution, "MISMATCH_CONFIRMED");
    assert.equal((await financial.list("REFUND", {})).total, 1);
    assert.equal((await financial.walletReleases({})).total, 0);
    assert.equal((await financial.flaggedPayments({})).total, 0);
    const [[after]] = await db.execute(
      "SELECT status,CAST(payable_amount_paise AS CHAR) AS amount FROM payment_transactions WHERE id=1",
    );
    assert.deepEqual(after, before);
    assert.equal(
      Number(
        (
          await db.execute(
            "SELECT COUNT(*) AS total FROM wallet_ledger_entries",
          )
        )[0][0].total,
      ),
      0,
    );

    const ticketInput = {
      clientKey: randomUUID(),
      category: "PAYMENT",
      subject: "Need confirmation",
      requestId: "OPS-PG-1",
      message: "Please check my transaction",
    };
    const ticket = await support.create("2", ticketInput);
    assert.equal((await support.create("2", ticketInput)).id, ticket.id);
    await assert.rejects(
      support.detail("3", false, ticket.id),
      (e) => e.statusCode === 404,
    );
    const internal = await support.reply("1", true, ticket.id, {
      clientKey: randomUUID(),
      revision: ticket.revision,
      message: "Internal review only",
      visibility: "INTERNAL",
    });
    const reply = await support.reply("1", true, ticket.id, {
      clientKey: randomUUID(),
      revision: internal.revision,
      message: "We checked the transaction",
      visibility: "PUBLIC",
    });
    assert.equal(
      (await support.detail("2", false, ticket.id)).messages.length,
      2,
    );
    assert.equal(reply.status, "WAITING_CUSTOMER");
    const closed = await support.update("1", ticket.id, {
      revision: reply.revision,
      status: "RESOLVED",
      priority: "HIGH",
      note: "Customer issue resolved",
    });
    assert.equal(closed.status, "RESOLVED");
    assert.equal((await support.list("1", true, {})).total, 1);
    assert.equal((await support.list("3", false, {})).total, 0);
    assert.equal(reply.transaction.service, "PG");
    assert.equal(reply.transaction.amountPaise, "10000");
    assert.equal(reply.customerName, "Fixture customer A");
    const daily = await support.list("1", true, {
      status: "RESOLVED",
      resolvedToday: "1",
      search: "customer A",
    });
    assert.equal(daily.total, 1);
    assert.equal(daily.resolvedToday, 1);
    assert.equal(daily.rows[0].id, ticket.id);
    assert.deepEqual(await support.customer("1", { customerId: "3" }), {
      id: "3",
      name: "Fixture customer B",
    });
    const offlineInput = {
      ...ticketInput,
      clientKey: randomUUID(),
      customerId: "3",
      requestId: null,
    };
    const offline = await support.create("1", offlineInput, true);
    assert.equal(
      (await support.create("1", offlineInput, true)).id,
      offline.id,
    );
    assert.equal(offline.messages[0].authorRole, "ADMIN");
    const own = await support.detail("3", false, offline.id);
    assert.equal(own.messages.length, 1);
    assert.equal(own.history, undefined);
    assert.equal(own.transaction, undefined);
    assert.equal(
      (
        await support.list("1", true, {
          category: "PAYMENT",
          priority: "NORMAL",
          search: "customer B",
        })
      ).rows[0].id,
      offline.id,
    );
    await assert.rejects(
      support.create(
        "1",
        { ...offlineInput, clientKey: randomUUID(), requestId: "OPS-PG-1" },
        true,
      ),
      (e) => e.statusCode === 400,
    );
    await assert.rejects(
      support.customer("1", { customerId: "4" }),
      (e) => e.statusCode === 400,
    );

    const broadcast = {
      clientKey: randomUUID(),
      title: "Fixture notification",
      body: "Message for active customers",
      severity: "INFO",
      audience: "ALL_ACTIVE",
    };
    const sent = await notifications.publish("1", broadcast);
    assert.equal(Number(sent.recipients), 2);
    assert.equal((await notifications.publish("1", broadcast)).id, sent.id);
    assert.equal((await notifications.inbox("2", {})).total, 1);
    await notifications.markRead("2", sent.id);
    await notifications.markRead("2", sent.id);
    assert.equal(Number((await notifications.list({})).rows[0].readCount), 1);
    const targeted = await notifications.publish("1", {
      ...broadcast,
      clientKey: randomUUID(),
      audience: "CUSTOMER",
      customerId: "2",
      severity: "URGENT",
    });
    const matching = await notifications.list({ search: "fixture noti" });
    assert.equal(matching.total, 2);
    assert.equal(
      Number(matching.rows.find((row) => row.id === sent.id).readCount),
      1,
    );
    assert.equal(
      (await notifications.list({ search: targeted.id })).rows.some(
        (row) => row.id === targeted.id,
      ),
      true,
    );
    const targetedHistory = await notifications.list({
      audience: "CUSTOMER",
      status: "URGENT",
      search: "fixture noti",
    });
    assert.deepEqual(
      targetedHistory.rows.map((row) => row.id),
      [targeted.id],
    );
    assert.equal(targetedHistory.total, 1);
    const broadcastHistory = await notifications.list({
      audience: "ALL_ACTIVE",
      status: "INFO",
    });
    assert.deepEqual(
      broadcastHistory.rows.map((row) => row.id),
      [sent.id],
    );
    assert.equal(Number(broadcastHistory.rows[0].readCount), 1);
    assert.equal(
      (await notifications.list({ audience: "ALL_ACTIVE", status: "URGENT" }))
        .total,
      0,
    );
    await assert.rejects(
      notifications.markRead("3", targeted.id),
      (e) => e.statusCode === 404,
    );

    const flagged = await risk.list({});
    assert.equal(flagged.rows[0].status, "UNREVIEWED");
    const investigation = await risk.review("1", "1", {
      revision: null,
      status: "OPEN",
      note: "Review opened",
    });
    const resolved = await risk.review("1", "1", {
      revision: investigation.revision,
      status: "RESOLVED",
      note: "Customer confirmed activity",
    });
    assert.equal(resolved.status, "RESOLVED");
    const config = await settings.detail(true);
    const inputs = {
      revision: config.revision,
      supportEmail: "support@fixture.invalid",
      supportPhone: null,
      supportHours: "Mon–Fri",
      supportNotice: "Contact support",
    };
    const updatedSettings = await settings.update("1", inputs);
    assert.equal(updatedSettings.history[0].actorId, "1");
    assert.equal(updatedSettings.history[0].action, "SUPPORT_SETTINGS_UPDATED");
    assert.match(updatedSettings.history[0].note, /supportEmail/);
    const unchanged = await settings.update("1", {
      ...inputs,
      revision: updatedSettings.revision,
    });
    assert.equal(unchanged.revision, updatedSettings.revision);
    assert.deepEqual(unchanged.history, updatedSettings.history);
    assert.equal(
      (await settings.detail(false)).supportEmail,
      inputs.supportEmail,
    );
    await assert.rejects(
      settings.update("1", inputs),
      (e) => e.statusCode === 409,
    );
    assert.equal((await settings.detail(false)).history, undefined);
    await assert.rejects(
      db.query("DELETE FROM ops_audit_events"),
      (e) => e.code === "ER_SIGNAL_EXCEPTION",
    );
    await assert.rejects(
      db.query("UPDATE ops_support_messages SET body='changed'"),
      (e) => e.code === "ER_SIGNAL_EXCEPTION",
    );
    assert.ok(
      Number(
        (
          await db.execute(
            "SELECT COUNT(*) AS total FROM admin_activity_logs WHERE action LIKE 'Operations:%'",
          )
        )[0][0].total,
      ) >= 8,
    );
  },
);
