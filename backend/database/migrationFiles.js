import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const migrationDirectory = fileURLToPath(new URL('./migrations/', import.meta.url));

// These migrations were released on separate branches with the same number.
export const ADMIN_BOOTSTRAP_MIGRATION = '014_admin_bootstrap.sql';
const HISTORICAL_014 = new Set([ADMIN_BOOTSTRAP_MIGRATION, '014_silver_pg5_checkout_operator.sql']);

async function* sqlFiles(folder) {
  const entries = await fs.readdir(folder, { withFileTypes: true });
  for (const entry of entries) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) yield* sqlFiles(file);
    else if (entry.isFile() && /\.sql$/i.test(entry.name)) yield file;
  }
}

export async function getMigrationFiles(folder = migrationDirectory) {
  const files = [];
  const names = new Set();
  const numbers = new Map();
  for await (const file of sqlFiles(folder)) {
    // The basename is the database history key. Its folder can change.
    const name = path.basename(file);
    const match = /^(\d+)_[a-z0-9_]+\.sql$/.exec(name);
    if (!match || BigInt(match[1]) === 0n) {
      throw new Error(`Invalid SQL migration filename: ${name}. Expected a positive number followed by an underscore and name.`);
    }
    if (names.has(name)) throw new Error(`Duplicate migration filename: ${name}.`);
    names.add(name);

    const number = BigInt(match[1]);
    const previous = numbers.get(number);
    if (previous && !(HISTORICAL_014.has(previous) && HISTORICAL_014.has(name))) {
      throw new Error(`Duplicate migration number ${number}: ${previous}, ${name}.`);
    }
    numbers.set(number, name);
    files.push({ file, name, number });
  }
  if (!files.length) throw new Error('No numbered SQL migrations found.');
  files.sort((left, right) => left.number === right.number
    ? left.name.localeCompare(right.name)
    : left.number < right.number ? -1 : 1);
  return Promise.all(files.map(async ({ file, name, number }) => {
    // Normalize CRLF so Windows checkout does not change the checksum.
    const sql = (await fs.readFile(file, 'utf8')).replace(/\r\n/g, '\n');
    return { name, number, sql, sha256: createHash('sha256').update(sql).digest('hex') };
  }));
}
