import assert from "node:assert/strict";
import { test } from "node:test";
import { secureHashEquals } from "../src/utils/secureHashEquals.js";
import { releaseConnection } from "../src/utils/releaseConnection.js";

test("hash comparison accepts valid equivalent hex only", () => {
  const hash = "ab".repeat(32);
  assert.equal(secureHashEquals(hash, hash.toUpperCase()), true);
  assert.equal(secureHashEquals(hash, "cd".repeat(32)), false);
  for (const invalid of [null, undefined, 123, "", "a".repeat(63), "g".repeat(64), hash + "00", [hash]]) {
    assert.equal(secureHashEquals(invalid, hash), false);
    assert.equal(secureHashEquals(hash, invalid), false);
  }
});

test("transaction cleanup rolls back before releasing", async () => {
  const calls = [];
  const connection = { rollback: async () => calls.push("rollback"), release: () => calls.push("release"), destroy: () => calls.push("destroy") };
  await releaseConnection(connection, true);
  assert.deepEqual(calls, ["rollback", "release"]);
  calls.length = 0;
  await releaseConnection(connection);
  assert.deepEqual(calls, ["release"]);
  await releaseConnection(null, true);
});

test("failed rollback or release destroys instead of reusing the connection", async () => {
  for (const failed of ["rollback", "release"]) {
    const calls = [];
    const connection = Object.fromEntries(["rollback", "release", "destroy"].map((name) => [name, () => {
      calls.push(name);
      if (name === failed) throw new Error("simulated failure");
    }]));
    await releaseConnection(connection, true);
    assert.deepEqual(calls, failed === "rollback" ? ["rollback", "destroy"] : ["rollback", "release", "destroy"]);
  }
});
