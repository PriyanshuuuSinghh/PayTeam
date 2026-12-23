import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { test } from "node:test";
import mysql from "mysql2/promise";

test(
  "scheme synchronization preserves existing pricing and imports disabled services on isolated MySQL",
  {
    skip: process.env.SCHEME_MANAGEMENT_MYSQL_TEST !== "1",
  },
  async (t) => {
    const {
      DB_HOST,
      DB_PORT,
      DB_USER,
      DB_PASSWORD,
      DB_NAME,
      DB_SSL_CA,
      CATALOGUE_TEST_SERVER_UUID,
      CATALOGUE_TEST_DATADIR,
    } = process.env;
    assert.equal(DB_HOST, "127.0.0.1");
    assert.ok(["3307", "3318"].includes(DB_PORT));
    assert.equal(DB_NAME, "payteam_kyc");
    assert.equal(DB_USER, "scheme_v2_migrator");
    assert.ok(
      !DB_SSL_CA && CATALOGUE_TEST_SERVER_UUID && CATALOGUE_TEST_DATADIR,
    );
    const connection = await mysql.createConnection({
      host: DB_HOST,
      port: Number(DB_PORT),
      user: DB_USER,
      password: DB_PASSWORD,
      database: DB_NAME,
    });
    t.after(() => connection.end());
    const [[server]] = await connection.query(
      "SELECT @@server_uuid AS uuid, @@datadir AS datadir, @@bind_address AS bindAddress",
    );
    assert.equal(server.uuid, CATALOGUE_TEST_SERVER_UUID);
    assert.equal(
      await realpath(server.datadir),
      await realpath(CATALOGUE_TEST_DATADIR),
    );
    assert.equal(server.bindAddress, DB_HOST);

    const { default: model } = await import("../src/modules/scheme-management/schemeManagement.model.js");
    const { default: pricingModel } = await import("../src/modules/scheme-management/schemePricing.model.js");
    const { synchronizeServices, createScheme, addSchemeService } =
      await import("../src/modules/scheme-management/schemeManagement.service.js");
    const actor = "30001";
    const suffix = randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase();
    const disabled = { type: "disabled" };
    const pricing = (value) => ({
      charge: { type: "flat", value },
      cashback: disabled,
      commission: disabled,
      instantCharge: null,
      coinsMultiplier: "0.0000",
    });

    // All fixture mutations, including the temporary default selection, stay
    // inside one outer transaction and are rolled back even after a failure.
    await connection.beginTransaction();
    try {
      const [catalogue] = await connection.query(`
        SELECT CAST(s.id AS CHAR) AS serviceId, s.code,
               CAST(o.id AS CHAR) AS operatorId, o.code AS operatorCode
        FROM services s
        JOIN service_operators m ON m.service_id = s.id
        JOIN operators o ON o.id = m.operator_id
        WHERE (s.code = 'DMT' AND o.code IN
          ('DMT_ACCOUNT_VERIFY','DMT_PAYOUT_1','DMT_PAYOUT_2','DMT_PAYOUT_3'))
          OR (s.code = 'Diamond 4' AND o.code = 'UPI')
        ORDER BY s.id, o.id
      `);
      const existing = catalogue.find((row) => row.code === "Diamond 4");
      const missing = catalogue.filter((row) => row.code === "DMT");
      assert.ok(existing, "Fixture requires the registered Premium 3 UPI mapping");
      assert.equal(missing.length, 4, "Apply DMT catalogue migrations to the isolated fixture");
      const createFixtureScheme = async (label) => model.insertScheme(connection, {
        code: `TEST-${label}-${suffix}`, name: `Sync ${label} ${suffix}`, description: null,
      }, actor);
      const addPrices = async (scheme, draft, operators, amount) => {
        const serviceId = operators[0].serviceId;
        await model.ensureServiceIdentity(connection, scheme.id, serviceId, actor);
        await model.saveLinkedService(connection, draft.id, serviceId, 0, false);
        for (const { operatorId } of operators)
          await pricingModel.savePricing(connection, draft.id, serviceId, operatorId, pricing(amount), false);
      };

      const template = await createFixtureScheme("DEFAULT");
      await model.updateSchemeStatus(connection, template.id, 1, actor);
      const baseline = await model.insertDraft(connection, template.id, actor);
      await addPrices(template, baseline, [existing], "2.00");
      await addPrices(template, baseline, missing, "5.00");
      await pricingModel.publishVersion(connection, template.id, baseline.id, actor);
      await model.updateDefault(connection, template.id);

      const custom = await createFixtureScheme("CUSTOM");
      const original = await model.insertDraft(connection, custom.id, actor);
      await addPrices(custom, original, [existing], "7.00");
      await pricingModel.publishVersion(connection, custom.id, original.id, actor);
      const snapshot = await pricingModel.versionConfiguration(connection, original.id);

      // The service uses the real database model with the guarded fixture
      // connection. Savepoints emulate individual commit/rollback boundaries.
      t.mock.method(model, "transaction", async (work) => {
        await connection.query("SAVEPOINT scheme_sync_test");
        try {
          const result = await work(connection);
          await connection.query("RELEASE SAVEPOINT scheme_sync_test");
          return result;
        } catch (error) {
          await connection.query("ROLLBACK TO SAVEPOINT scheme_sync_test");
          await connection.query("RELEASE SAVEPOINT scheme_sync_test");
          throw error;
        }
      });
      await assert.rejects(
        addSchemeService(custom.id, { serviceId: missing[0].serviceId }, actor),
        { code: "SCHEME_TEMPLATE_CATALOGUE_LOCKED" },
      );
      const preview = await synchronizeServices(custom.id, {});
      assert.deepEqual(preview.services.map((row) => row.serviceCode), ["DMT"]);
      assert.equal(preview.draftId, null);
      const originalAppend = model.appendAudit;
      const auditFailure = t.mock.method(model, "appendAudit", async (db, event) => {
        if (event.action === "SCHEME_SERVICE_SYNCED") throw new Error("Injected sync failure");
        return originalAppend(db, event);
      });
      try {
        await assert.rejects(synchronizeServices(custom.id, {}, actor), { statusCode: 503 });
        assert.equal((await synchronizeServices(custom.id, {})).draftId, null);
        assert.equal(await model.findServiceIdentity(custom.id, missing[0].serviceId, connection, false), null);
      } finally {
        auditFailure.mock.restore();
      }
      const synced = await synchronizeServices(custom.id, {}, actor);
      assert.deepEqual(synced.services.map((row) => row.serviceCode), ["DMT"]);
      const draft = await model.findVersion(custom.id, synced.draftId, connection);
      assert.equal(draft.status, "draft");
      const rows = await pricingModel.versionConfiguration(connection, draft.id);
      assert.equal(rows.find((row) => row.serviceId === existing.serviceId).charge.value, "7.00");
      const imported = rows.filter((row) => row.serviceId === missing[0].serviceId);
      assert.equal(imported.length, 4);
      assert.ok(imported.every((row) => row.charge.value === "5.00" && row.status === 0));
      assert.equal((await model.findLiveAvailability(connection, custom.id, missing[0].serviceId)).status, 1);
      assert.deepEqual(await pricingModel.versionConfiguration(connection, original.id), snapshot);
      assert.deepEqual(await synchronizeServices(custom.id, {}, actor), { services: [], draftId: draft.id });

      const created = await createScheme({ name: `Inherited ${suffix}` }, actor);
      const inherited = await pricingModel.versionConfiguration(connection, created.initialVersion.id);
      assert.equal(inherited.length, 5);
      assert.equal(inherited.find((row) => row.serviceId === existing.serviceId).charge.value, "2.00");
      assert.equal((await model.findLiveAvailability(connection, created.id, missing[0].serviceId)).status, 1);
    } finally {
      await connection.rollback();
    }
  },
);
