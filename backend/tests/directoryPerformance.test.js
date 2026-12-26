import assert from "node:assert/strict";
import { test } from "node:test";
import "../src/modules/auth/setupEnv.js";
import pool from "../src/config/db.js";
import { r2Storage } from "../src/config/r2.js";
import { gatewayCodes } from "../src/modules/payments/payin/payinGateways.js";
import { HOSTED_POLICY } from "../src/modules/payments/payin/checkoutPolicy.js";
import {
  attachDirectoryWallets,
  findAllUsersPaginated,
} from "../src/modules/users/get-user/get-user.model.js";
import { findDirectorySelfies } from "../src/modules/admin/kyc/adminKyc.model.js";
import { attachDirectorySelfies } from "../src/modules/admin/kyc/adminKyc.service.js";

const asset = (userId, id) => ({
  user_id: userId, id, case_id: 7, asset_type: "selfie",
  storage_provider: "r2", storage_key: "private/test", mime_type: "image/jpeg", status: "uploaded",
});

test("directory batches selfies, rejects ambiguity and never mutates cached rows", async (t) => {
  const sign = t.mock.method(r2Storage, "sign", async (key, expiresIn) => {
    assert.equal(key, "private/test");
    assert.equal(expiresIn, 300);
    return "https://example.test/private-photo";
  });
  const input = { items: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }], pagination: { total: 5 } };
  let calls = 0;
  const output = await attachDirectorySelfies(input, async ids => {
    calls++;
    assert.deepEqual(ids, ["1", "2", "3", "4", "5"]);
    return [asset(1, 10), asset(2, 11), asset(2, 12), asset(4, 13),
      { ...asset(4, 14), status: "verified" }, { ...asset(5, 15), status: "verified" },
      { ...asset(5, 16), status: "verified" }];
  });
  assert.equal(calls, 1);
  assert.equal(sign.mock.callCount(), 2);
  assert.deepEqual(output.items.map(row => row.selfieUrl), ["https://example.test/private-photo", null, null, "https://example.test/private-photo", null]);
  assert.equal(Object.hasOwn(input.items[0], "selfieUrl"), false);
  assert.equal(JSON.stringify(output).includes("private/test"), false);
  assert.deepEqual(output.pagination, input.pagination);
});

test("selfie lookup failure preserves directory; empty pages skip lookup", async () => {
  const input = { items: [{ id: 1 }] };
  const result = await attachDirectorySelfies(input, async () => { throw new Error("lookup failed"); });
  assert.deepEqual(result.items, [{ id: 1, selfieUrl: null }]);
  const empty = { items: [] };
  assert.equal(await attachDirectorySelfies(empty, async () => assert.fail("unexpected lookup")), empty);
});

test("batch SQL restricts latest case, customer role and eligible selfie types", async (t) => {
  const execute = t.mock.method(pool, "execute", async (sql, params) => {
    assert.match(sql, /r.slug = 'US'/);
    assert.match(sql, /ORDER BY k.created_at DESC, k.id DESC LIMIT 1/);
    assert.ok(sql.includes("u.id IN (?, ?)"));
    assert.match(sql, /m.asset_type = 'selfie'/);
    assert.match(sql, /m.status IN/);
    assert.deepEqual(params, ["1", "2"]);
    return [[asset(1, 10)]];
  });
  assert.equal((await findDirectorySelfies(["1", "2"])).length, 1);
  assert.deepEqual(await findDirectorySelfies([]), []);
  assert.equal(execute.mock.callCount(), 1);
});

test("directory count avoids unused joins and reads first page concurrently", async (t) => {
  const pending = [];
  t.mock.method(pool, "execute", (sql, params) => new Promise(resolve => pending.push({ sql, params, resolve })));
  const promise = findAllUsersPaginated({ customers: "directory", roleId: 2, page: 1, pageSize: 20 });
  assert.equal(pending.length, 3);
  assert.doesNotMatch(pending[0].sql, /LEFT JOIN|DISTINCT/);
  assert.doesNotMatch(pending[1].sql, /user_wallets/);
  assert.deepEqual(pending[1].params, [2, 20, 0]);
  pending[0].resolve([[{ total: 1 }]]);
  pending[1].resolve([[{ id: 1, kyc_case_id: 7, kyc_status: "approved" }]]);
  pending[2].resolve([[{ total: 1, active: 1, underReview: 0, verified: 1 }]]);
  const result = await promise;
  assert.equal(result.pagination.total, 1);
  assert.equal(result.items[0].kyc.status, "approved");
  assert.equal(result.summary.verified, 1);
});

test("KYC status filter keeps necessary join in count and later pages skip summary", async (t) => {
  const calls = [];
  t.mock.method(pool, "execute", async (sql, params) => {
    calls.push({ sql, params });
    return sql.includes("AS total") ? [[{ total: 25 }]] : [[]];
  });
  const result = await findAllUsersPaginated({ customers: "directory", roleId: 2, kycStatus: "approved", page: 2, pageSize: 20 });
  assert.equal(calls.length, 2);
  assert.match(calls[0].sql, /COUNT\(DISTINCT u.id\)/);
  assert.match(calls[0].sql, /LEFT JOIN kyc_cases/);
  assert.deepEqual(calls[1].params, ["approved", 2, 20, 20]);
  assert.equal(result.summary, null);
  assert.equal(result.pagination.totalPages, 2);
});

test("each directory read refreshes one batch of wallets without changing the cached page", async (t) => {
  const page = { items: [{ id: 3 }, { id: 7 }, { id: 8 }], pagination: { total: 3 } };
  let pending = "9007199254740993";
  const execute = t.mock.method(pool, "execute", async (sql, params) => {
    assert.ok(sql.includes("u.id IN (?, ?, ?)"));
    assert.match(sql, /r.slug = 'US'/);
    assert.match(sql, /w.pgbalance AS pg_wallet_balance/);
    assert.match(sql, /p\.user_id\s*=\s*u\.id/);
    assert.match(sql, /p\.reconciliation_required\s*=\s*0/);
    assert.match(sql, /'T_PLUS_1'/);
    assert.match(sql, /'AWAITING_FUNDS'\s*,\s*'AWAITING_RELEASE'/);
    assert.doesNotMatch(sql, /settlementwallet|lockamount|qrbalance/);
    assert.deepEqual(params, [...gatewayCodes, HOSTED_POLICY, "3", "7", "8"]);
    return [[
      { id: "8", main_wallet_balance: "0.00", pg_wallet_balance: "0.00", settlement_paise: "0" },
      { id: "3", main_wallet_balance: "12.34", pg_wallet_balance: "5.00", settlement_paise: pending },
    ]];
  });
  const first = await attachDirectoryWallets(page);
  assert.deepEqual(first.items.map(row => row.wallet), [
    { main_wallet: "12.34", pg_wallet: "5.00", settlement_wallet: "90071992547409.93" },
    null,
    { main_wallet: "0.00", pg_wallet: "0.00", settlement_wallet: "0.00" },
  ]);
  pending = "0";
  assert.equal((await attachDirectoryWallets(page)).items[0].wallet.settlement_wallet, "0.00");
  assert.equal(page.items[0].wallet, undefined);
  assert.deepEqual(first.pagination, page.pagination);
  assert.deepEqual(await attachDirectoryWallets({ items: [] }), { items: [] });
  assert.equal(execute.mock.callCount(), 2);
});
