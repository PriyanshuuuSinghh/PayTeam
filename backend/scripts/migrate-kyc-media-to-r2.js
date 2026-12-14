import "../src/config/env.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, existsSync, readFileSync, appendFileSync, openSync, closeSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import pool from "../src/config/db.js";
import getCloudinary from "../src/config/cloudinary.js";
import { getR2, getR2Config, getKycStorageProvider } from "../src/config/r2.js";

const formats = {
  "image/jpeg": ["image", "jpg"],
  "image/png": ["image", "png"],
  "image/webp": ["image", "webp"],
  "video/mp4": ["video", "mp4"],
  "video/quicktime": ["video", "mov"],
  "video/webm": ["video", "webm"],
};
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const confirmed = args.includes("--private-bucket-confirmed");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function expectedSize(row) {
  const size = Number(row.file_size_bytes);
  if (!Number.isSafeInteger(size) || size < 1 || size > 20 * 1024 * 1024) {
    throw new Error("Unsupported recorded file size");
  }
  return size;
}

async function readExact(body, expected) {
  if (!body) throw new Error("Missing object body");
  const chunks = [];
  let length = 0;
  for await (const chunk of body) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > expected) throw new Error("Object exceeds recorded size");
    chunks.push(bytes);
  }
  if (length !== expected) throw new Error("Recorded size does not match object");
  return Buffer.concat(chunks, length);
}

async function inventory() {
  const [rows] = await pool.query(
    "SELECT CAST(id AS CHAR) AS id, asset_type, storage_provider, storage_key, mime_type, file_size_bytes FROM media_assets ORDER BY id"
  );
  return rows;
}

let context;
let lock;
let lockPath;
let currentId;
let stage = "Inventory";

try {
  if (args.some((arg) => !["--apply", "--private-bucket-confirmed"].includes(arg)) ||
      (confirmed && !apply)) throw new Error("Invalid arguments");

  const rows = await inventory();
  const legacy = rows.filter((row) => row.storage_provider === "cloudinary");
  const existing = rows.filter((row) => row.storage_provider === "r2");
  if (legacy.length + existing.length !== rows.length) throw new Error("Unknown storage provider exists");
  console.log("Cloudinary records:", legacy.length);
  console.log("R2 records:", existing.length);

  if (!apply) {
    console.log("Dry run only. No objects or database references changed.");
  } else {
    stage = "Private destination verification";
    // The explicit confirmation is an operator attestation, not an automated
    // privacy audit. Never migrate into a known public destination.
    if (!confirmed || process.env.CLOUDFLARE_R2_PUBLIC_URL?.trim() ||
        getKycStorageProvider() !== "r2") {
      throw new Error("Private destination and R2 selection required");
    }
    const config = getR2Config();
    context = await getR2();
    const { client, sdk, bucket } = context;
    const send = (command) => client.send(command, { abortSignal: AbortSignal.timeout(60000) });
    const readR2 = async (key, size) => {
      const object = await send(new sdk.GetObjectCommand({ Bucket: bucket, Key: key }));
      return readExact(object.Body, size);
    };

    // Before a new bucket can be used, all existing R2 references must also
    // resolve there. A missing object is a hard stop, never a silent reset.
    stage = "Existing R2 records verification";
    for (const row of existing) {
      currentId = row.id;
      await readR2(row.storage_key, expectedSize(row));
    }

    stage = "Local migration journal";
    currentId = undefined;
    const dir = resolve(".local");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    lockPath = resolve(dir, "r2-media-migration.lock");
    lock = openSync(lockPath, "wx", 0o600);
    const journal = resolve(dir, "r2-media-migration.jsonl");
    const entries = new Map();
    if (existsSync(journal)) {
      for (const line of readFileSync(journal, "utf8").split("\n").filter(Boolean)) {
        const entry = JSON.parse(line);
        if (entry.bucket !== bucket || entry.endpoint !== config.endpoint) {
          throw new Error("Migration journal belongs to a different destination");
        }
        if (entries.has(entry.id)) throw new Error("Duplicate journal entry");
        entries.set(entry.id, entry);
      }
    }

    for (const row of legacy) {
      currentId = row.id;
      const size = expectedSize(row);
      const format = formats[row.mime_type];
      if (!format || !["selfie", "shop_image", "consent_video"].includes(row.asset_type)) {
        throw new Error("Unsupported media type");
      }

      stage = "Source download";
      const source = getCloudinary().utils.private_download_url(row.storage_key, format[1], {
        resource_type: format[0],
        type: "authenticated",
        expires_at: Math.floor(Date.now() / 1000) + 300,
      });
      const response = await fetch(source, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Source download failed");
      }
      const bytes = await readExact(response.body, size);
      const digest = hash(bytes);

      stage = "Journal entry";
      let entry = entries.get(row.id);
      if (entry) {
        if (entry.oldKey !== row.storage_key || entry.sha256 !== digest ||
            entry.size !== size || entry.mime !== row.mime_type) {
          throw new Error("Source differs from migration journal");
        }
      } else {
        entry = {
          id: row.id, oldKey: row.storage_key,
          newKey: `payteam/kyc/${row.asset_type}-${randomUUID()}`,
          bucket, endpoint: config.endpoint, sha256: digest, size, mime: row.mime_type,
        };
        // Persist mapping before the copy, so reruns reuse the exact key.
        appendFileSync(journal, JSON.stringify(entry) + "\n", { mode: 0o600, flush: true });
        entries.set(row.id, entry);
      }

      stage = "Destination copy";
      try {
        await send(new sdk.PutObjectCommand({
          Bucket: bucket, Key: entry.newKey, Body: bytes,
          ContentType: row.mime_type, CacheControl: "private, no-store",
          IfNoneMatch: "*",
        }));
      } catch (error) {
        // A pre-existing key may be a verified copy from a prior interrupted run.
        // Never overwrite it; the read-back verification below must pass.
        if (error?.$metadata?.httpStatusCode !== 412) throw error;
      }

      stage = "Destination integrity verification";
      const copied = await readR2(entry.newKey, size);
      if (hash(copied) !== digest) throw new Error("SHA-256 verification failed");

      stage = "Conditional database reference update";
      const [result] = await pool.execute(
        "UPDATE media_assets SET storage_provider = 'r2', storage_key = ? WHERE id = ? AND storage_provider = 'cloudinary' AND BINARY storage_key = BINARY ? AND mime_type = ? AND file_size_bytes = ?",
        [entry.newKey, row.id, row.storage_key, row.mime_type, size],
      );
      if (result.affectedRows !== 1) throw new Error("Media record changed during migration");
      console.log("Verified and migrated asset ID:", row.id);
    }

    stage = "Final inventory";
    currentId = undefined;
    const finalRows = await inventory();
    const remaining = finalRows.filter((row) => row.storage_provider !== "r2").length;
    console.log("Non-R2 records remaining:", remaining);
    console.log("R2 records:", finalRows.length - remaining);
    if (remaining !== 0) throw new Error("Migration incomplete");
    console.log("All database media references now use R2. Source objects retained.");
  }
} catch (error) {
  console.error("Migration stopped at:", stage, currentId ? "asset ID " + currentId : "");
  console.error("Error type:", error?.name || "Error");
  if (Number.isInteger(error?.$metadata?.httpStatusCode)) {
    console.error("HTTP status:", error.$metadata.httpStatusCode);
  }
  // Never print signed URLs, credentials, raw SQL/provider errors or object keys.
  console.error("Review the migration guide and resolve the failure before retrying.");
  process.exitCode = 1;
} finally {
  if (lock !== undefined) {
    closeSync(lock);
    unlinkSync(lockPath);
  }
  context?.client.destroy();
  await pool.end();
}
