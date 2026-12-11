import assert from "node:assert/strict";
import { test } from "node:test";
import pool from "../../../../src/config/db.js";
import { getMediaStatus } from "../../../../src/modules/kyc/media/media.controller.js";

function fixture(t, { cases, media = [], history = [], queryError } = {}) {
  const calls = [];
  t.mock.method(pool, "getConnection", async () => ({
    async beginTransaction() { calls.push("begin"); },
    async commit() { calls.push("commit"); },
    async rollback() { calls.push("rollback"); },
    release() { calls.push("release"); },
    async execute(sql, args) {
      if (sql.includes("FROM kyc_cases")) {
        calls.push("case");
        assert.deepEqual(args, ["42"]);
        assert.match(sql, /FOR UPDATE/);
        return [cases];
      }
      assert.deepEqual(args, ["7"]);
      if (sql.includes("FROM media_assets")) {
        calls.push("media");
        if (queryError) throw queryError;
        return [media];
      }
      assert.match(sql, /FROM kyc_status_history/);
      calls.push("history");
      return [history];
    },
  }));
  return {
    calls,
    read: () => new Promise((resolve, reject) => {
      const headers = {};
      const res = {
        set(name, value) {
          headers[name] = value;
          return this;
        },
        json(body) { resolve({ headers, data: body.data }); },
      };
      getMediaStatus({ user: { id: "42" } }, res, reject);
    }),
  };
}

test("media status returns only the owner's safe upload state and restart status", async t => {
  const { calls, read } = fixture(t, {
    cases: [{ id: "7", status: "pending" }],
    media: [
      { asset_type: "selfie", status: "uploaded", storage_key: "fixture-key" },
      { asset_type: "selfie", status: "verified" },
      { asset_type: "consent_video", status: "verified" },
      { asset_type: "shop_image", status: "rejected" },
      { asset_type: "other", status: "uploaded" },
    ],
    history: [{ id: "11" }],
  });
  assert.deepEqual(await read(), {
    headers: { "Cache-Control": "no-store" },
    data: { status: "pending", uploadedTypes: ["selfie", "consent_video"], isRestartAttempt: true },
  });
  assert.deepEqual(calls, ["begin", "case", "media", "history", "commit", "release"]);
});

for (const [label, cases, statusCode] of [
  ["missing", [], 404],
  ["ambiguous", [{ id: "7" }, { id: "8" }], 409],
]) {
  test(`media status fails closed when the case is ${label}`, async t => {
    const { calls, read } = fixture(t, { cases });
    await assert.rejects(read(), { statusCode, code: "KYC_CASE_UNAVAILABLE" });
    assert.deepEqual(calls, ["begin", "case", "rollback", "release"]);
  });
}

test("media status rolls back and releases the connection on a read error", async t => {
  const queryError = new Error("Fixture query failed");
  const { calls, read } = fixture(t, {
    cases: [{ id: "7", status: "pending" }],
    queryError,
  });
  await assert.rejects(read(), error => error === queryError);
  assert.deepEqual(calls, ["begin", "case", "media", "rollback", "release"]);
});
