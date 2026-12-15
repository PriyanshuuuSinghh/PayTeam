import { stdin } from "node:process";
import { getAppConfig } from "../src/config/env.js";
import { validateAdminInput } from "../src/modules/admin/admin.validator.js";

async function readInput() {
  if (stdin.isTTY || process.argv.length !== 2) {
    throw new Error("Pass the bootstrap JSON through standard input only");
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stdin) {
    bytes += chunk.length;
    if (bytes > 16 * 1024) throw new Error("Bootstrap input exceeds 16 KiB");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("Bootstrap input must be valid JSON");
  }
}

async function bootstrap() {
  let input;
  try {
    getAppConfig();
    input = validateAdminInput(await readInput());
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }

  let pool;
  try {
    pool = (await import("../src/config/db.js")).default;
    const { createAdmin } =
      await import("../src/modules/admin/admin.service.js");
    const admin = await createAdmin(input);
    console.log(`Admin created (ID ${admin.id}).`);
  } catch (error) {
    console.error(
      error.statusCode === 409
        ? error.message
        : "Admin provisioning failed. Check database configuration, permissions and migrations.",
    );
    process.exitCode = 1;
  } finally {
    await pool?.end();
  }
}

await bootstrap();
