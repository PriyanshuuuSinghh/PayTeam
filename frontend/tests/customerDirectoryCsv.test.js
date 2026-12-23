import assert from "node:assert/strict";
import { test } from "node:test";
import { customerDirectoryCsv } from "../src/myapp/admin/utils/customerDirectoryCsv.js";

test("customer CSV protects formulas and encodes quotes without losing fields", () => {
  const result = customerDirectoryCsv([{
    id: 0, name: "=1+1", email: "sample@example.invalid",
    mobile: "+910000000000", shopname: 'A # "shop"', city: "  @SUM(1)", state: "\tformula", status: "active",
  }]);
  assert.match(result, /^\uFEFFID,Name,Email,Mobile,Role,Shop Name,City,State,Status\r\n/);
  assert.ok(result.includes('"0","\'=1+1"'));
  assert.ok(result.includes('"\'+910000000000"'));
  assert.ok(result.includes('"A # ""shop"""'));
  assert.ok(result.includes('"\'  @SUM(1)"'));
  assert.ok(result.includes('"\'\tformula"'));
  assert.ok(result.endsWith('"active"'));
});
