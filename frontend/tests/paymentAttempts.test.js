import assert from "node:assert/strict";
import test from "node:test";
import {
  readAttempts,
  readAttempt,
  rememberAttempt,
} from "../src/myapp/services/add-money/paymentAttempts.js";

function memoryStorage() {
  const values = new Map();
  return {
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

test("recovering one order preserves other orders and excludes another customer", () => {
  const storage = memoryStorage();
  const owner = "payteam:pg5:attempt:1";
  const other = "payteam:pg5:attempt:10";
  rememberAttempt(
    owner,
    { key: "first", requestId: "reference-1" },
    null,
    storage,
  );
  rememberAttempt(owner, { key: "second" }, null, storage);
  rememberAttempt(other, { key: "other" }, null, storage);

  assert.equal(readAttempts(owner, storage).length, 2);
  assert.equal(readAttempt(owner, null, storage).key, "second");
  assert.equal(readAttempt(owner, "reference-1", storage).key, "first");
  assert.equal(readAttempt(owner, "missing", storage), null);
  rememberAttempt(owner, null, { key: "first" }, storage);
  assert.deepEqual(
    readAttempts(owner, storage).map((item) => item.key),
    ["second"],
  );
  assert.equal(readAttempts(other, storage).length, 1);
});

test("a legacy attempt is migrated without deleting another attempt", () => {
  const storage = memoryStorage();
  const owner = "owner";
  storage.setItem(owner, JSON.stringify({ key: "legacy" }));
  rememberAttempt(owner, { key: "separate" }, null, storage);
  assert.equal(readAttempts(owner, storage).length, 2);
  rememberAttempt(
    owner,
    { key: "legacy", requestId: "reference-1" },
    null,
    storage,
  );
  assert.equal(storage.getItem(owner), null);
  assert.equal(readAttempts(owner, storage).length, 2);
});

test("storage access failures remain visible rather than pretending recovery succeeded", () => {
  const storage = {
    getItem() {
      throw new Error("storage unavailable");
    },
  };
  assert.throws(() => readAttempts("owner", storage), /storage unavailable/);
  assert.throws(
    () => rememberAttempt(null, { key: "attempt" }, null, storage),
    /Customer unavailable/,
  );
});
