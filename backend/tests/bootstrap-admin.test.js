import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import "../src/modules/auth/setupEnv.js";
import * as inquirer from "@inquirer/prompts";
import bcrypt from "bcryptjs";
import pool from "../src/config/db.js";
import { bootstrapAdmin } from "../scripts/bootstrap-admin.cli.js";

const admin = {
  name: " Test Admin ",
  email: " ADMIN@example.org ",
  mobile: "98765-43210",
  companyName: " Test Company ",
  password: "synthetic-only-password",
};
const json = JSON.stringify(admin);
const hash = "synthetic-hash";
const privateDetail = "private database detail";

function setup(t, mode = "success") {
  const events = [];
  const lines = [];
  const output = {
    log: (line) => lines.push(line),
    error: (line) => lines.push(line),
  };
  const connection = {
    beginTransaction: async () => events.push("begin"),
    commit: async () => events.push("commit"),
    rollback: async () => events.push("rollback"),
    release: () => events.push("release"),
    async execute(sql, params) {
      if (sql.includes("INSERT INTO admin_bootstrap")) {
        events.push("claim");
        if (mode === "consumed")
          throw Object.assign(new Error(privateDetail), {
            code: "ER_DUP_ENTRY",
          });
        return [{}];
      }
      if (sql.includes("WHERE role_id"))
        return [mode === "existing" ? [{ id: 1 }] : []];
      if (sql.includes("FROM companies")) {
        assert.deepEqual(params, ["Test Company"]);
        return [[{ id: 2 }]];
      }
      if (sql.includes("WHERE email"))
        return [mode === "duplicate" ? [{ id: 3 }] : []];
      assert.match(sql, /INSERT INTO users/);
      assert.deepEqual(params, [
        "Test Admin",
        "admin@example.org",
        "+919876543210",
        2,
        hash,
      ]);
      events.push("insert");
      return [{ insertId: 42 }];
    },
  };
  t.mock.method(bcrypt, "hash", async (value) => {
    assert.equal(value, admin.password);
    events.push("hash");
    return hash;
  });
  t.mock.method(pool, "getConnection", async () => {
    events.push("connect");
    if (mode instanceof Error) throw mode;
    return connection;
  });
  t.mock.method(pool, "end", async () => {
    events.push("end");
    if (mode === "closeFailure") throw new Error(privateDetail);
  });
  t.after(() => {
    for (const secret of [
      admin.password,
      "wrong-confirmation",
      hash,
      privateDetail,
      process.env.DB_PASSWORD,
    ]) {
      assert.ok(!lines.join("").includes(secret), "sensitive output detected");
    }
  });

  function run(options) {
    return bootstrapAdmin({ args: [], output, ...options });
  }
  function pipe(data, args = []) {
    return run({ stdin: Readable.from([Buffer.from(data)]), args });
  }
  function interactive(answers) {
    // Drive real Inquirer prompts with isolated terminal streams.
    function prompt(ask) {
      return async (config) => {
        const input = new PassThrough();
        const terminal = new PassThrough();
        terminal.on("data", (data) => lines.push(data.toString()));
        const result = ask(config, { input, output: terminal });
        const attempts = answers.shift();
        if (Array.isArray(attempts)) {
          input.write(attempts[0] + "\r");
          // Inquirer retains rejected text. Wait for validation before continuing.
          await new Promise(setImmediate);
          input.write(attempts[1] + "\r");
        } else {
          input.write(attempts === null ? "\x03" : attempts + "\r");
        }
        return result;
      };
    }
    return run({
      stdin: { isTTY: true },
      prompts: {
        input: prompt(inquirer.input),
        password: prompt(inquirer.password),
      },
    });
  }
  return { pipe, interactive, events, lines };
}

test("interactive setup corrects invalid fields and retries both masked passwords", async (t) => {
  const { interactive, events, lines } = setup(t);
  const code = await interactive([
    ["", admin.name],
    [" ADMIN", "@example.org "],
    ["987", "65-43210"],
    ["", admin.companyName],
    [admin.password.slice(0, 4), admin.password.slice(4)],
    "wrong-confirmation",
    admin.password,
    admin.password,
  ]);
  assert.equal(code, 0);
  assert.deepEqual(events, [
    "connect",
    "begin",
    "claim",
    "hash",
    "insert",
    "commit",
    "release",
    "end",
  ]);
  const text = lines.join("\n");
  for (const message of [
    "Admin name must",
    "Invalid email",
    "Invalid mobile",
    "Company name must",
    "Password must",
    "Passwords do not match",
    "*****",
    "Admin created successfully",
    "Admin ID: 42",
    "Account status: Active",
  ]) {
    assert.ok(text.includes(message), message);
  }
});

test("Ctrl+C at confirmation cancels before opening the database", async (t) => {
  const { interactive, events, lines } = setup(t);
  assert.equal(await interactive([...Object.values(admin), null]), 130);
  assert.match(lines.at(-1), /cancelled/);
  assert.deepEqual(events, []);
});

test("piped JSON accepts exactly 16 KiB and preserves automation output", async (t) => {
  const { pipe, lines, events } = setup(t);
  assert.equal(await pipe(json.padEnd(16384)), 0);
  assert.deepEqual(lines, ["Admin created (ID 42)."]);
  assert.deepEqual(events.slice(-3), ["commit", "release", "end"]);
});

test("invalid JSON, oversized input, invalid fields and arguments never connect", async (t) => {
  const { pipe, lines, events } = setup(t);
  assert.equal(await pipe("{" + admin.password), 1);
  assert.match(lines.at(-1), /valid JSON/);
  assert.equal(await pipe(json.padEnd(16385)), 1);
  assert.match(lines.at(-1), /16 KiB/);
  assert.equal(await pipe(JSON.stringify({ ...admin, mobile: 123 })), 1);
  assert.match(lines.at(-1), /strings/);
  assert.equal(await pipe(json, [admin.password]), 1);
  assert.match(lines.at(-1), /arguments/);
  assert.deepEqual(events, []);
});

for (const [mode, message] of [
  ["consumed", /already been used/],
  ["existing", /Admin account already exists/],
  ["duplicate", /Email or mobile already in use/],
]) {
  test(`bootstrap rolls back and closes the pool for ${mode}`, async (t) => {
    const { pipe, lines, events } = setup(t, mode);
    assert.equal(await pipe(json), 1);
    assert.match(lines[0], message);
    assert.deepEqual(events, [
      "connect",
      "begin",
      "claim",
      "rollback",
      "release",
      "end",
    ]);
  });
}

for (const [code, message] of [
  ["ECONNREFUSED", /connection failed/],
  ["ER_NO_SUCH_TABLE", /014_admin_bootstrap/],
  ["UNKNOWN", /provisioning failed/],
]) {
  test(`sanitizes ${code} and closes the pool`, async (t) => {
    const error = Object.assign(new Error(privateDetail), {
      code,
      statusCode: 409,
    });
    const { pipe, lines, events } = setup(t, error);
    assert.equal(await pipe(json), 1);
    assert.match(lines[0], message);
    assert.deepEqual(events, ["connect", "end"]);
  });
}

test("pool shutdown failure preserves the committed account result and hides details", async (t) => {
  const { pipe, lines, events } = setup(t, "closeFailure");
  assert.equal(await pipe(json), 1);
  assert.deepEqual(lines, [
    "Admin created (ID 42).",
    "Unable to close the database pool.",
  ]);
  assert.deepEqual(events.slice(-3), ["commit", "release", "end"]);
});
