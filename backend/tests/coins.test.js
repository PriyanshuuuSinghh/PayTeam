import assert from "node:assert/strict";
import { test } from "node:test";
import {
  coinsReceiptFields, coinsReceiptFlags, createCoinsService, validateCoinClaim, validateCoinHistory,
} from "../src/modules/payments/coins/coins.service.js";

const first = { sourceType: "PAYIN", requestId: "payment-001" };
const second = { sourceType: "BBPS", requestId: "payment-002" };
const date = "2026-12-25T00:00:00.000Z";
const key = "claim-key-001";

// Simulate database uniqueness and owner-scoped reads; no payment or provider APIs.
function fixture() {
  const claims = [];
  const calls = [];
  const conn = {
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async execute(sql, args) {
      calls.push([sql, args]);
      if (sql.startsWith("SELECT CAST(id AS CHAR) AS id, status FROM ")) {
        if (args[0] !== "101") return [[]];
        if (args[1] === first.requestId) return [[{ id: "1", status: "SUCCESS" }]];
        if (args[1] === second.requestId) return [[{ id: "2", status: "SUCCESS" }]];
        if (args[1] === "pending-01") return [[{ id: "3", status: "PENDING" }]];
        if (args[1] === "unsettled-01") return [[{ id: "4", status: "SUCCESS" }]];
        return [[]];
      }
      if (sql.startsWith("SELECT CAST(id AS CHAR) AS id, CAST(coins")) {
        if (args[1] === "4") return [[]];
        return [[{ id: args[1], coins: args[1] === "1" ? "25.123456" : "100.000000", entry_type: "CREDIT" }]];
      }
      if (sql.startsWith("INSERT INTO coin_claim_acknowledgements")) {
        if (claims.some((row) => row.ledgerId === args[0] || row.claimKey === args[2])) {
          throw Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY" });
        }
        claims.push({ ledgerId: args[0], userId: args[1], claimKey: args[2], claimedAt: date });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("SELECT CAST(ledger_entry_id AS CHAR)")) {
        return [claims.filter((row) => row.userId === args[0] &&
          (row.ledgerId === args[1] || row.claimKey === args[2]))];
      }
      if (sql.startsWith("SELECT CAST(COALESCE(SUM(")) return [[{ balance: "125.123456", unsupported: 0 }]];
      throw new Error("Unexpected SQL");
    },
  };
  return { claims, calls, service: createCoinsService({ getConnection: async () => conn }) };
}

test("claim acknowledges a posted reward without changing Coins; repeats return the original claim", async () => {
  const f = fixture();
  const result = await f.service.claim("101", first, key);
  assert.deepEqual(result, {
    claimed: true, alreadyClaimed: false, coinsEarned: "25.123456",
    totalCoinsBalance: "125.123456", ledgerEntryId: "coin_1", claimedAt: date,
  });
  const replay = await f.service.claim("101", first, "different-key");
  assert.deepEqual(replay, { ...result, alreadyClaimed: true });
  assert.equal(f.claims.length, 1);
  assert.ok(f.calls.filter(([sql]) => /^(INSERT|UPDATE|DELETE)/.test(sql))
    .every(([sql]) => sql.startsWith("INSERT INTO coin_claim_acknowledgements")));
  await assert.rejects(f.service.claim("101", second, key), { code: "IDEMPOTENCY_KEY_REUSED" });
});

test("rejects another user's order, non-success, uncredited and invalid requests", async () => {
  const f = fixture();
  await assert.rejects(f.service.claim("102", first, key), { statusCode: 404 });
  await assert.rejects(f.service.claim("101", { ...first, requestId: "pending-01" }, key), { statusCode: 400 });
  await assert.rejects(f.service.claim("101", { ...first, requestId: "unsettled-01" }, key), { code: "COINS_NOT_CREDITED" });
  assert.throws(() => validateCoinClaim({ ...first, coins: 99 }, key), { statusCode: 400 });
  assert.throws(() => validateCoinClaim(first, "short"), { code: "IDEMPOTENCY_KEY_REQUIRED" });
  assert.equal(f.claims.length, 0);
});

test("receipt availability is based on an owner-scoped ledger and acknowledgement", () => {
  assert.deepEqual(coinsReceiptFlags({ coins_claimed: 1, coins_claimable: 0 }), { coinsClaimed: true, coinsClaimable: false });
  assert.deepEqual(coinsReceiptFlags({}), { coinsClaimed: false, coinsClaimable: false });
  assert.match(coinsReceiptFields("PAYIN"), /c.payment_id=payment_transactions.id/);
  assert.match(coinsReceiptFields("BBPS"), /c.bbps_order_id=bbps_orders.id/);
  assert.match(coinsReceiptFields("PAYIN"), /c.user_id=payment_transactions.user_id/);
});

test("history uses cursor validation, exact decimals, and no claim-pending balance", async () => {
  assert.deepEqual(validateCoinHistory(), { before: null, pageSize: 20 });
  assert.throws(() => validateCoinHistory({ before: "1 OR 1=1" }), { statusCode: 400 });
  assert.throws(() => validateCoinHistory({ pageSize: "101" }), { statusCode: 400 });
  const row = { id: "4", sourceType: "PAYIN", entryType: "CREDIT", requestId: first.requestId,
    amountPaise: "100100", coins: "25.123456", balanceAfter: "125.123456", createdAt: date, claimedAt: date, reversed: 0 };
  const db = { async execute(sql, args) {
    if (sql.startsWith("SELECT CAST(COALESCE(SUM(")) {
      assert.deepEqual(args, ["101"]);
      return [[{ balance: "125.123456", unsupported: 0 }]];
    }
    assert.deepEqual(args, ["101", "9", "9", 2]);
    return [[row, { ...row, id: "3", claimedAt: null }]];
  }};
  const result = await createCoinsService(db).history("101", { before: "9", pageSize: "1" });
  assert.equal(result.totalCoinsBalance, "125.123456");
  assert.equal(result.pendingCoins, "0.000000");
  assert.equal(result.nextCursor, "4");
  assert.equal(result.items[0].status, "CLAIMED");
  assert.equal(result.items[0].coins, "25.123456");
  assert.equal(result.items[0].amount, "1001.00");
});
