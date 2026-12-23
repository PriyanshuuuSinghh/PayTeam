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
