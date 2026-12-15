import { getAppConfig } from "../src/config/env.js";
import { getPasswordConfig } from "../src/config/auth.js";
import {
  adminFields,
  AdminInputError,
  validateAdminInput,
} from "../src/modules/admin/admin.validator.js";

async function readJson(stdin) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stdin) {
    bytes += chunk.length;
    if (bytes > 16 * 1024)
      throw new AdminInputError("Bootstrap input exceeds 16 KiB");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new AdminInputError("Bootstrap input must be valid JSON");
  }
}

function validateAnswer(check) {
  return (value) => {
    try {
      check(value);
      return true;
    } catch (error) {
      if (error instanceof AdminInputError) return error.message;
      throw error;
    }
  };
}

async function promptAdmin({ input, password }, output) {
  output.log(
    "=================================\n       PayTeam Admin Setup\n=================================",
  );
  const answers = {};
  for (const [field, message] of [
    ["name", "Enter admin name:"],
    ["email", "Enter email address:"],
    ["mobile", "Enter mobile number:"],
    ["companyName", "Enter company name:"],
  ]) {
    answers[field] = await input({
      message,
      validate: validateAnswer(adminFields[field]),
    });
  }

  while (true) {
    answers.password = await password({
      message: "Enter password:",
      mask: true,
      validate: validateAnswer(adminFields.password),
    });
    const confirmation = await password({
      message: "Confirm password:",
      mask: true,
    });
    if (confirmation === answers.password) return answers;
    output.error("Passwords do not match. Please enter both passwords again.");
  }
}

const conflicts = new Set([
  "Admin bootstrap has already been used",
  "An Admin account already exists",
  "Email or mobile already in use",
  "An account with this email or mobile already exists",
]);

function provisioningError(error) {
  if (error.statusCode === 409 && conflicts.has(error.message))
    return error.message;
  switch (error.code) {
    case "ER_NO_SUCH_TABLE":
    case "ER_BAD_FIELD_ERROR":
      return "Database schema is incomplete. Check backend migrations, including 014_admin_bootstrap.sql.";
    case "ECONNREFUSED":
    case "ECONNRESET":
    case "ETIMEDOUT":
    case "ENOTFOUND":
    case "EAI_AGAIN":
    case "ER_ACCESS_DENIED_ERROR":
    case "ER_BAD_DB_ERROR":
    case "PROTOCOL_CONNECTION_LOST":
      return "Database connection failed. Check database configuration and availability.";
    default:
      return "Admin provisioning failed. Check database configuration, permissions and migrations.";
  }
}

export async function bootstrapAdmin({
  stdin = process.stdin,
  args = process.argv.slice(2),
  output = console,
  prompts,
} = {}) {
  if (args.length) {
    output.error(
      "Command-line arguments are not allowed. Use interactive prompts or JSON via stdin.",
    );
    return 1;
  }

  let input;
  try {
    getAppConfig();
    getPasswordConfig();
    const answers = stdin.isTTY
      ? await promptAdmin(
          prompts ?? (await import("@inquirer/prompts")),
          output,
        )
      : await readJson(stdin);
    input = validateAdminInput(answers);
  } catch (error) {
    if (error.name === "ExitPromptError" || error.name === "AbortPromptError") {
      output.error("Admin setup cancelled.");
      return 130;
    }
    output.error(
      error instanceof AdminInputError
        ? error.message
        : "Unable to read admin input. Check terminal and backend configuration.",
    );
    return 1;
  }

  let pool;
  let exitCode = 0;
  try {
    if (stdin.isTTY) output.log("Creating admin account...");
    pool = (await import("../src/config/db.js")).default;
    const { createAdmin } =
      await import("../src/modules/admin/admin.service.js");
    const admin = await createAdmin(input);
    if (stdin.isTTY) {
      output.log("\u2713 Admin created successfully.");
      output.log(`\u2713 Admin ID: ${admin.id}`);
      output.log("\u2713 Account status: Active");
    } else {
      output.log(`Admin created (ID ${admin.id}).`);
    }
  } catch (error) {
    output.error(provisioningError(error));
    exitCode = 1;
  } finally {
    try {
      await pool?.end();
    } catch {
      output.error("Unable to close the database pool.");
      exitCode = 1;
    }
  }
  return exitCode;
}
