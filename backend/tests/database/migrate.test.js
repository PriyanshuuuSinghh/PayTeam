import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { getPendingMigrations } from '../../database/migrate.js';
import { getMigrationFiles } from '../../database/migrationFiles.js';

const admin = { name: '014_admin_bootstrap.sql', number: 14n, sha256: 'admin-checksum' };
const silver = { name: '014_silver_pg5_checkout_operator.sql', number: 14n, sha256: 'silver-checksum' };
const security = { name: '017_account_security.sql', number: 17n, sha256: 'security-checksum' };
const otp = { name: '018_login_otp_delivery.sql', number: 18n, sha256: 'otp-checksum' };
const applied = [silver, security].map(({ name, sha256 }) => ({ migration: name, sha256 }));

test('plans the missing historical admin bootstrap before the new OTP migration', () => {
  assert.deepEqual(getPendingMigrations([admin, silver, security, otp], applied, new Set()), [admin, otp]);
});

test('stops if the admin bootstrap table exists without its migration record', () => {
  assert.throws(
    () => getPendingMigrations([admin, silver, security, otp], applied, new Set(['admin_bootstrap'])),
    /table exists without its migration record/,
  );
});

test('still rejects other out-of-order migrations and checksum mismatches', () => {
  assert.throws(
    () => getPendingMigrations([admin, silver, security, otp], applied.slice(1), new Set()),
    /Out-of-order pending migration: 014_silver_pg5_checkout_operator.sql/,
  );
  assert.throws(
    () => getPendingMigrations([admin, silver, security, otp], [...applied, { migration: admin.name, sha256: 'different' }], new Set(['admin_bootstrap'])),
    /Migration checksum mismatch: 014_admin_bootstrap.sql/,
  );
});

test('feature folders preserve global order and accept existing history by basename', async () => {
  const files = await getMigrationFiles();
  assert.ok(files.length >= 44);
  assert.equal(files[0].name, '001_initial_schema.sql');
  assert.ok(files.every((file, index) => index === 0 || files[index - 1].number <= file.number));
  assert.deepEqual(files.filter(file => file.number === 14n).map(file => file.name), [admin.name, silver.name]);

  const history = files.map(({ name, sha256 }) => ({ migration: name, sha256 }));
  assert.deepEqual(getPendingMigrations(files, history, new Set(['admin_bootstrap'])), []);
});

test('rejects duplicate migration filenames and numbers across feature folders', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'payteam-migrations-'));
  const auth = path.join(root, 'auth');
  const payments = path.join(root, 'payments');
  await mkdir(auth);
  await mkdir(payments);
  const initial = path.join(auth, admin.name);
  const duplicate = path.join(payments, admin.name);
  const conflict = path.join(payments, '014_another_migration.sql');
  t.after(async () => {
    for (const file of [initial, duplicate, conflict]) {
      await unlink(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    await rmdir(auth);
    await rmdir(payments);
    await rmdir(root);
  });

  await writeFile(initial, 'SELECT 1;\r\n');
  await writeFile(duplicate, 'SELECT 1;\n');
  await assert.rejects(getMigrationFiles(root), /Duplicate migration filename: 014_admin_bootstrap\.sql/);
  await unlink(duplicate);
  await writeFile(conflict, 'SELECT 2;\n');
  await assert.rejects(getMigrationFiles(root), /Duplicate migration number 14/);
});
