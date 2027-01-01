import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { formatCoins } from "../src/components/workspace/format.js";
import { validateCoinsHistory } from "../src/myapp/coins/coinsHistory.js";

const entry = {
  id: "coin_23", entryType: "CREDIT", sourceType: "PAYIN",
  requestId: "payment-fixture-23", title: "Add Money Reward", amount: "1001.00",
  coins: "25.125001", balanceAfter: "125.125001", status: "CLAIMED",
  createdAt: "2026-12-24T10:30:00.000Z", claimedAt: "2026-12-24T10:30:01.000Z",
};
const page = { totalCoinsBalance: "125.125001", pendingCoins: "0.000000", items: [entry], nextCursor: "23" };

test("Coins formatting and history validation preserve exact decimal strings", () => {
  assert.equal(formatCoins("1234567890123456.123456"), "1,23,45,67,89,01,23,456.123456");
  assert.equal(formatCoins("0.000000"), "0");
  assert.equal(formatCoins("-25.050000"), "-25.05");
  assert.equal(formatCoins(undefined), "—");
  assert.equal(formatCoins(125.125001), "—");
  assert.equal(validateCoinsHistory(page), page);
  assert.throws(() => validateCoinsHistory({ ...page, nextCursor: "0" }));
  assert.throws(() => validateCoinsHistory({ ...page, totalCoinsBalance: 125.125001 }));
  for (const row of [{ ...entry, sourceType: "UNKNOWN" }, { ...entry, coins: "-25.00" }, { ...entry, status: "PENDING" }, { ...entry, createdAt: "bad" }]) {
    assert.throws(() => validateCoinsHistory({ ...page, items: [row] }));
  }
  assert.doesNotThrow(() => validateCoinsHistory({ ...page, items: [], nextCursor: null }));
});

test("Coins history requests are read-only, session scoped and cursor paginated", () => {
  const source = readFileSync(new URL("../src/myapp/coins/CoinsHistoryPage.jsx", import.meta.url), "utf8");
  const routes = readFileSync(new URL("../src/routes/AppRoutes.jsx", import.meta.url), "utf8");
  assert.match(source, /api\.get\("\/payments\/coins\/history"/);
  assert.match(source, /pageSize: 20, \.\.\.\(before \? \{ before \} : \{\}\)/);
  assert.match(source, /key: \["coins-history", session, before\]/);
  assert.match(source, /getSessionTag\(\) !== sessionTag/);
  assert.match(source, /kyc\?\.data\?\.view !== "approved"/);
  assert.match(routes, /path="\/user\/coins"/);
  assert.doesNotMatch(source, /api\.(?:post|put|delete|patch)\(/);
});
