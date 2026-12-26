import assert from "node:assert/strict";
import { test } from "node:test";
import {
  payinServicePermission,
  effectiveServiceStatusSql,
} from "../src/modules/scheme-management/serviceAvailability.js";

test("untouched migration seeds do not override existing published gateway status", () => {
  assert.equal(
    payinServicePermission({ status: 1 }, { status: 0, revision: "0" }),
    1,
  );
  assert.equal(
    payinServicePermission({ status: 0 }, { status: 1, revision: "0" }),
    0,
  );
  assert.equal(payinServicePermission({ status: 1 }, null), 1);
});
test("explicit toggles override published flags without changing pricing versions", () => {
  assert.equal(
    payinServicePermission({ status: 1 }, { status: 0, revision: "1" }),
    0,
  );
  assert.equal(
    payinServicePermission({ status: 0 }, { status: 1, revision: "2" }),
    1,
  );
  assert.equal(payinServicePermission(null, { status: 1, revision: "2" }), 1);
});
test("shared lookup preserves DMT and legacy Add Money behavior", () => {
  const sql = effectiveServiceStatusSql("service", "link", "live");
  assert.match(
    sql,
    /service.code = 'DMT' THEN COALESCE\(live.status,link.status\)/,
  );
  assert.match(
    sql,
    /service.code <> 'ADD_MONEY' AND live.revision > 0 AND link.service_id IS NOT NULL/,
  );
  assert.match(sql, /THEN live.status ELSE link.status END/);
});

test("BBPS 1 and BBPS 2 have no legacy fallback to a published flag", () => {
  assert.match(effectiveServiceStatusSql("service", "link", "live"), /service.code IN \('BBPS','BBPS_2'\) THEN COALESCE\(live.status,0\)/);
});
