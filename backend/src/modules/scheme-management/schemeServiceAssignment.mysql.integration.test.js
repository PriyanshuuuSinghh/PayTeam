import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { realpath } from "node:fs/promises";
import { test } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import mysql from "mysql2/promise";

test(
  "scheme service catalogue and assignment on isolated MySQL",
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

    Object.assign(process.env, {
      ADMIN_SCHEME_MANAGEMENT_ENABLED: "true",
      NIXASOFT_PREMIUM_PG3_ENABLED: "false",
      JWT_SECRET: "scheme-assignment-test-only-signing-secret",
      JWT_EXPIRES_IN: "1h",
    });
    const { getAuthConfig, JWT_ISSUER, JWT_AUDIENCE } =
      await import("../../config/auth.js");
    const { default: router } = await import("../admin/admin.routes.js");
    const { default: model } = await import("./schemeManagement.model.js");
    const { default: pool } = await import("../../config/db.js");
    const { errorHandler } =
      await import("../../middlewares/error.middleware.js");
    t.after(() => pool.end());
    const app = express();
    app.use(express.json());
    app.use("/api/admin", router);
    app.use(errorHandler);
    const http = app.listen(0, "127.0.0.1");
    await once(http, "listening");
    t.after(() => new Promise((resolve) => http.close(resolve)));

    async function request(
      path,
      { body, method = "GET", actor = "30001" } = {},
    ) {
      const headers = { "Content-Type": "application/json" };
      if (actor)
        headers.Authorization = `Bearer ${jwt.sign(
          { ver: 0 },
          getAuthConfig().secret,
          {
            subject: actor,
            issuer: JWT_ISSUER,
            audience: JWT_AUDIENCE,
            expiresIn: "5m",
          },
        )}`;
      const response = await fetch(
        `http://127.0.0.1:${http.address().port}/api/admin/schemes${path}`,
        {
          method,
          headers,
          body: JSON.stringify(body),
        },
      );
      return { status: response.status, ...(await response.json()) };
    }

    const suffix = randomUUID().slice(0, 12);
    const create = (name) =>
      request("", { method: "POST", body: { name: name + " " + suffix } });
    const { data: scheme } = await create("Assignment");
    const { data: other } = await create("Other Assignment");
    const options = (id, search) =>
      `/${id}/service-options?view=catalogue&limit=8&search=${encodeURIComponent(search)}`;
    const assign = (id, serviceId, actor) =>
      request(`/${id}/services`, {
        method: "POST",
        body: { serviceId },
        actor,
      });
    const list = await request(options(scheme.id, "diamond 4"));
    assert.equal(list.status, 200);
    assert.equal(list.data.pagination.total, 1);
    const [diamond] = list.data.items;
    assert.deepEqual(diamond.integration, {
      gatewayCode: "PREMIUM_PG_3",
      status: "unavailable",
    });
    assert.equal(diamond.canAssign, true);
    assert.equal(diamond.assignedUuid, null);
    for (const search of ["BBPS", "Silver 4", "Premium 5", "Add Money"]) {
      const result = await request(options(scheme.id, search));
      assert.equal(result.status, 200);
      assert.deepEqual(result.data.items, []);
      assert.equal(result.data.pagination.total, 0);
    }
    const [[bbps]] = await connection.query(
      "SELECT CAST(id AS CHAR) AS id FROM services WHERE code = 'BBPS'",
    );

    assert.equal(
      (await request(options(scheme.id, ""), { actor: "30002" })).status,
      403,
    );
    assert.equal((await assign(scheme.id, diamond.id, null)).status, 401);
    assert.equal((await assign(scheme.id, diamond.id, "30002")).status, 403);
    assert.equal((await assign("invalid", diamond.id)).status, 400);
    assert.equal((await assign(scheme.id, Number(diamond.id))).status, 400);
    assert.equal((await assign(scheme.id, "18446744073709551615")).status, 404);
    assert.equal((await assign(scheme.id, bbps.id)).status, 409);
    const master = model.findMasterService;
    const pretendActive = t.mock.method(
      model,
      "findMasterService",
      async (db, id) => ({ ...(await master(db, id)), status: 1 }),
    );
    try {
      assert.equal(
        (await assign(scheme.id, bbps.id)).code,
        "SERVICE_INTEGRATION_UNVERIFIED",
      );
    } finally {
      pretendActive.mock.restore();
    }

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => assign(scheme.id, diamond.id)),
    );
    const { uuid } = responses[0].data;
    assert.ok(
      responses.every(
        (result) => result.status === 200 && result.data.uuid === uuid,
      ),
    );
    assert.equal((await assign(scheme.id, diamond.id)).data.uuid, uuid);
    const [present] = (await request(options(scheme.id, "Diamond 4"))).data
      .items;
    assert.equal(present.assignedUuid, uuid);
    assert.equal(present.canAssign, false);
    assert.equal(
      (await request(`/${scheme.id}/service-options`)).data.items.some(
        (item) => item.id === diamond.id,
      ),
      false,
    );
    assert.equal((await request(`/${other.id}/services/${uuid}`)).status, 404);
    assert.equal(
      (await request(`/${scheme.id}/services/not-a-uuid`)).status,
      400,
    );
    const detail = await request(`/${scheme.id}/services/${uuid}`);
    assert.equal(detail.data.status, 0);
    assert.equal(detail.data.publishedStatus, null);
    assert.equal(detail.data.integration.status, "unavailable");
    assert.deepEqual(
      detail.data.operators
        .filter((item) => item.approved)
        .map((item) => item.code),
      ["MASTERCARD", "RUPAY", "VISA", "UPI"],
    );
    for (const service of [uuid, diamond.id]) {
      const result = await request(
        `/${scheme.id}/versions/${scheme.initialVersion.id}/services/${service}`,
        { method: "PUT", body: { status: 1 } },
      );
      assert.equal(result.code, "SERVICE_INTEGRATION_UNAVAILABLE");
    }
    const [[counts]] = await connection.execute(
      `SELECT
    (SELECT COUNT(*) FROM scheme_service_identities WHERE scheme_id = ?) AS identities,
    (SELECT COUNT(*) FROM scheme_services WHERE scheme_version_id = ? AND status = 0) AS inactiveLinks,
    (SELECT COUNT(*) FROM scheme_audit_events WHERE scheme_id = ? AND action = 'SCHEME_SERVICE_ADDED') AS additions`,
      [scheme.id, scheme.initialVersion.id, scheme.id],
    );
    assert.deepEqual(
      [counts.identities, counts.inactiveLinks, counts.additions].map(Number),
      [1, 1, 1],
    );

    const append = model.appendAudit;
    const auditFailure = t.mock.method(
      model,
      "appendAudit",
      async (db, event) => {
        if (event.action === "SCHEME_SERVICE_ADDED")
          throw new Error("Injected isolated audit failure");
        return append(db, event);
      },
    );
    try {
      assert.equal((await assign(other.id, diamond.id)).status, 503);
      assert.deepEqual((await request(`/${other.id}/services`)).data.items, []);
    } finally {
      auditFailure.mock.restore();
    }
    const retried = await assign(other.id, diamond.id);
    assert.equal(retried.status, 200);
    assert.notEqual(retried.data.uuid, uuid);
  },
);
