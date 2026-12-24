import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createLoginOtpStore,
  TTL_SECONDS,
  MAX_ATTEMPTS,
} from "../src/modules/auth/loginOtpStore.js";

const account = { id: "42", mobile: "+919876543210", token_version: 4 };

function fixture() {
  const calls = [];
  let row;
  let code = 122;
  const db = {
    async execute(sql, values) {
      calls.push({ sql, values });
      return [{ affectedRows: 1 }];
    },
    async getConnection() {
      return {
        async beginTransaction() {
          calls.push("begin");
        },
        async commit() {
          calls.push("commit");
        },
        async rollback() {
          calls.push("rollback");
        },
        release() {
          calls.push("release");
        },
        async execute(sql, values) {
          calls.push({ sql, values });
          if (sql.startsWith("SELECT ")) {
            return [row && !row.consumed_at && !row.expired ? [row] : []];
          }
          if (sql.includes("SET consumed_at")) row.consumed_at = true;
          return [{ affectedRows: 1 }];
        },
      };
    },
  };
  const store = createLoginOtpStore({
    db,
    secret: "unit-test-secret",
    randomInt: () => ++code,
  });
  return {
    store,
    calls,
    setRow(value) {
      row = value;
    },
  };
}

test("issue persists only keyed hashes, binds the account version, and waits for delivery confirmation", async () => {
  const { store, calls } = fixture();
  const challenge = await store.issue(account);
  assert.match(challenge.loginToken, /^42\.[A-Za-z0-9_-]{43}$/);
  assert.equal(challenge.otp, "000123");
  assert.equal(challenge.expiresIn, TTL_SECONDS);
  const [{ sql, values }] = calls;
  assert.match(sql, /ON DUPLICATE KEY UPDATE/);
  assert.match(sql, /delivered_at = NULL/);
  assert.equal(values[0], "42");
  for (const hash of values.slice(1, 4)) assert.match(hash, /^[a-f0-9]{64}$/);
  assert.deepEqual(values.slice(4), [
    4,
    MAX_ATTEMPTS,
    TTL_SECONDS,
    TTL_SECONDS,
  ]);
  assert.ok(await store.confirmDelivery(challenge));
  assert.deepEqual(calls[1].values, [values[1], values[3]]);
});

test("verification rejects an unconfirmed challenge and consumes a confirmed one under a row lock", async () => {
  const { store, calls, setRow } = fixture();
  const challenge = await store.issue(account);
  const [, , destination_hash, otp_hash] = calls[0].values;
  const row = {
    id: 7,
    destination_hash,
    otp_hash,
    attempts: 0,
    max_attempts: MAX_ATTEMPTS,
    token_version_snapshot: 4,
  };
  setRow(row);
  assert.equal(await store.verify(challenge.loginToken, challenge.otp), null);
  row.delivered_at = new Date();
  assert.equal(await store.verify(challenge.loginToken, "111111"), null);
  assert.match(calls.at(-3).sql, /attempts = attempts \+ 1/);
  const verified = await store.verify(challenge.loginToken, challenge.otp);
  assert.equal(verified.userId, "42");
  assert.equal(store.matchesAccount(account, verified), true);
  assert.equal(
    store.matchesAccount({ ...account, token_version: 5 }, verified),
    false,
  );
  assert.equal(
    store.matchesAccount({ ...account, mobile: "+919876543211" }, verified),
    false,
  );
  assert.equal(calls.at(-5), "begin");
  assert.match(calls.at(-4).sql, /FOR UPDATE/);
  assert.match(calls.at(-3).sql, /consumed_at = UTC_TIMESTAMP/);
  assert.deepEqual(calls.slice(-2), ["commit", "release"]);
  assert.equal(await store.verify(challenge.loginToken, challenge.otp), null);
});

test("login verification and resend use the same expiry and consumption predicates", async () => {
  const { store, calls, setRow } = fixture();
  const challenge = await store.issue(account);
  setRow({ expired: true });
  assert.equal(await store.verify(challenge.loginToken, challenge.otp), null);
  assert.equal(await store.resend(challenge.loginToken, account), null);
  const reads = calls.filter((call) => call.sql?.startsWith("SELECT "));
  assert.equal(reads.length, 2);
  for (const { sql } of reads) {
    assert.match(sql, /expires_at > UTC_TIMESTAMP\(3\)/);
    assert.match(sql, /consumed_at IS NULL/);
    assert.match(sql, /purpose = 'login'/);
  }
});

test("resend retains expiry and attempts and clears the prior delivery confirmation", async () => {
  const { store, calls, setRow } = fixture();
  const challenge = await store.issue(account);
  const [, , destination_hash, otp_hash] = calls[0].values;
  const row = {
    id: 7,
    destination_hash,
    otp_hash,
    attempts: 2,
    max_attempts: MAX_ATTEMPTS,
    token_version_snapshot: 4,
    seconds_since_send: 10,
    resend_count: 0,
    ttl: "240",
  };
  setRow(row);
  assert.deepEqual(await store.resend(challenge.loginToken, account), {
    rateLimited: true,
  });
  row.seconds_since_send = 60;
  const resent = await store.resend(challenge.loginToken, account);
  assert.equal(resent.expiresIn, 240);
  assert.notEqual(resent.otp, challenge.otp);
  assert.match(calls.at(-3).sql, /delivered_at = NULL/);
  assert.doesNotMatch(calls.at(-3).sql, /\b(?:expires_at|attempts)\b/);
  row.resend_count = 3;
  assert.deepEqual(await store.resend(challenge.loginToken, account), {
    rateLimited: true,
  });
});

test("only SMS-bound, confirmed login challenges attest to mobile ownership", async () => {
  for (const deliveryMode of ["sms", "development_console", undefined]) {
    const { store, calls, setRow } = fixture();
    const challenge = await store.issue(account, { deliveryMode });
    const [, , destination_hash, otp_hash] = calls[0].values;
    setRow({
      id: 7, destination_hash, otp_hash, attempts: 0,
      max_attempts: MAX_ATTEMPTS, token_version_snapshot: 4, delivered_at: new Date(),
    });
    const verified = await store.verify(challenge.loginToken, challenge.otp);
    assert.equal(store.matchesAccount(account, verified), true);
    assert.equal(store.matchesSmsAccount(account, verified), deliveryMode === "sms");
    assert.equal(store.matchesSmsAccount({ ...account, mobile: "+919876543211" }, verified), false);
    assert.equal(store.matchesSmsAccount({ ...account, token_version: 5 }, verified), false);
  }
});

test("resend rotates the delivery binding and clears prior confirmation", async () => {
  for (const [before, after] of [["sms", "development_console"], ["development_console", "sms"]]) {
    const { store, calls, setRow } = fixture();
    const challenge = await store.issue(account, { deliveryMode: before });
    const [, , destination_hash, otp_hash] = calls[0].values;
    const row = {
      id: 7, destination_hash, otp_hash, attempts: 0, max_attempts: MAX_ATTEMPTS,
      token_version_snapshot: 4, seconds_since_send: 60, resend_count: 0,
      ttl: "240", delivered_at: new Date(),
    };
    setRow(row);
    const resent = await store.resend(challenge.loginToken, account, { deliveryMode: after });
    const update = calls.at(-3);
    assert.match(update.sql, /destination_hash = \?/);
    assert.match(update.sql, /delivered_at = NULL/);
    assert.notEqual(update.values[1], row.destination_hash);
    row.otp_hash = update.values[0];
    row.destination_hash = update.values[1];
    row.delivered_at = null;
    assert.equal(await store.verify(challenge.loginToken, resent.otp), null);
    row.delivered_at = new Date();
    const verified = await store.verify(challenge.loginToken, resent.otp);
    assert.equal(store.matchesSmsAccount(account, verified), after === "sms");
  }
});
