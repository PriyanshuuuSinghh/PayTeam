import assert from "node:assert/strict";
import { test } from "node:test";
import { persistLoginMobileVerification } from "../src/modules/auth/loginMobileVerification.js";

const account = { id: "42", role_id: 2, status: "active", mobile: "+919876543210", token_version: 4 };

test("persist uses one conditional update bound to current number, version, role and active status", async () => {
  const db = { execute: async (sql, params) => {
    assert.match(sql, /SET mobile_verified_at = UTC_TIMESTAMP\(3\)/);
    assert.match(sql, /WHERE id = \? AND token_version = \? AND role_id = \?/);
    assert.match(sql, /BINARY mobile = BINARY \?/);
    assert.match(sql, /status = 'active'/);
    assert.match(sql, /mobile_verified_at IS NULL/);
    assert.deepEqual(params, ["42", 4, 2, "+919876543210"]);
    assert.doesNotMatch(sql, /token_version\s*=\s*token_version/);
    return [{ affectedRows: 1 }];
  }};
  assert.equal(await persistLoginMobileVerification(db, account), true);
});

test("conditional update safely declines changed accounts or existing verification", async () => {
  assert.equal(await persistLoginMobileVerification({ execute: async () => [{ affectedRows: 0 }] }, account), false);
  for (const bad of [
    null, { ...account, status: "blocked" }, { ...account, mobile: "" },
    { ...account, token_version: -1 }, { ...account, role_id: 3 },
  ]) {
    assert.equal(await persistLoginMobileVerification({ execute: async () => assert.fail("invalid account") }, bad), false);
  }
});
