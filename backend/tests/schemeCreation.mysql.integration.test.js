import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { realpath } from "node:fs/promises";
import { test } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import mysql from "mysql2/promise";

test(
  "scheme creation is authorized, atomic and idempotent on isolated MySQL",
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

    process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED = "true";
    process.env.JWT_SECRET = "scheme-creation-test-only-signing-secret";
    process.env.JWT_EXPIRES_IN = "1h";
    const { getAuthConfig, JWT_ISSUER, JWT_AUDIENCE } =
      await import("../src/config/auth.js");
    const { default: router } = await import("../src/modules/admin/admin.routes.js");
    const { default: model } = await import("../src/modules/scheme-management/schemeManagement.model.js");
    const { default: pool } = await import("../src/config/db.js");
    const { errorHandler } =
      await import("../src/middlewares/error.middleware.js");
    t.after(() => pool.end());
    const app = express();
    app.use(express.json());
    app.use("/api/admin", router);
    app.use(errorHandler);
    const http = app.listen(0, "127.0.0.1");
    await once(http, "listening");
    t.after(() => new Promise((resolve) => http.close(resolve)));
    const root = `http://127.0.0.1:${http.address().port}/api/admin/schemes`;
    const suffix = randomUUID().slice(0, 12).toUpperCase();

    async function request(
      body,
      { key, actor = "30001", path = "", method = "POST" } = {},
    ) {
      const headers = { "Content-Type": "application/json" };
      if (key !== undefined) headers["Idempotency-Key"] = key;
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
      const response = await fetch(root + path, {
        method,
        headers,
        body: JSON.stringify(body),
      });
      return { status: response.status, ...(await response.json()) };
    }

    const name = `Creation Café ${suffix}`;
    const key = randomUUID();
    assert.equal((await request({ name }, { key, actor: null })).status, 401);
    assert.equal(
      (await request({ name }, { key, actor: "30002" })).status,
      403,
    );
    assert.equal((await request({ name, status: 1 }, { key })).status, 400);
    assert.equal(
      (await request({ name: "\u200B" }, { key })).errors[0].field,
      "name",
    );
    assert.equal(
      (await request({ name }, { key: "bad" })).code,
      "SCHEME_CREATION_KEY_INVALID",
    );

    const [first, concurrent] = await Promise.all([
      request({ name, description: "Normal" }, { key }),
      request(
        { name: ` ${name.normalize("NFD")} `, description: " Normal " },
        { key },
      ),
    ]);
    assert.deepEqual([first.status, concurrent.status], [201, 201]);
    assert.equal(first.data.name, name);
    assert.equal(first.data.status, 0);
    assert.equal(first.data.initialVersion.status, "draft");
    assert.match(first.data.code, /^LEGACY-C[A-F0-9]{32}$/);
    assert.equal(first.data.id, concurrent.data.id);
    assert.equal(
      first.data.initialVersion.id,
      concurrent.data.initialVersion.id,
    );
    const [audit] = await connection.execute(
      "SELECT action FROM scheme_audit_events WHERE scheme_id = ? ORDER BY id",
      [first.data.id],
    );
    assert.deepEqual(
      audit.map((event) => event.action),
      ["SCHEME_CREATED", "DRAFT_CREATED"],
    );
    const [[versions]] = await connection.execute(
      "SELECT COUNT(*) AS total FROM scheme_versions WHERE scheme_id = ?",
      [first.data.id],
    );
    assert.equal(Number(versions.total), 1);
    const different = await request({ name: name + " changed" }, { key });
    assert.equal(different.status, 409);
    assert.equal(different.code, "SCHEME_CREATION_KEY_CONFLICT");

    const distinct = await Promise.all([
      request({ name: `Race Café ${suffix}` }, { key: randomUUID() }),
      request({ name: `race cafe ${suffix}` }, { key: randomUUID() }),
    ]);
    assert.deepEqual(
      distinct.map((result) => result.status).sort(),
      [201, 409],
    );
    assert.equal(
      distinct.find((result) => result.status === 409).code,
      "SCHEME_NAME_EXISTS",
    );
    const edited = await request(
      { name: name + " renamed" },
      { method: "PATCH", path: `/${first.data.id}` },
    );
    assert.equal(edited.status, 200);
    assert.equal(edited.data.code, first.data.code);
    const retried = await request({ name, description: "Normal" }, { key });
    assert.equal(retried.status, 201);
    assert.equal(retried.data.id, first.data.id);
    assert.equal(retried.data.code, first.data.code);

    const legacy = await request({
      name: `Legacy explicit ${suffix}`,
      code: `TEST-${suffix}`,
    });
    assert.equal(legacy.status, 201);
    assert.equal(legacy.data.code, `TEST-${suffix}`);
    const unkeyed = await request({ name: `Unkeyed ${suffix}` });
    assert.equal(unkeyed.status, 201);
    assert.match(unkeyed.data.code, /^LEGACY-C[A-F0-9]{32}$/);

    const rollbackName = `Roll back ${suffix}`;
    const rollbackKey = randomUUID();
    const append = model.appendAudit;
    const failure = t.mock.method(model, "appendAudit", async (db, event) => {
      if (event.action === "DRAFT_CREATED")
        throw new Error("Injected isolated audit failure");
      return append(db, event);
    });
    try {
      assert.equal(
        (await request({ name: rollbackName }, { key: rollbackKey })).status,
        503,
      );
      const [[rolledBack]] = await connection.execute(
        "SELECT COUNT(*) AS total FROM schemes WHERE name = ?",
        [rollbackName],
      );
      assert.equal(Number(rolledBack.total), 0);
    } finally {
      failure.mock.restore();
    }
    assert.equal(
      (await request({ name: rollbackName }, { key: rollbackKey })).status,
      201,
    );
  },
);
