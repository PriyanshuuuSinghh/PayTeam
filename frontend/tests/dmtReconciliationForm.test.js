import assert from "node:assert/strict";
import test from "node:test";
import { canSubmitDmtReconciliation } from "../src/myapp/admin/components/dmtReconciliationForm.js";

test("wallet resolution requires an explicit dashboard check and exact request ID", () => {
  const row = {
    source: "WALLET",
    status: "UNKNOWN",
    requestId: "request-123",
    reconciliationAvailable: true,
  };
  const fields = {
    checked: true,
    requestId: "request-123",
    status: "SUCCESS",
    evidenceReference: "dashboard-123",
    utr: "BANK1234",
  };
  assert.equal(canSubmitDmtReconciliation(row, fields), true);
  assert.equal(
    canSubmitDmtReconciliation(row, { ...fields, requestId: "request-124" }),
    false,
  );
  assert.equal(
    canSubmitDmtReconciliation(row, { ...fields, checked: false }),
    false,
  );
  assert.equal(canSubmitDmtReconciliation(row, { ...fields, utr: "" }), false);
  assert.equal(
    canSubmitDmtReconciliation({ ...row, status: "SUCCESS" }, fields),
    false,
  );
  assert.equal(
    canSubmitDmtReconciliation(
      { ...row, source: "DEVELOPMENT_TEST", reconciliationAvailable: false },
      fields,
    ),
    false,
  );
  assert.equal(
    canSubmitDmtReconciliation(row, { ...fields, status: "FAILED", utr: "" }),
    true,
  );
});
