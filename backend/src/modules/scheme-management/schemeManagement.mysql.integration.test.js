import assert from "node:assert/strict";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, realpath } from "node:fs/promises";
import { test } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import mysql from "mysql2/promise";

const fkError = ({ code }) =>
  ["ER_NO_REFERENCED_ROW", "ER_NO_REFERENCED_ROW_2"].includes(code);
const immutable = { code: "ER_SIGNAL_EXCEPTION" };

test(
  "scheme management on the disposable MySQL upgrade fixture",
  {
    skip: process.env.SCHEME_MANAGEMENT_MYSQL_TEST !== "1",
  },
  async (t) => {
    assert.equal(process.env.DB_HOST, "127.0.0.1");
    assert.ok(["3307", "3318"].includes(process.env.DB_PORT));
    assert.equal(process.env.DB_NAME, "payteam_kyc");
    assert.equal(process.env.DB_USER, "scheme_v2_migrator");
    assert.ok(!process.env.DB_SSL_CA);
    const expectedDir = await realpath(process.env.CATALOGUE_TEST_DATADIR);
    assert.ok(process.env.CATALOGUE_TEST_SERVER_UUID);

    const connection = await mysql.createConnection({
      host: "127.0.0.1",
      port: Number(process.env.DB_PORT),
      database: "payteam_kyc",
      timezone: "Z",
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
    });
    t.after(() => connection.end());
    await connection.query("SET time_zone = '+00:00'");
    const [[server]] = await connection.query(`
    SELECT @@datadir AS datadir, @@server_uuid AS uuid, @@port AS port,
           @@bind_address AS bindAddress, DATABASE() AS db
  `);
    assert.equal(await realpath(server.datadir), expectedDir);
    assert.equal(server.uuid, process.env.CATALOGUE_TEST_SERVER_UUID);
    assert.equal(server.port, Number(process.env.DB_PORT));
    assert.equal(server.bindAddress, "127.0.0.1");
    assert.equal(server.db, "payteam_kyc");

    process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED = "true";
    process.env.JWT_SECRET = "scheme-integration-test-only-signing-secret";
    process.env.JWT_EXPIRES_IN = "1h";
    const { getAuthConfig, JWT_ISSUER, JWT_AUDIENCE } =
      await import("../../config/auth.js");
    const { default: pool } = await import("../../config/db.js");
    t.after(() => pool.end());
    const { default: model } = await import("./schemeManagement.model.js");
    // Exercise scheme configuration and publication without loading provider credentials or mounting payment routes.
    Object.assign(process.env, {
      NIXASOFT_PREMIUM_PG3_ENABLED: "true",
      NIXASOFT_PREMIUM_PG3_API_TOKEN: "isolated-fixture-token",
      NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.test",
      NIXASOFT_TIMEOUT_MS: "15000",
    });
    const readGateway = model.findPaymentGateway;
    t.mock.method(model, "findPaymentGateway", (db, code) =>
      code === "PREMIUM_PG_3"
        ? {
            code,
            endpoint: "premium-pg-3",
            enabled: 1,
            callbackAuthConfirmed: 1,
          }
        : readGateway(db, code),
    );
    const { default: router } = await import("../admin/admin.routes.js");
    const { default: previewRoutes } =
      await import("./pricingPreview.routes.js");
    const { notFound, errorHandler } =
      await import("../../middlewares/error.middleware.js");
    const app = express();
    app.use(express.json());
    app.use("/api/admin", router);
    app.use("/api/pricing", previewRoutes);
    app.use(notFound, errorHandler);
    const http = app.listen(0, "127.0.0.1");
    t.after(() => new Promise((resolve) => http.close(resolve)));
    await once(http, "listening");
    const actor = "30001";
    const customer = "30002";

    async function request(
      path,
      expectedStatus,
      {
        method = "GET",
        body,
        subject = actor,
        base = "/api/admin/schemes",
      } = {},
    ) {
      const headers = { "Content-Type": "application/json" };
      if (subject) {
        const token = jwt.sign({ ver: 0 }, getAuthConfig().secret, {
          subject,
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
          expiresIn: "1h",
        });
        headers.Authorization = `Bearer ${token}`;
      }
      const response = await fetch(
        `http://127.0.0.1:${http.address().port}${base}${path}`,
        {
          method,
          headers,
          body: JSON.stringify(body),
        },
      );
      const payload = await response.json();
      assert.equal(response.status, expectedStatus, payload.message);
      if (response.ok)
        assert.equal(response.headers.get("Cache-Control"), "no-store");
      return payload.data;
    }

    await t.test(
      "preserves existing scheme metadata, assignments and migration history",
      async () => {
        const { updatedBy, updatedAt, ...legacy } = await request("/25", 200);
        assert.deepEqual(legacy, {
          id: "25",
          code: "LEGACY-25",
          name: "Default-Scheme",
          description: null,
          status: 0,
          isDefault: 0,
          createdBy: null,
          createdAt: "2025-01-01T00:00:00.000Z",
        });
        const [[lastLifecycleChange]] = await connection.query(`
      SELECT CAST(e.administrator_id AS CHAR) AS actor, s.updated_at <= e.created_at AS recordedAfterUpdate
      FROM scheme_audit_events AS e JOIN schemes AS s ON s.id = e.scheme_id
      WHERE e.scheme_id = 25 AND e.action = 'SCHEME_DEACTIVATED' ORDER BY e.id DESC LIMIT 1
    `);
        // The fixture can be reused after the lifecycle tests have legitimately updated it.
        assert.equal(updatedBy, lastLifecycleChange?.actor ?? null);
        if (lastLifecycleChange) {
          assert.equal(lastLifecycleChange.recordedAfterUpdate, 1);
        } else {
          assert.equal(updatedAt, "2025-02-01T00:00:00.000Z");
        }
        const seeded = await request("/1", 200);
        assert.equal(seeded.code, "LEGACY-1");
        assert.equal(seeded.name, "Default Scheme");
        assert.equal(seeded.status, 1);
        assert.equal(seeded.isDefault, 1);
        const [[assignment]] = await connection.query(
          "SELECT CAST(scheme_id AS CHAR) AS schemeId FROM users WHERE id = 30002",
        );
        assert.equal(assignment.schemeId, "25");
        assert.deepEqual((await request("/25/versions", 200)).items, []);
        assert.ok(
          (await request("/1/versions", 200)).items.every(
            (version) => version.schemeId === "1",
          ),
        );
        const [history] = await connection.query(
          "SELECT migration, sha256 FROM schema_migrations ORDER BY migration",
        );
        assert.deepEqual(
          history.map(({ migration }) => migration),
          [
            "001_initial_schema.sql",
            "002_master_service_operator_catalogue.sql",
            "003_scheme_versions_and_audit.sql",
            "004_scheme_default.sql",
            "005_customer_scheme_assignments.sql",
            "006_scheme_operator_pricing.sql",
            "007_pricing_quotes.sql",
            "008_payment_and_wallet_ledger.sql",
            "009_scheme_add_money_pricing.sql",
            "010_scheme_service_identity.sql",
            "011_silver_pg5_endpoint.sql",
            "012_scheme_operator_commission_and_instant_charge.sql",
            "013_scheme_operator_coins.sql",
            "014_silver_pg5_checkout_operator.sql",
            "015_retire_pg5_checkout_operator.sql",
            "016_pg5_wallet_funding.sql",
          ],
        );
        for (const { migration, sha256 } of history) {
          const sql = await readFile(
            new URL(
              `../../../database/migrations/${migration}`,
              import.meta.url,
            ),
            "utf8",
          );
          assert.equal(
            sha256,
            createHash("sha256")
              .update(sql.replace(/\r\n/g, "\n"))
              .digest("hex"),
          );
        }
      },
    );

    let scheme;
    let firstDraft;
    let diamondId;
    let clone;
    const suffix = randomUUID().slice(0, 12).toUpperCase();
    const input = {
      code: `TEST-${suffix}`,
      name: `Scheme test ${suffix}`,
      description: "Initial",
    };

    await t.test(
      "creates inactive schemes with drafts, retrieves and updates metadata, and rejects duplicate codes",
      async () => {
        await request("", 401, { subject: null });
        await request("", 403, {
          method: "POST",
          subject: customer,
          body: input,
        });
        scheme = await request("", 201, { method: "POST", body: input });
        firstDraft = scheme.initialVersion;
        assert.equal(scheme.status, 0);
        assert.equal(scheme.createdBy, actor);
        assert.equal(firstDraft.versionNumber, 1);
        assert.equal(firstDraft.status, "draft");
        assert.equal(firstDraft.publishedAt, null);
        await request("", 409, {
          method: "POST",
          body: { ...input, name: "Different " + suffix },
        });
        await request("", 409, {
          method: "POST",
          body: { ...input, code: "OTHER-" + suffix },
        });
        assert.equal((await request("/" + scheme.id, 200)).code, input.code);
        assert.deepEqual(
          (await request("?limit=2", 200)).items.map(({ id }) => id),
          ["1", "25"],
        );
        const path = "/" + scheme.id;
        const updated = await request(path, 200, {
          method: "PATCH",
          body: { name: input.name + " revised", description: null },
        });
        assert.equal(updated.name, input.name + " revised");
        assert.equal(updated.description, null);
        assert.equal(updated.status, 0);
        assert.equal(updated.updatedBy, actor);
        await request(path, 400, { method: "PATCH", body: { code: "NEW" } });
        await request("/18446744073709551615", 404);
        await request("/18446744073709551616", 400);
        await request(`/25/versions/${firstDraft.id}`, 404);
      },
    );

    await t.test(
      "allocates sequential drafts concurrently and configures catalogue references",
      async () => {
        const path = `/${scheme.id}/versions`;
        const created = await Promise.all(
          Array.from({ length: 5 }, () =>
            request(path, 201, { method: "POST" }),
          ),
        );
        assert.deepEqual(
          created
            .map(({ versionNumber }) => versionNumber)
            .sort((a, b) => a - b),
          [2, 3, 4, 5, 6],
        );
        const list = await request(path + "?limit=3", 200);
        assert.deepEqual(
          list.items.map(({ versionNumber }) => versionNumber),
          [6, 5, 4],
        );
        assert.deepEqual(list.pagination, { limit: 3, offset: 0, total: 6 });
        assert.deepEqual(
          await request(`${path}/${firstDraft.id}`, 200),
          firstDraft,
        );
        const servicesPath = `${path}/${firstDraft.id}/services`;
        assert.deepEqual((await request(servicesPath, 200)).items, []);
        diamondId = (
          await request(`/${scheme.id}/service-options`, 200)
        ).items.find(({ name }) => name === "Diamond 4").id;
        const [[bbps]] = await connection.query(
          "SELECT CAST(id AS CHAR) AS id FROM services WHERE code = 'BBPS'",
        );
        await request(`${servicesPath}/${bbps.id}`, 409, {
          method: "PUT",
          body: { status: 1 },
        });
        await request(`${servicesPath}/18446744073709551615`, 404, {
          method: "PUT",
          body: { status: 0 },
        });
        await request(`${servicesPath}/${diamondId}`, 409, {
          method: "PUT",
          body: { status: 1 },
        });
        const linked = await request(`${servicesPath}/${diamondId}`, 200, {
          method: "PUT",
          body: { status: 0 },
        });
        assert.equal(linked.status, 0);
        await request(`${servicesPath}/${diamondId}`, 200, {
          method: "PUT",
          body: { status: 0 },
        });
      },
    );

    await t.test(
      "enforces duplicate and foreign-key constraints and freezes published and retired configurations",
      async () => {
        const addVersion =
          "INSERT INTO scheme_versions (scheme_id, version_number, created_by) VALUES (?, ?, ?)";
        const addService =
          "INSERT INTO scheme_services (scheme_version_id, service_id) VALUES (?, ?)";
        await assert.rejects(
          connection.execute(addVersion, [scheme.id, 1, actor]),
          { code: "ER_DUP_ENTRY" },
        );
        await assert.rejects(
          connection.execute(addVersion, ["999999", 1, actor]),
          fkError,
        );
        await assert.rejects(
          connection.execute(addService, [firstDraft.id, diamondId]),
          { code: "ER_DUP_ENTRY" },
        );
        await assert.rejects(
          connection.execute(addService, [firstDraft.id, "999999"]),
          fkError,
        );
        await assert.rejects(
          connection.execute(addService, ["999999", diamondId]),
          fkError,
        );
        await assert.rejects(
          connection.execute(
            "INSERT INTO scheme_audit_events (scheme_id, scheme_version_id, administrator_id, action) VALUES (25, ?, ?, 'TEST_INVALID')",
            [firstDraft.id, actor],
          ),
          fkError,
        );

        // Set up a legacy published fixture independently of the new pricing workflow.
        await connection.execute(
          "UPDATE scheme_services SET status = 1 WHERE scheme_version_id = ? AND service_id = ?",
          [firstDraft.id, diamondId],
        );
        await assert.rejects(
          connection.execute(
            "UPDATE scheme_versions SET status = 'published' WHERE id = ?",
            [firstDraft.id],
          ),
          { code: "ER_CHECK_CONSTRAINT_VIOLATED" },
        );
        await connection.execute(
          "UPDATE scheme_versions SET status = 'published', published_by = ?, published_at = NOW() WHERE id = ?",
          [actor, firstDraft.id],
        );
        const path = `/${scheme.id}/versions/${firstDraft.id}`;
        assert.equal((await request(path, 200)).status, "published");
        await request(`${path}/services/${diamondId}`, 409, {
          method: "PUT",
          body: { status: 0 },
        });
        await request(`${path}/publish`, 409, { method: "POST" });
        await assert.rejects(
          connection.execute(addService, [firstDraft.id, diamondId]),
          immutable,
        );
        await assert.rejects(
          connection.execute(
            "UPDATE scheme_services SET status = 0 WHERE scheme_version_id = ?",
            [firstDraft.id],
          ),
          immutable,
        );
        await assert.rejects(
          connection.execute(
            "DELETE FROM scheme_services WHERE scheme_version_id = ?",
            [firstDraft.id],
          ),
          immutable,
        );
        await assert.rejects(
          connection.execute(
            "UPDATE scheme_versions SET status = 'draft' WHERE id = ?",
            [firstDraft.id],
          ),
          immutable,
        );
        await assert.rejects(
          connection.execute("DELETE FROM scheme_versions WHERE id = ?", [
            firstDraft.id,
          ]),
          immutable,
        );

        clone = await request(`${path}/clone`, 201, { method: "POST" });
        assert.equal(clone.versionNumber, 7);
        assert.equal(clone.status, "draft");
        assert.equal(clone.publishedBy, null);
        const cloneLinks = (
          await request(`/${scheme.id}/versions/${clone.id}/services`, 200)
        ).items;
        assert.deepEqual(
          cloneLinks.map(({ serviceId, status }) => [serviceId, status]),
          [[diamondId, 1]],
        );
        await connection.execute(
          "UPDATE scheme_versions SET status = 'retired' WHERE id = ?",
          [firstDraft.id],
        );
        await assert.rejects(
          connection.execute(
            "UPDATE scheme_versions SET status = 'published' WHERE id = ?",
            [firstDraft.id],
          ),
          immutable,
        );
        await assert.rejects(
          connection.execute(
            "UPDATE scheme_services SET status = 0 WHERE scheme_version_id = ?",
            [firstDraft.id],
          ),
          immutable,
        );
      },
    );

    await t.test(
      "records append-only audit history and rolls back mutations when audit insertion fails",
      async (auditTest) => {
        const [events] = await connection.execute(
          `
      SELECT CAST(id AS CHAR) AS id, CAST(administrator_id AS CHAR) AS actor, action,
             previous_state AS previousState, new_state AS newState
      FROM scheme_audit_events WHERE scheme_id = ? ORDER BY scheme_audit_events.id
    `,
          [scheme.id],
        );
        assert.deepEqual(
          events.map(({ action }) => action),
          [
            "SCHEME_CREATED",
            "DRAFT_CREATED",
            "SCHEME_METADATA_UPDATED",
            ...Array(5).fill("DRAFT_CREATED"),
            "DRAFT_SERVICE_CONFIGURED",
            "DRAFT_CLONED",
          ],
        );
        assert.ok(events.every((event) => event.actor === actor));
        assert.deepEqual(events[2].previousState, {
          code: input.code,
          name: input.name,
          status: 0,
          description: "Initial",
        });
        assert.deepEqual(events[8].newState, {
          serviceId: diamondId,
          status: 0,
        });
        assert.equal(events[9].newState.sourceVersionId, firstDraft.id);
        await assert.rejects(
          connection.execute(
            "UPDATE scheme_audit_events SET action = 'EDITED' WHERE id = ?",
            [events[0].id],
          ),
          immutable,
        );
        await assert.rejects(
          connection.execute("DELETE FROM scheme_audit_events WHERE id = ?", [
            events[0].id,
          ]),
          immutable,
        );

        const appendAudit = model.appendAudit;
        auditTest.mock.method(model, "appendAudit", (conn, event) =>
          appendAudit(conn, { ...event, actor: "999999" }),
        );
        const versionPath = `/${scheme.id}/versions`;
        await request(versionPath, 503, { method: "POST" });
        await request(`/${scheme.id}`, 503, {
          method: "PATCH",
          body: { description: "Should roll back" },
        });
        await request(`${versionPath}/${clone.id}/services/${diamondId}`, 503, {
          method: "PUT",
          body: { status: 0 },
        });
        const failedCode = "FAILED-" + suffix;
        await request("", 503, {
          method: "POST",
          body: { code: failedCode, name: "Failed " + suffix },
        });
        assert.equal((await request(versionPath, 200)).pagination.total, 7);
        assert.equal((await request(`/${scheme.id}`, 200)).description, null);
        assert.equal(
          (await request(`${versionPath}/${clone.id}/services`, 200)).items[0]
            .status,
          1,
        );
        const [[failed]] = await connection.execute(
          "SELECT COUNT(*) AS total FROM schemes WHERE code = ?",
          [failedCode],
        );
        assert.equal(Number(failed.total), 0);
        const [[auditCount]] = await connection.execute(
          "SELECT COUNT(*) AS total FROM scheme_audit_events WHERE scheme_id = ?",
          [scheme.id],
        );
        assert.equal(Number(auditCount.total), events.length);
      },
    );

    await t.test(
      "falls back without reassigning, then restores an eligible assignment after reactivation",
      async () => {
        const resolutionPath = `/customers/${customer}/resolution`;
        const fallback = await request(resolutionPath, 200);
        assert.deepEqual(fallback, {
          userId: customer,
          assignedScheme: {
            id: "25",
            code: "LEGACY-25",
            name: "Default-Scheme",
            status: 0,
          },
          effectiveScheme: {
            id: "1",
            code: "LEGACY-1",
            name: "Default Scheme",
            status: 1,
          },
          source: "default",
        });
        await request(`/customers/${actor}/resolution`, 404);
        await request("/customers/0/resolution", 400);
        try {
          const active = await request("/25/activate", 200, { method: "POST" });
          assert.equal(active.status, 1);
          const resolution = await request(resolutionPath, 200);
          assert.equal(resolution.source, "assigned");
          assert.equal(resolution.assignedScheme.id, "25");
          assert.deepEqual(
            resolution.effectiveScheme,
            resolution.assignedScheme,
          );
          assert.deepEqual((await request("/25/versions", 200)).items, []);
        } finally {
          await request("/25/deactivate", 200, { method: "POST" });
        }
        assert.deepEqual(await request(resolutionPath, 200), fallback);
        const [[assignment]] = await connection.query(
          "SELECT CAST(scheme_id AS CHAR) AS id FROM users WHERE id = 30002",
        );
        assert.equal(assignment.id, "25");
        const [events] = await connection.query(
          "SELECT action FROM scheme_audit_events WHERE scheme_id = 25 ORDER BY id DESC LIMIT 2",
        );
        assert.deepEqual(
          events.map(({ action }) => action),
          ["SCHEME_DEACTIVATED", "SCHEME_ACTIVATED"],
        );
      },
    );

    await t.test(
      "atomically replaces the active default, constrains it in MySQL and uses it for registration",
      async (lifecycleTest) => {
        const { registerCustomer } = await import("../auth/auth.model.js");
        const first = await request("", 201, {
          method: "POST",
          body: { code: "LIFE-A-" + suffix, name: "Lifecycle A " + suffix },
        });
        const second = await request("", 201, {
          method: "POST",
          body: { code: "LIFE-B-" + suffix, name: "Lifecycle B " + suffix },
        });
        const setDefault = (id, expected = 200) =>
          request(`/${id}/default`, expected, { method: "PUT" });
        const setStatus = (id, action, expected = 200) =>
          request(`/${id}/${action}`, expected, { method: "POST" });
        const readDefault = async () => {
          const [rows] =
            await connection.query(`SELECT CAST(d.scheme_id AS CHAR) AS id, s.status
        FROM scheme_default AS d JOIN schemes AS s ON s.id = d.scheme_id`);
          assert.equal(rows.length, 1);
          assert.equal(rows[0].status, 1);
          return rows[0].id;
        };
        const referenced = ({ code }) =>
          ["ER_ROW_IS_REFERENCED", "ER_ROW_IS_REFERENCED_2"].includes(code);

        try {
          assert.equal(await readDefault(), "1");
          await setStatus("1", "deactivate", 409);
          await assert.rejects(
            connection.query("UPDATE schemes SET status = 0 WHERE id = 1"),
            referenced,
          );
          await setDefault(first.id, 409);
          await assert.rejects(
            connection.execute(
              "UPDATE scheme_default SET scheme_id = ? WHERE singleton_id = 1",
              [first.id],
            ),
            fkError,
          );
          await assert.rejects(
            connection.query(
              "INSERT INTO scheme_default (singleton_id, scheme_id) VALUES (2, 1)",
            ),
            { code: "ER_CHECK_CONSTRAINT_VIOLATED" },
          );
          await setStatus(first.id, "activate");
          await setStatus(second.id, "activate");

          const appendAudit = model.appendAudit;
          const audit = lifecycleTest.mock.method(
            model,
            "appendAudit",
            (conn, event) => appendAudit(conn, { ...event, actor: "999999" }),
          );
          try {
            await setDefault(first.id, 503);
            await setStatus(first.id, "deactivate", 503);
            assert.equal(await readDefault(), "1");
            assert.equal((await request(`/${first.id}`, 200)).status, 1);
          } finally {
            audit.mock.restore();
          }

          const switched = await setDefault(first.id);
          assert.equal(switched.isDefault, 1);
          await setDefault(first.id);
          assert.equal(await readDefault(), first.id);
          assert.equal((await request("/1", 200)).isDefault, 0);
          await setStatus(first.id, "deactivate", 409);
          const [[replacement]] = await connection.execute(
            `
        SELECT previous_state AS previousState, new_state AS newState
        FROM scheme_audit_events WHERE action = 'DEFAULT_SCHEME_REPLACED' AND scheme_id = ?
      `,
            [first.id],
          );
          assert.deepEqual(replacement.previousState, { schemeId: "1" });
          assert.deepEqual(replacement.newState, { schemeId: first.id });
          const [[{ total }]] = await connection.execute(
            `
        SELECT COUNT(*) AS total FROM scheme_audit_events WHERE action = 'DEFAULT_SCHEME_REPLACED' AND scheme_id = ?
      `,
            [first.id],
          );
          assert.equal(Number(total), 1);

          const registered = await registerCustomer({
            name: "Lifecycle Test Customer",
            email: `scheme-${suffix}@example.test`,
            mobile: "+91" + randomInt(6_000_000_000, 10_000_000_000),
            passwordHash: "unusable-test-hash",
          });
          const [[created]] = await connection.execute(
            `
        SELECT CAST(u.scheme_id AS CHAR) AS schemeId, w.user_id IS NOT NULL AS hasWallet, k.id IS NOT NULL AS hasKyc
        FROM users AS u LEFT JOIN user_wallets AS w ON w.user_id = u.id
        LEFT JOIN kyc_cases AS k ON k.user_id = u.id WHERE u.id = ?
      `,
            [registered.id],
          );
          assert.deepEqual(created, {
            schemeId: first.id,
            hasWallet: 1,
            hasKyc: 1,
          });
          const legacy = await request(
            `/customers/${customer}/resolution`,
            200,
          );
          assert.equal(legacy.assignedScheme.id, "25");
          assert.equal(legacy.effectiveScheme.id, first.id);

          await Promise.all([
            setDefault("1"),
            setDefault(first.id),
            setDefault(second.id),
          ]);
          assert.ok(["1", first.id, second.id].includes(await readDefault()));
          await setDefault(second.id);
          await setStatus(first.id, "deactivate");
          const after = await request(
            `/customers/${registered.id}/resolution`,
            200,
          );
          assert.equal(after.assignedScheme.id, first.id);
          assert.equal(after.effectiveScheme.id, second.id);
          assert.equal(after.source, "default");
        } finally {
          await setDefault("1");
          await setStatus(first.id, "deactivate");
          await setStatus(second.id, "deactivate");
        }
        assert.equal(await readDefault(), "1");
      },
    );

    await t.test(
      "validates assignment eligibility and exposes append-only history with resolver-backed fallback",
      async () => {
        const { registerCustomer } = await import("../auth/auth.model.js");
        const target = await request("", 201, {
          method: "POST",
          body: { code: "ASSIGN-" + suffix, name: "Assignment " + suffix },
        });
        const { id } = await registerCustomer({
          name: "Assignment Test Customer",
          email: `assignment-${suffix}@example.test`,
          mobile: "+91" + randomInt(6_000_000_000, 10_000_000_000),
          passwordHash: "unusable-test-hash",
        });
        const customerId = String(id);
        const path = `/customers/${id}`;
        const assign = (schemeId, status) =>
          request(path + "/assignment", status, {
            method: "PUT",
            body: { schemeId },
          });
        await request(path + "/assignment", 401, {
          method: "PUT",
          subject: null,
          body: { schemeId: target.id },
        });
        await request(path + "/assignment", 403, {
          method: "PUT",
          subject: customer,
          body: { schemeId: target.id },
        });
        await request(path + "/assignment-history", 403, { subject: customer });
        await request("/assignment-options", 403, { subject: customer });
        await request(`/customers/${actor}/assignment`, 404, {
          method: "PUT",
          body: { schemeId: "1" },
        });
        await assign("18446744073709551615", 404);
        await assign(target.id, 409);
        const before = await request("/assignment-options", 200);
        assert.ok(before.items.every(({ status }) => status === 1));
        assert.ok(!before.items.some((item) => item.id === target.id));
        await request(`/${target.id}/activate`, 200, { method: "POST" });
        assert.ok(
          (await request("/assignment-options", 200)).items.some(
            (item) => item.id === target.id,
          ),
        );

        const assigned = await assign(target.id, 200);
        assert.equal(assigned.changed, true);
        assert.equal(assigned.userId, customerId);
        assert.equal(assigned.assignedScheme.id, target.id);
        assert.deepEqual(assigned.assignedScheme, assigned.effectiveScheme);
        assert.equal((await assign(target.id, 200)).changed, false);
        const { items } = await request(path + "/assignment-history", 200);
        assert.equal(items.length, 1);
        const [history] = items;
        assert.deepEqual(
          [
            history.previousSchemeId,
            history.newSchemeId,
            history.administratorId,
          ],
          ["1", target.id, actor],
        );
        const [[stored]] = await connection.execute(
          "SELECT created_at AS createdAt FROM scheme_assignment_history WHERE id = ?",
          [history.id],
        );
        assert.equal(history.createdAt, stored.createdAt.toISOString());
        await assert.rejects(
          connection.execute(
            "UPDATE scheme_assignment_history SET new_scheme_id = 1 WHERE id = ?",
            [history.id],
          ),
          immutable,
        );
        await assert.rejects(
          connection.execute(
            "DELETE FROM scheme_assignment_history WHERE id = ?",
            [history.id],
          ),
          immutable,
        );
        const [[event]] = await connection.execute(
          `SELECT administrator_id AS actor, new_state AS state
      FROM scheme_audit_events WHERE scheme_id = ? AND action = 'CUSTOMER_SCHEME_ASSIGNED'`,
          [target.id],
        );
        assert.equal(String(event.actor), actor);
        assert.deepEqual(event.state, {
          customerIds: [customerId],
          schemeId: target.id,
        });

        await request(`/${target.id}/deactivate`, 200, { method: "POST" });
        const fallback = await request(path + "/resolution", 200);
        assert.equal(fallback.source, "default");
        assert.equal(fallback.assignedScheme.id, target.id);
        assert.equal(fallback.effectiveScheme.id, "1");
        await request(`/${target.id}/activate`, 200, { method: "POST" });
        assert.equal(
          (await request(path + "/resolution", 200)).effectiveScheme.id,
          target.id,
        );
        assert.deepEqual(
          (await request(path + "/assignment-history", 200)).items,
          items,
        );
        await request(`/${target.id}/deactivate`, 200, { method: "POST" });
      },
    );

    await t.test(
      "bulk assignments validate the whole batch and roll back assignments, history and audit together",
      async (bulkTest) => {
        const { registerCustomer } = await import("../auth/auth.model.js");
        const target = await request("", 201, {
          method: "POST",
          body: { code: "BULK-" + suffix, name: "Bulk " + suffix },
        });
        await request(`/${target.id}/activate`, 200, { method: "POST" });
        const ids = [];
        for (const index of [1, 2, 3]) {
          const { id } = await registerCustomer({
            name: "Bulk Test Customer",
            email: `bulk-${index}-${suffix}@example.test`,
            mobile: "+91" + randomInt(6_000_000_000, 10_000_000_000),
            passwordHash: "unusable-test-hash",
          });
          ids.push(String(id));
        }
        const [first, second, blocked] = ids;
        await connection.execute(
          "UPDATE users SET status = 'blocked' WHERE id = ?",
          [blocked],
        );
        const bulk = (customerIds, status, schemeId = target.id) =>
          request("/customers/assignments", status, {
            method: "PUT",
            body: { customerIds, schemeId },
          });
        const historyFor = async (id) =>
          (await request(`/customers/${id}/assignment-history`, 200)).items;
        const assertUnchanged = async () => {
          for (const id of ids) {
            assert.equal(
              (await request(`/customers/${id}/resolution`, 200)).assignedScheme
                .id,
              "1",
            );
            assert.deepEqual(await historyFor(id), []);
          }
          const [[{ total }]] = await connection.execute(
            "SELECT COUNT(*) AS total FROM scheme_audit_events WHERE scheme_id = ? AND action = 'CUSTOMER_SCHEMES_ASSIGNED'",
            [target.id],
          );
          assert.equal(Number(total), 0);
        };

        await bulk([first, first], 400);
        await bulk([first, actor], 404);
        await bulk([first, "18446744073709551615"], 404);
        await bulk([first, blocked], 409);
        await assertUnchanged();

        const saveAssignments = model.saveAssignments;
        const historyFailure = bulkTest.mock.method(
          model,
          "saveAssignments",
          (conn, rows, schemeId) =>
            saveAssignments(conn, rows, schemeId, "18446744073709551615"),
        );
        await bulk([first, second], 503);
        historyFailure.mock.restore();
        await assertUnchanged();

        const appendAudit = model.appendAudit;
        const auditFailure = bulkTest.mock.method(
          model,
          "appendAudit",
          (conn, event) => appendAudit(conn, { ...event, actor: "999999" }),
        );
        await bulk([first, second], 503);
        auditFailure.mock.restore();
        await assertUnchanged();

        const batch = await bulk([second, first], 200);
        assert.deepEqual(batch, {
          schemeId: target.id,
          requestedCount: 2,
          changedCount: 2,
        });
        assert.equal((await bulk([first, second], 200)).changedCount, 0);
        for (const id of [first, second]) {
          const [entry] = await historyFor(id);
          assert.equal(entry.previousSchemeId, "1");
          assert.equal(entry.newSchemeId, target.id);
          assert.equal(entry.administratorId, actor);
        }
        assert.deepEqual(await historyFor(blocked), []);

        const concurrent = await Promise.all([
          bulk([first, second], 200, "1"),
          bulk([second, first], 200, target.id),
        ]);
        assert.equal(concurrent[0].changedCount, 2);
        assert.ok([0, 2].includes(concurrent[1].changedCount));
        const [firstHistory, secondHistory] = await Promise.all([
          historyFor(first),
          historyFor(second),
        ]);
        assert.deepEqual(
          firstHistory.map(({ newSchemeId }) => newSchemeId),
          secondHistory.map(({ newSchemeId }) => newSchemeId),
        );
        assert.equal(
          firstHistory.length,
          concurrent[1].changedCount === 2 ? 3 : 2,
        );
        assert.equal(
          (await request(`/customers/${first}/assignment-history?limit=1`, 200))
            .pagination.total,
          firstHistory.length,
        );
        await request(`/${target.id}/deactivate`, 200, { method: "POST" });
      },
    );

    await t.test(
      "persists operator rules, fails closed on missing or inactive pricing, and freezes published configurations",
      async (pricingTest) => {
        const scheme = await request("", 201, {
          method: "POST",
          body: { code: "PRICE-" + suffix, name: "Pricing " + suffix },
        });
        const path = `/${scheme.id}/versions/${scheme.initialVersion.id}`;
        const identityPath = `/${scheme.id}/services`;
        assert.deepEqual((await request(identityPath, 200)).items, []);
        assert.ok(
          (await request(`?search=${scheme.id}&limit=100`, 200)).items.some(
            (item) => item.id === scheme.id,
          ),
        );
        assert.equal(
          (await request(`?search=Pricing%20${suffix}&status=inactive`, 200))
            .items[0].id,
          scheme.id,
        );
        const additions = await Promise.all(
          Array.from({ length: 4 }, () =>
            request(identityPath, 200, {
              method: "POST",
              body: { serviceId: diamondId },
            }),
          ),
        );
        const [diamond] = additions;
        assert.match(diamond.uuid, /^[0-9a-f-]{36}$/);
        assert.ok(additions.every(({ uuid }) => uuid === diamond.uuid));
        const detailPath = identityPath + "/" + diamond.uuid;
        assert.equal((await request(detailPath, 200)).status, 0);
        assert.equal((await request(identityPath, 200)).items.length, 1);
        await request(detailPath, 403, { subject: customer });
        await request(`/25/services/${diamond.uuid}`, 404);
        await request(`${path}/services/${diamond.uuid}`, 409, {
          method: "PUT",
          body: { status: 1 },
        });
        const servicePath = `${path}/services/${diamond.serviceId}`;
        const opsPath = servicePath + "/operators";
        const operators = (await request(opsPath, 200)).filter(
          (operator) => operator.approved,
        );
        assert.deepEqual(
          operators.map(({ code }) => code),
          ["MASTERCARD", "RUPAY", "VISA", "UPI"],
        );
        assert.ok(
          operators.every(
            ({ pricing, approved }) => pricing === null && approved,
          ),
        );
        await request(path + "/publish", 409, { method: "POST" });
        await request(servicePath, 409, { method: "PUT", body: { status: 1 } });
        await request(path + "/publish", 409, { method: "POST" });
        const pricePath = opsPath + "/" + operators[0].id + "/pricing";
        const storedPricing = async (apiPath) =>
          (await request(apiPath, 200)).find(
            (operator) => operator.id === operators[0].id,
          )?.pricing;
        const rules = {
          charge: { type: "flat", value: "1.20" },
          cashback: { type: "disabled" },
          commission: { type: "disabled" },
          instantCharge: { type: "flat", value: "0.50" },
          coinsMultiplier: "0.5",
        };
        const normalizedRules = { ...rules, coinsMultiplier: "0.5000" };
        await request(pricePath, 400, {
          method: "PUT",
          body: { charge: rules.charge },
        });
        await request(pricePath, 403, {
          method: "PUT",
          body: rules,
          subject: customer,
        });
        await request(pricePath, 400, {
          method: "PUT",
          body: { ...rules, commission: { type: "percentage", value: "2" } },
        });
        await request(pricePath, 409, {
          method: "PUT",
          body: { ...rules, cashback: { type: "flat", value: "1" } },
        });
        assert.deepEqual(
          await request(pricePath, 200, { method: "PUT", body: rules }),
          normalizedRules,
        );
        assert.deepEqual(await storedPricing(opsPath), normalizedRules);
        await request(path + "/publish", 409, { method: "POST" });
        for (const { id } of operators.slice(1)) {
          await request(opsPath + "/" + id + "/pricing", 200, {
            method: "PUT",
            body: {
              charge: { type: "percentage", value: "0.125" },
              cashback: { type: "disabled" },
              commission: { type: "disabled" },
              instantCharge: null,
              coinsMultiplier: "0",
            },
          });
        }
        await request(servicePath, 200, { method: "PUT", body: { status: 1 } });

        // Use an inactive service outside the catalogue suite's verified Diamond 4 / BBPS fixtures.
        const [[inactive]] = await connection.query(
          "SELECT CAST(id AS CHAR) AS id FROM services WHERE code = 'DTH'",
        );
        const upi = operators.find(({ code }) => code === "UPI");
        const inactivePath = `${path}/services/${inactive.id}`;
        await request(inactivePath, 200, {
          method: "PUT",
          body: { status: 0 },
        });
        await connection.execute(
          "INSERT INTO service_operators (service_id, operator_id, status) VALUES (?, ?, 0)",
          [inactive.id, upi.id],
        );
        try {
          const [mapping] = await request(inactivePath + "/operators", 200);
          assert.equal(mapping.approved, false);
          await request(
            inactivePath + "/operators/" + upi.id + "/pricing",
            409,
            { method: "PUT", body: rules },
          );
        } finally {
          await connection.execute(
            "DELETE FROM service_operators WHERE service_id = ? AND operator_id = ?",
            [inactive.id, upi.id],
          );
        }

        const published = await request(path + "/publish", 200, {
          method: "POST",
        });
        assert.equal(published.status, "published");
        await request(pricePath, 409, { method: "PUT", body: rules });
        const keys = [published.id, diamond.serviceId, operators[0].id];
        await assert.rejects(
          connection.execute(
            `
      UPDATE scheme_operator_pricing SET charge = JSON_OBJECT('type', 'disabled')
      WHERE scheme_version_id = ? AND service_id = ? AND operator_id = ?`,
            keys,
          ),
          immutable,
        );
        await assert.rejects(
          connection.execute(
            `
      DELETE FROM scheme_operator_pricing WHERE scheme_version_id = ? AND service_id = ? AND operator_id = ?`,
            keys,
          ),
          immutable,
        );
        await assert.rejects(
          connection.execute(
            `
      INSERT INTO scheme_operator_pricing (scheme_version_id, service_id, operator_id, charge, cashback)
      VALUES (?, ?, ?, JSON_OBJECT(), JSON_OBJECT())`,
            keys,
          ),
          immutable,
        );

        const clone = await request(path + "/clone", 201, { method: "POST" });
        const clonePath = `/${scheme.id}/versions/${clone.id}`;
        const cloneOperators = `${clonePath}/services/${diamond.serviceId}/operators`;
        assert.deepEqual(await storedPricing(cloneOperators), rules);
        const appendAudit = model.appendAudit;
        const failure = pricingTest.mock.method(
          model,
          "appendAudit",
          (conn, event) => appendAudit(conn, { ...event, actor: "999999" }),
        );
        await request(clonePath + "/publish", 503, { method: "POST" });
        failure.mock.restore();
        assert.equal((await request(path, 200)).status, "published");
        assert.equal((await request(clonePath, 200)).status, "draft");
        await request(clonePath + "/publish", 200, { method: "POST" });
        assert.equal((await request(path, 200)).status, "retired");
        assert.deepEqual(await storedPricing(opsPath), rules);
        const [[audit]] = await connection.execute(
          `SELECT new_state AS state FROM scheme_audit_events
      WHERE scheme_id = ? AND scheme_version_id = ? AND action = 'SCHEME_PRICING_PUBLISHED'`,
          [scheme.id, clone.id],
        );
        assert.deepEqual(audit.state.retiredVersionIds, [published.id]);
        const deactivate = await request(detailPath + "/draft", 200, {
          method: "POST",
        });
        const deactivatePath = `/${scheme.id}/versions/${deactivate.id}`;
        await request(`${deactivatePath}/services/${diamond.uuid}`, 200, {
          method: "PUT",
          body: { status: 0 },
        });
        assert.equal((await request(detailPath, 200)).publishedStatus, 1);
        await request(deactivatePath + "/publish", 200, { method: "POST" });
        assert.equal((await request(detailPath, 200)).publishedStatus, 0);
        const reactivate = await request(detailPath + "/draft", 200, {
          method: "POST",
        });
        const reactivatePath = `/${scheme.id}/versions/${reactivate.id}`;
        await request(`${reactivatePath}/services/${diamond.uuid}`, 200, {
          method: "PUT",
          body: { status: 1 },
        });
        await request(reactivatePath + "/publish", 200, { method: "POST" });
        const restored = await request(detailPath, 200);
        assert.equal(restored.uuid, diamond.uuid);
        assert.equal(restored.publishedStatus, 1);
        assert.deepEqual(
          restored.operators.find((operator) => operator.id === operators[0].id)
            ?.pricing,
          rules,
        );
        const otherScheme = await request("", 201, {
          method: "POST",
          body: {
            code: "OTHER-PRICE-" + suffix,
            name: "Independent Pricing " + suffix,
          },
        });
        const otherPath = `/${otherScheme.id}/services`;
        const independent = await request(otherPath, 200, {
          method: "POST",
          body: { serviceId: diamondId },
        });
        assert.notEqual(independent.uuid, diamond.uuid);
        assert.ok(
          (
            await request(`${otherPath}/${independent.uuid}`, 200)
          ).operators.every(({ pricing }) => pricing === null),
        );
      },
    );

    await t.test(
      "resolves published fallback pricing and preserves owned quotes across publication, acceptance and expiry",
      async () => {
        const scheme = await request("", 201, {
          method: "POST",
          body: { code: "QUOTE-" + suffix, name: "Quote Pricing " + suffix },
        });
        const versionPath = `/${scheme.id}/versions/${scheme.initialVersion.id}`;
        const diamond = await request(`/${scheme.id}/services`, 200, {
          method: "POST",
          body: { serviceId: diamondId },
        });
        const servicePath = versionPath + "/services/" + diamond.serviceId;
        const operators = (
          await request(servicePath + "/operators", 200)
        ).filter((operator) => operator.approved);
        const operator = operators[0];
        const inputs = {
          serviceId: diamond.serviceId,
          operatorId: operator.id,
          amount: "100.01",
        };
        const rules = {
          charge: {
            type: "slab",
            minimum: "1",
            maximum: "7",
            slabs: [
              { upTo: "100", type: "flat", value: "0.25" },
              { upTo: null, type: "percentage", value: "20" },
            ],
          },
          cashback: { type: "percentage", value: "0.5" },
          commission: { type: "disabled" },
          instantCharge: { type: "flat", value: "1.25" },
          coinsMultiplier: "0.5",
        };
        const disabled = { type: "disabled" };
        const pricing = (path, status, options = {}) =>
          request(path, status, {
            base: "/api/pricing",
            subject: customer,
            ...options,
          });
        const postQuote = (status, body = inputs, subject = customer) =>
          pricing("/quotes", status, { method: "POST", body, subject });
        const simulate = (status, body = inputs, subject = actor) =>
          request("/pricing/preview", status, {
            method: "POST",
            body: { customerId: customer, ...body },
            subject,
          });
        const changeDefault = (id) =>
          request(`/${id}/default`, 200, { method: "PUT" });
        await request(`/${scheme.id}/activate`, 200, { method: "POST" });
        await changeDefault(scheme.id);

        try {
          await simulate(403, inputs, customer);
          await postQuote(401, inputs, null);
          await postQuote(400, { ...inputs, customerId: "1" });
          await postQuote(400, { ...inputs, amount: "0" });
          await simulate(409);
          await postQuote(409);
          for (const item of operators) {
            await request(`${servicePath}/operators/${item.id}/pricing`, 200, {
              method: "PUT",
              body: {
                charge: item.id === operator.id ? rules.charge : disabled,
                cashback: disabled,
                commission:
                  item.id === operator.id ? rules.commission : disabled,
                instantCharge:
                  item.id === operator.id ? rules.instantCharge : null,
                coinsMultiplier:
                  item.id === operator.id ? rules.coinsMultiplier : "0",
              },
            });
          }
          await request(servicePath, 200, {
            method: "PUT",
            body: { status: 1 },
          });
          // Seed historical cashback directly on the isolated fixture. Neither admin write path can introduce it.
          await connection.execute(
            "UPDATE scheme_operator_pricing SET cashback = ? WHERE scheme_version_id = ? AND service_id = ? AND operator_id = ?",
            [
              JSON.stringify({ type: "percentage", value: "0.5000" }),
              scheme.initialVersion.id,
              diamond.serviceId,
              operator.id,
            ],
          );
          const blocked = await request(
            versionPath + "/publication-review",
            200,
          );
          assert.equal(blocked.token, undefined);
          assert.deepEqual(
            blocked.cashbackTransitions.map((row) => row.operatorId),
            [operator.id],
          );
          await request(versionPath + "/publish", 409, { method: "POST" });
          await connection.execute(
            "UPDATE scheme_versions SET status='published', published_by=?, published_at=NOW() WHERE id=?",
            [actor, scheme.initialVersion.id],
          );
          const published = await request(versionPath, 200);
          await simulate(409, {
            ...inputs,
            operatorId: "18446744073709551615",
          });
          await simulate(409, { ...inputs, serviceId: "18446744073709551615" });
          await connection.execute(
            "UPDATE operators SET status = 0, updated_at = updated_at WHERE id = ?",
            [operator.id],
          );
          try {
            await simulate(409);
            await postQuote(409);
          } finally {
            await connection.execute(
              "UPDATE operators SET status = 1, updated_at = updated_at WHERE id = ?",
              [operator.id],
            );
          }
          const preview = await simulate(200);
          assert.equal(preview.source, "default");
          assert.equal(preview.scheme.id, scheme.id);
          assert.equal(preview.version.id, published.id);
          assert.equal(preview.chargePaise, "700");
          assert.equal(preview.commissionPaise, "0");
          assert.equal(preview.instantChargePaise, "125");
          assert.equal(preview.cashbackPaise, "50");
          assert.equal(preview.coinsEarned, "50.005000");
          assert.equal(preview.payablePaise, "10701");
          assert.equal(
            (await simulate(200, { ...inputs, amount: "100" })).chargePaise,
            "100",
          );
          const ownPreview = await pricing("/preview", 200, {
            method: "POST",
            body: inputs,
          });
          assert.equal(ownPreview.chargePaise, preview.chargePaise);
          assert.equal(ownPreview.payablePaise, preview.payablePaise);
          assert.equal(ownPreview.coinsEarned, "50.005000");
          assert.equal(ownPreview.commissionPaise, undefined);
          assert.equal(ownPreview.instantChargePaise, undefined);
          const quote = await postQuote(201);
          assert.deepEqual(quote.snapshot, ownPreview);
          assert.equal(quote.status, "open");
          assert.equal(
            Date.parse(quote.expiresAt) - Date.parse(quote.createdAt),
            300_000,
          );
          await pricing("/quotes/" + quote.id, 404, { subject: actor });
          await pricing("/quotes/" + quote.id + "/accept", 404, {
            method: "POST",
            subject: actor,
          });
          await pricing("/quotes/" + quote.id + "/accept", 400, {
            method: "POST",
            body: { amount: "1" },
          });

          const clone = await request(versionPath + "/clone", 201, {
            method: "POST",
          });
          const nextVersion = `/${scheme.id}/versions/${clone.id}`;
          await request(
            `${nextVersion}/services/${diamond.serviceId}/operators/${operator.id}/pricing`,
            409,
            {
              method: "PUT",
              body: {
                charge: { type: "flat", value: "2" },
                cashback: disabled,
                commission: rules.commission,
                instantCharge: rules.instantCharge,
                coinsMultiplier: rules.coinsMultiplier,
              },
            },
          );
          assert.equal((await simulate(200)).version.id, published.id);
          await request(nextVersion + "/publish", 409, { method: "POST" });
          await connection.execute(
            "UPDATE scheme_operator_pricing SET charge = ?, cashback = ? WHERE scheme_version_id = ? AND service_id = ? AND operator_id = ?",
            [
              JSON.stringify({ type: "flat", value: "2.00" }),
              JSON.stringify(disabled),
              clone.id,
              diamond.serviceId,
              operator.id,
            ],
          );
          await connection.execute(
            "UPDATE scheme_versions SET status='retired' WHERE id=?",
            [published.id],
          );
          await connection.execute(
            "UPDATE scheme_versions SET status='published', published_by=?, published_at=NOW() WHERE id=?",
            [actor, clone.id],
          );
          const newer = await postQuote(201);
          assert.equal(newer.snapshot.version.id, clone.id);
          assert.equal(newer.snapshot.chargePaise, "200");
          assert.equal(newer.snapshot.commissionPaise, undefined);
          assert.equal(newer.snapshot.coinsEarned, "50.005000");
          assert.equal(newer.snapshot.cashbackPaise, "0");

          const acceptPath = "/quotes/" + quote.id + "/accept";
          const accepted = await Promise.all([
            pricing(acceptPath, 200, { method: "POST" }),
            pricing(acceptPath, 200, { method: "POST" }),
          ]);
          assert.deepEqual(accepted[0], accepted[1]);
          assert.equal(accepted[0].status, "accepted");
          assert.deepEqual(accepted[0].snapshot, preview);
          assert.deepEqual(
            await pricing("/quotes/" + quote.id, 200),
            accepted[0],
          );
          await assert.rejects(
            connection.execute(
              "UPDATE pricing_quotes SET snapshot = JSON_OBJECT() WHERE id = ?",
              [quote.id],
            ),
            immutable,
          );
          await assert.rejects(
            connection.execute("DELETE FROM pricing_quotes WHERE id = ?", [
              quote.id,
            ]),
            immutable,
          );
          await assert.rejects(
            connection.execute(
              "DELETE FROM pricing_quote_acceptances WHERE quote_id = ?",
              [quote.id],
            ),
            immutable,
          );
          await assert.rejects(
            connection.execute(
              "UPDATE pricing_quote_acceptances SET accepted_at = UTC_TIMESTAMP(3) WHERE quote_id = ?",
              [quote.id],
            ),
            immutable,
          );

          const expiredId = randomUUID();
          await connection.execute(
            `
        INSERT INTO pricing_quotes (id, customer_id, scheme_id, scheme_version_id, service_id, operator_id, snapshot, created_at, expires_at)
        SELECT ?, customer_id, scheme_id, scheme_version_id, service_id, operator_id, snapshot,
          UTC_TIMESTAMP(3) - INTERVAL 2 MINUTE, UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE
        FROM pricing_quotes WHERE id = ?
      `,
            [expiredId, quote.id],
          );
          assert.equal(
            (await pricing("/quotes/" + expiredId, 200)).status,
            "expired",
          );
          await pricing("/quotes/" + expiredId + "/accept", 410, {
            method: "POST",
          });
          await assert.rejects(
            connection.execute(
              "INSERT INTO pricing_quote_acceptances (quote_id, accepted_at) VALUES (?, UTC_TIMESTAMP(3))",
              [expiredId],
            ),
            immutable,
          );

          await changeDefault("1");
          assert.equal(
            (await pricing("/quotes/" + quote.id, 200)).snapshot.scheme.id,
            scheme.id,
          );
          await simulate(409);
        } finally {
          await changeDefault("1");
          await request(`/${scheme.id}/deactivate`, 200, { method: "POST" });
        }
      },
    );
    await t.test(
      "saves B2C drafts atomically and publishes only the reviewed scheme version",
      async (workspaceTest) => {
        const { id } = await request("", 201, {
          method: "POST",
          body: { name: "B2C " + suffix },
        });
        const identity = await request(`/${id}/services`, 200, {
          method: "POST",
          body: { serviceId: diamondId },
        });
        const route = `/${id}/services/${identity.uuid}`;
        const draft = route + "/pricing-draft";
        const workspace = await request(route, 200);
        const version = `/${id}/versions/${workspace.version.id}`;
        const cashback = { type: "disabled" };
        const rows = workspace.operators
          .filter((operator) => operator.approved)
          .map(({ id: operatorId }, index) => ({
            operatorId,
            charge:
              index === 0
                ? {
                    type: "slab",
                    slabs: [
                      { upTo: "100", type: "flat", value: "1" },
                      { upTo: null, type: "percentage", value: "1" },
                    ],
                  }
                : { type: "flat", value: "2" },
            cashback,
            commission: { type: "disabled" },
            instantCharge:
              index === 0 ? { type: "percentage", value: "0.5" } : null,
            coinsMultiplier: index === 0 ? "0.5" : "0",
          }));
        const save = (revision, rows, expected, options) =>
          request(draft, expected, {
            method: "PUT",
            body: { revision, rows, ...options },
          });
        await request(draft, 403, {
          method: "PUT",
          subject: customer,
          body: { revision: workspace.revision, rows },
        });
        await request(`/${id}/services/invalid/pricing-draft`, 400, {
          method: "PUT",
          body: { revision: workspace.revision, rows },
        });
        await save(workspace.revision, [rows[0], rows[0]], 400);
        await save(
          workspace.revision,
          [rows[0], { ...rows[1], charge: { type: "flat", value: "-1" } }],
          400,
        );

        const original = model.appendAudit;
        let count = 0;
        const audit = workspaceTest.mock.method(
          model,
          "appendAudit",
          async (db, event) => {
            if (
              event.action === "DRAFT_OPERATOR_PRICING_CONFIGURED" &&
              ++count === 2
            )
              throw new Error("Isolated audit failure");
            return original(db, event);
          },
        );
        try {
          await save(workspace.revision, rows, 503);
        } finally {
          audit.mock.restore();
        }
        assert.ok(
          (await request(route, 200)).operators.every(
            (operator) => !operator.pricing,
          ),
        );

        const saved = await save(workspace.revision, rows, 200);
        assert.equal(saved.version.status, "draft");
        assert.equal(saved.publishedStatus, null);
        assert.deepEqual(
          saved.operators.find((operator) => operator.id === rows[0].operatorId)
            .pricing.commission,
          { type: "disabled" },
        );
        assert.deepEqual(
          saved.operators.find((operator) => operator.id === rows[0].operatorId)
            .pricing.instantCharge,
          { type: "percentage", value: "0.5000" },
        );
        assert.equal(
          saved.operators.find((operator) => operator.id === rows[0].operatorId)
            .pricing.coinsMultiplier,
          "0.5000",
        );
        const replayed = await save(workspace.revision, rows, 200);
        assert.equal(replayed.revision, saved.revision);
        const alternatives = ["3", "4"].map((value) => ({
          ...rows[1],
          charge: { type: "flat", value },
        }));
        const contested = await Promise.allSettled(
          alternatives.map((row) => save(saved.revision, [row], 200)),
        );
        assert.equal(
          contested.filter((result) => result.status === "fulfilled").length,
          1,
        );
        assert.match(
          contested.find((result) => result.status === "rejected").reason
            .message,
          /scheme changed/i,
        );

        const ready = await request(route, 200);
        await save(ready.revision, [], 200, { status: 1 });
        const [[inactive]] = await connection.query(
          "SELECT CAST(id AS CHAR) AS id FROM services WHERE code = 'DTH'",
        );
        await request(`${version}/services/${inactive.id}`, 200, {
          method: "PUT",
          body: { status: 0 },
        });
        const review = await request(version + "/publication-review", 200);
        assert.deepEqual(
          new Set(review.changes.map((change) => change.serviceName)),
          new Set(["Diamond 4", "DTH"]),
        );
        assert.equal(
          review.changes.find((change) => change.serviceName === "Diamond 4")
            .changes.length,
          rows.length + 1,
        );
        const commissionReview = review.changes
          .find((change) => change.serviceName === "Diamond 4")
          .changes.find((change) => change.operatorId === rows[0].operatorId);
        assert.deepEqual(commissionReview.to.commission, { type: "disabled" });
        assert.deepEqual(commissionReview.to.instantCharge, {
          type: "percentage",
          value: "0.5000",
        });
        assert.equal(commissionReview.to.coinsMultiplier, "0.5000");
        assert.match(review.token, /^[a-f0-9]{64}$/);
        const afterReview = await request(route, 200);
        const different = { ...rows[2], charge: { type: "flat", value: "7" } };
        await save(afterReview.revision, [different], 200);
        await request(version + "/publish", 409, {
          method: "POST",
          body: { reviewToken: review.token },
        });
        const last = await request(version + "/publication-review", 200);
        const publish = () =>
          request(version + "/publish", 200, {
            method: "POST",
            body: { reviewToken: last.token },
          });
        const publications = await Promise.all([publish(), publish()]);
        assert.ok(
          publications.every((version) => version.status === "published"),
        );
        const [[events]] = await connection.execute(
          "SELECT COUNT(*) AS total FROM scheme_audit_events WHERE scheme_version_id = ? AND action = 'SCHEME_PRICING_PUBLISHED'",
          [workspace.version.id],
        );
        assert.equal(Number(events.total), 1);
        const published = await request(route, 200);
        const cloned = await save(
          published.revision,
          [{ ...rows[2], charge: { type: "flat", value: "8" } }],
          200,
        );
        assert.equal(cloned.version.status, "draft");
        const historical = await request(
          route + "?version=" + workspace.version.id,
          200,
        );
        assert.equal(
          historical.operators.find(
            (operator) => operator.id === rows[2].operatorId,
          ).pricing.charge.value,
          "7.00",
        );
        assert.deepEqual(
          historical.operators.find(
            (operator) => operator.id === rows[2].operatorId,
          ).pricing.commission,
          { type: "disabled" },
        );
        assert.equal(
          historical.operators.find(
            (operator) => operator.id === rows[2].operatorId,
          ).pricing.instantCharge,
          null,
        );
        assert.equal(
          historical.operators.find(
            (operator) => operator.id === rows[0].operatorId,
          ).pricing.coinsMultiplier,
          "0.5000",
        );
        const domains = workspaceTest.mock.method(
          model,
          "listPublicationDomains",
          async () => [{ status: "draft", addMoney: 1 }],
        );
        try {
          await save(
            cloned.revision,
            [{ ...rows[2], charge: { type: "flat", value: "9" } }],
            409,
          );
        } finally {
          domains.mock.restore();
        }
        assert.equal((await request(route, 200)).revision, cloned.revision);
      },
    );

    await t.test(
      "creates and links operators atomically, reuses their identity, and saves inactive pricing without limits",
      async (operatorTest) => {
        const name = "Catalogue Operator " + suffix;
        const serviceIds = [];
        for (const label of ["Shared", "Separate"]) {
          const [fixtureService] = await connection.execute(
            "INSERT INTO services (code, name, status) VALUES (?, ?, 1)",
            [
              `OP_${label}_${suffix}`,
              `Operator Catalogue Test ${label} ${suffix}`,
            ],
          );
          serviceIds.push(String(fixtureService.insertId));
        }
        const [serviceId, secondServiceId] = serviceIds;
        const workspaces = await Promise.all(
          ["Alpha", "Beta", "Gamma"].map(async (label, index) => {
            const { id } = await request("", 201, {
              method: "POST",
              body: { name: `Operator ${label} ${suffix}` },
            });
            const uuid = randomUUID();
            await connection.execute(
              "INSERT INTO scheme_service_identities (uuid, scheme_id, service_id, created_by) VALUES (?, ?, ?, ?)",
              [uuid, id, index < 2 ? serviceId : secondServiceId, actor],
            );
            return `/${id}/services/${uuid}`;
          }),
        );
        const [route] = workspaces;
        const add = (path, body, expected, subject) =>
          request(path + "/operators", expected, {
            method: "POST",
            body,
            subject,
          });
        await add(route, { name }, 401, null);
        await add(route, { name }, 403, customer);
        await add(route, { name: " " }, 400);
        await add(route, { name, operatorType: "PAYMENT_METHOD" }, 400);
        await add(route, { name: "x".repeat(65) }, 400);
        const original = model.appendAudit;
        const audit = operatorTest.mock.method(
          model,
          "appendAudit",
          async (db, event) => {
            if (event.action === "SERVICE_OPERATOR_LINKED")
              throw new Error("Isolated operator audit failure");
            return original(db, event);
          },
        );
        try {
          await add(route, { name }, 503);
          assert.deepEqual((await request(route, 200)).operators, []);
          assert.equal(
            (
              await connection.execute(
                "SELECT id FROM operators WHERE name = ?",
                [name],
              )
            )[0].length,
            0,
          );
        } finally {
          audit.mock.restore();
        }
        const results = await Promise.all(
          workspaces.map((path, index) =>
            add(
              path,
              {
                name:
                  index === 2
                    ? name.replace("Operator", "Opérator")
                    : " " + name.toLowerCase().replaceAll(" ", "  "),
              },
              200,
            ),
          ),
        );
        const { operatorId } = results[0];
        assert.ok(results.every((result) => result.operatorId === operatorId));
        assert.equal(results.filter((result) => result.added).length, 2);
        assert.equal((await add(route, { name }, 200)).added, false);
        const workspace = await request(route, 200);
        const added = workspace.operators.find(
          (operator) => operator.id === operatorId,
        );
        assert.deepEqual(
          [added.approved, added.configurable, added.pricing],
          [false, true, null],
        );
        const row = {
          operatorId,
          charge: { type: "flat", value: "0" },
          commission: { type: "disabled" },
          instantCharge: null,
          coinsMultiplier: "1.25",
        };
        await request(route + "/pricing-draft", 200, {
          method: "PUT",
          body: { revision: workspace.revision, rows: [row] },
        });
        const refreshed = await request(route, 200);
        assert.deepEqual(
          refreshed.operators.find((operator) => operator.id === operatorId)
            .pricing.charge,
          { type: "flat", value: "0.00" },
        );
        assert.deepEqual(
          refreshed.operators.find((operator) => operator.id === operatorId)
            .pricing.commission,
          { type: "disabled" },
        );
        assert.equal(
          refreshed.operators.find((operator) => operator.id === operatorId)
            .pricing.instantCharge,
          null,
        );
        assert.equal(
          refreshed.operators.find((operator) => operator.id === operatorId)
            .pricing.coinsMultiplier,
          "1.2500",
        );
        assert.equal(
          (await request(workspaces[1], 200)).operators.find(
            (operator) => operator.id === operatorId,
          ).pricing,
          null,
        );
        const [[mapping]] = await connection.execute(
          "SELECT status FROM service_operators WHERE service_id = ? AND operator_id = ?",
          [serviceId, operatorId],
        );
        assert.equal(mapping.status, 0);
        const [[operator]] = await connection.execute(
          "SELECT status FROM operators WHERE id = ?",
          [operatorId],
        );
        assert.equal(operator.status, 0);
        const reused = await add(route, { name: "Mastercard" }, 200);
        const [[mastercard]] = await connection.execute(
          "SELECT CAST(id AS CHAR) AS id FROM operators WHERE code = 'MASTERCARD'",
        );
        assert.equal(reused.operatorId, mastercard.id);
      },
    );
  },
);
