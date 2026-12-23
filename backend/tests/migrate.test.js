import assert from "node:assert/strict";
import { test } from "node:test";
import { getPendingMigrations } from "../database/migrate.js";

const admin = {
  name: "014_admin_bootstrap.sql",
  number: 14n,
  sha256: "admin-checksum",
};
const silver = {
  name: "014_silver_pg5_checkout_operator.sql",
  number: 14n,
  sha256: "silver-checksum",
};
const security = {
  name: "017_account_security.sql",
  number: 17n,
  sha256: "security-checksum",
};
const otp = {
  name: "018_login_otp_delivery.sql",
  number: 18n,
  sha256: "otp-checksum",
};
const applied = [silver, security].map(({ name, sha256 }) => ({
  migration: name,
  sha256,
}));

test("plans the missing historical admin bootstrap before the new OTP migration", () => {
  assert.deepEqual(
    getPendingMigrations([admin, silver, security, otp], applied, new Set()),
    [admin, otp],
  );
});

test("stops if the admin bootstrap table exists without its migration record", () => {
  assert.throws(
    () =>
      getPendingMigrations(
        [admin, silver, security, otp],
        applied,
        new Set(["admin_bootstrap"]),
      ),
    /table exists without its migration record/,
  );
});

test("still rejects other out-of-order migrations and checksum mismatches", () => {
  assert.throws(
    () =>
      getPendingMigrations(
        [admin, silver, security, otp],
        applied.slice(1),
        new Set(),
      ),
    /Out-of-order pending migration: 014_silver_pg5_checkout_operator.sql/,
  );
  assert.throws(
    () =>
      getPendingMigrations(
        [admin, silver, security, otp],
        [...applied, { migration: admin.name, sha256: "different" }],
        new Set(["admin_bootstrap"]),
      ),
    /Migration checksum mismatch: 014_admin_bootstrap.sql/,
  );
});

test("plans the unapplied 060 admin operations migration after restored 052–059 history", () => {
  const restored = [
    "052_security_logs.sql",
    "053_security_log_hardening.sql",
    "054_bbps_failure_refunds.sql",
    "055_bbps_refund_eligibility.sql",
    "056_dmt_v3_recipients.sql",
    "057_dmt_v3_beneficiaries.sql",
    "058_dmt1_retire_unfunded_execution.sql",
    "059_dmt1_confirmed_preview.sql",
  ].map((name) => ({
    name,
    number: BigInt(name.slice(0, 3)),
    sha256: `fixture-${name}`,
  }));
  const records = restored.map(({ name, sha256 }) => ({
    migration: name,
    sha256,
  }));
  const operations = {
    name: "060_admin_operations.sql",
    number: 60n,
    sha256: "operations-checksum",
  };
  assert.deepEqual(
    getPendingMigrations([...restored, operations], records, new Set()),
    [operations],
  );
  assert.throws(
    () => getPendingMigrations([operations], records, new Set()),
    /Applied migration files are missing/,
  );
  assert.throws(
    () =>
      getPendingMigrations(
        [...restored, operations],
        [...records.slice(0, -1), { ...records.at(-1), sha256: "different" }],
        new Set(),
      ),
    /Migration checksum mismatch: 059_dmt1_confirmed_preview.sql/,
  );
});
