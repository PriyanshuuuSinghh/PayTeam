import assert from "node:assert/strict";
import { test } from "node:test";
import "../src/modules/auth/setupEnv.js";
import bcrypt from "bcryptjs";
import pool from "../src/config/db.js";
import { getAuthConfig } from "../src/config/auth.js";
import { validateAdminInput } from "../src/modules/admin/admin.validator.js";
import registrationOtpStore from "../src/modules/auth/registrationOtpStore.js";
import app from "../src/app.js";
import { createAdmin } from "../src/modules/admin/admin.service.js";
import authService from "../src/modules/auth/auth.service.js";
import authModel from "../src/modules/auth/auth.model.js";

function runAdminValidator(body) {
  const req = { body };
  try {
    req.adminInput = validateAdminInput(body);
    return { req, responseStatus: null, nextCalled: true };
  } catch (error) {
    return { req, responseStatus: 400, responseData: { message: error.message }, nextCalled: false };
  }
}

test("the application returns 404 for the former admin bootstrap endpoint", async (t) => {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve, reject) => server.once("listening", resolve).once("error", reject));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/create`, { method: "POST" });
  assert.equal(response.status, 404);
  await response.text();
});

test("a consumed bootstrap slot aborts before any account or company writes", async (t) => {
  const operations = [];
  t.mock.method(pool, "getConnection", async () => ({
    beginTransaction: async () => operations.push("begin"),
    execute: async (sql) => {
      operations.push(sql);
      throw Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY" });
    },
    rollback: async () => operations.push("rollback"),
    release: () => operations.push("release"),
  }));
  await assert.rejects(createAdmin({}), { statusCode: 409, message: "Admin bootstrap has already been used" });
  assert.deepEqual(operations, ["begin", "INSERT INTO admin_bootstrap (id) VALUES (1)", "rollback", "release"]);
});

test("admin.controller: normalizes all Indian mobile formats to canonical +91XXXXXXXXXX", () => {
  const formats = [
    "9876543210",
    "09876543210",
    "919876543210",
    "+919876543210",
  ];

  for (const rawMobile of formats) {
    const { req, nextCalled, responseStatus } = runAdminValidator({
      name: "Super Admin",
      email: "admin@example.com",
      mobile: rawMobile,
      companyName: "AquaPay Inc",
      password: "password123",
    });

    assert.equal(nextCalled, true);
    assert.equal(responseStatus, null);
    assert.equal(req.adminInput.mobile, "+919876543210");
  }
});

test("admin.controller: rejects invalid mobile numbers", () => {
  const invalidNumbers = [
    "5876543210",
    "12345",
    "abcdefghij",
    "0000000000",
  ];

  for (const mobile of invalidNumbers) {
    const { nextCalled, responseStatus, responseData } = runAdminValidator({
      name: "Super Admin",
      email: "admin@example.com",
      mobile,
      companyName: "AquaPay Inc",
      password: "password123",
    });

    assert.equal(nextCalled, false);
    assert.equal(responseStatus, 400);
    assert.equal(responseData.message, "Invalid mobile number");
  }
});

test("admin.controller: rejects non-string mobile input", () => {
  const { nextCalled, responseStatus, responseData } = runAdminValidator({
    name: "Super Admin",
    email: "admin@example.com",
    mobile: 9876543210,
    companyName: "AquaPay Inc",
    password: "password123",
  });

  assert.equal(nextCalled, false);
  assert.equal(responseStatus, 400);
  assert.equal(responseData.message, "All fields must be strings");
});

test("admin.controller: validates password bounds including multibyte characters", () => {
  // Shorter than 8 characters
  const shortResult = runAdminValidator({
    name: "Super Admin",
    email: "admin@example.com",
    mobile: "9876543210",
    companyName: "AquaPay Inc",
    password: "short",
  });
  assert.equal(shortResult.nextCalled, false);
  assert.equal(shortResult.responseStatus, 400);
  assert.equal(shortResult.responseData.message, "Password must be at least 8 characters");

  // Exceeding 72 UTF-8 bytes (ASCII 73 chars)
  const longResult = runAdminValidator({
    name: "Super Admin",
    email: "admin@example.com",
    mobile: "9876543210",
    companyName: "AquaPay Inc",
    password: "a".repeat(73),
  });
  assert.equal(longResult.nextCalled, false);
  assert.equal(longResult.responseStatus, 400);
  assert.equal(longResult.responseData.message, "Password must not exceed 72 bytes");

  // Multibyte exceeding 72 UTF-8 bytes (25 * 3 = 75 bytes)
  const multibyteLong = runAdminValidator({
    name: "Super Admin",
    email: "admin@example.com",
    mobile: "9876543210",
    companyName: "AquaPay Inc",
    password: "₹".repeat(25),
  });
  assert.equal(multibyteLong.nextCalled, false);
  assert.equal(multibyteLong.responseStatus, 400);
  assert.equal(multibyteLong.responseData.message, "Password must not exceed 72 bytes");

  // Valid multibyte password within 72 bytes
  const multibyteValid = runAdminValidator({
    name: "Super Admin",
    email: "admin@example.com",
    mobile: "9876543210",
    companyName: "AquaPay Inc",
    password: "Admin🔑Password123",
  });
  assert.equal(multibyteValid.nextCalled, true);
  assert.equal(multibyteValid.responseStatus, null);
  assert.equal(multibyteValid.req.adminInput.password, "Admin🔑Password123");
});

test("admin.service: normalizes mobile number across formats before duplicate check and insertion", async () => {
  const originalGetConnection = pool.getConnection;

  try {
    const formats = ["9876543210", "09876543210", "919876543210", "+919876543210"];

    for (const rawMobile of formats) {
      let duplicateCheckedMobile = null;
      let insertedMobile = null;

      const mockConnection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (sql, params) => {
          if (sql.includes("FROM users WHERE role_id = 1")) {
            return [[]]; // No existing admin
          }
          if (sql.includes("FROM companies WHERE name = ?")) {
            return [[{ id: 1 }]]; // Existing company
          }
          if (sql.includes("FROM users WHERE email = ? OR mobile = ?")) {
            duplicateCheckedMobile = params[1];
            return [[]]; // No duplicate
          }
          if (sql.includes("INSERT INTO users")) {
            insertedMobile = params[2];
            return [{ insertId: 1 }];
          }
          return [[]];
        },
      };

      pool.getConnection = async () => mockConnection;

      const admin = await createAdmin({
        name: "Super Admin",
        email: "admin@example.com",
        mobile: rawMobile,
        companyName: "AquaPay Inc",
        password: "password123",
      });

      assert.equal(admin.id, 1);
      assert.equal(duplicateCheckedMobile, "+919876543210");
      assert.equal(insertedMobile, "+919876543210");
    }
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test("admin.service: detects duplicate mobile across different formats", async () => {
  const originalGetConnection = pool.getConnection;

  try {
    const rawFormats = ["9876543210", "09876543210", "919876543210", "+919876543210"];

    for (const rawMobile of rawFormats) {
      const mockConnection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (sql, params) => {
          if (sql.includes("FROM users WHERE role_id = 1")) {
            return [[]]; // No existing admin
          }
          if (sql.includes("FROM companies WHERE name = ?")) {
            return [[{ id: 1 }]]; // Existing company
          }
          if (sql.includes("FROM users WHERE email = ? OR mobile = ?")) {
            // Existing user has canonical +919876543210
            if (params[1] === "+919876543210") {
              return [[{ id: 10 }]];
            }
            return [[]];
          }
          return [[]];
        },
      };

      pool.getConnection = async () => mockConnection;

      await assert.rejects(
        createAdmin({
          name: "Super Admin",
          email: "admin@example.com",
          mobile: rawMobile,
          companyName: "AquaPay Inc",
          password: "password123",
        }),
        (error) => {
          assert.equal(error.statusCode, 409);
          assert.equal(error.message, "Email or mobile already in use");
          return true;
        },
      );
    }
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test("admin.service: validates password and uses configured bcrypt salt rounds before hashing", async () => {
  const originalGetConnection = pool.getConnection;
  const originalHash = bcrypt.hash;

  try {
    const mockConnection = {
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release: () => {},
      execute: async (sql) => {
        if (sql.includes("FROM users WHERE role_id = 1")) {
          return [[]]; // No existing admin
        }
        if (sql.includes("FROM companies WHERE name = ?")) {
          return [[{ id: 1 }]];
        }
        if (sql.includes("FROM users WHERE email = ? OR mobile = ?")) {
          return [[]];
        }
        if (sql.includes("INSERT INTO users")) {
          return [{ insertId: 1 }];
        }
        return [[]];
      },
    };

    pool.getConnection = async () => mockConnection;

    let hashCalled = false;
    let usedSaltRounds = null;
    bcrypt.hash = async (password, rounds) => {
      hashCalled = true;
      usedSaltRounds = rounds;
      return "mocked-admin-hash";
    };

    // 1. Password shorter than 8 characters rejected before hashing
    await assert.rejects(
      createAdmin({
        name: "Super Admin",
        email: "admin@example.com",
        mobile: "9876543210",
        companyName: "AquaPay Inc",
        password: "short",
      }),
      (err) => {
        assert.equal(err.statusCode, 400);
        assert.equal(err.message, "Password must be at least 8 characters");
        return true;
      },
    );
    assert.equal(hashCalled, false);

    // 2. Password exceeding 72 UTF-8 bytes rejected before hashing
    await assert.rejects(
      createAdmin({
        name: "Super Admin",
        email: "admin@example.com",
        mobile: "9876543210",
        companyName: "AquaPay Inc",
        password: "x".repeat(73),
      }),
      (err) => {
        assert.equal(err.statusCode, 400);
        assert.equal(err.message, "Password must not exceed 72 bytes");
        return true;
      },
    );
    assert.equal(hashCalled, false);

    // 3. Multibyte password exceeding 72 bytes rejected before hashing
    await assert.rejects(
      createAdmin({
        name: "Super Admin",
        email: "admin@example.com",
        mobile: "9876543210",
        companyName: "AquaPay Inc",
        password: "₹".repeat(25),
      }),
      (err) => {
        assert.equal(err.statusCode, 400);
        assert.equal(err.message, "Password must not exceed 72 bytes");
        return true;
      },
    );
    assert.equal(hashCalled, false);

    // 4. Valid password hashes with configured bcryptSaltRounds
    const admin = await createAdmin({
      name: "Super Admin",
      email: "admin@example.com",
      mobile: "9876543210",
      companyName: "AquaPay Inc",
      password: "StrongAdminPassword123",
    });

    assert.equal(admin.id, 1);
    assert.equal(hashCalled, true);
    assert.equal(usedSaltRounds, getAuthConfig().bcryptSaltRounds);
  } finally {
    pool.getConnection = originalGetConnection;
    bcrypt.hash = originalHash;
  }
});


test("bcrypt configuration is consistent across Admin creation and public registration", async (t) => {
  const previousEnv = {
    APP_ENV: process.env.APP_ENV,
    NODE_ENV: process.env.NODE_ENV,
    DB_HOST: process.env.DB_HOST,
    PAYTEAM_REGISTRATION_CONSOLE_OTP: process.env.PAYTEAM_REGISTRATION_CONSOLE_OTP,
    MOBIROUTE_REGISTRATION_TEMPLATE_ID: process.env.MOBIROUTE_REGISTRATION_TEMPLATE_ID,
    MOBIROUTE_REGISTRATION_OTP_TEMPLATE: process.env.MOBIROUTE_REGISTRATION_OTP_TEMPLATE,
  };

  Object.assign(process.env, {
    APP_ENV: "development",
    NODE_ENV: "development", DB_HOST: "127.0.0.1", PAYTEAM_REGISTRATION_CONSOLE_OTP: "true",
  });
  delete process.env.MOBIROUTE_REGISTRATION_TEMPLATE_ID;
  delete process.env.MOBIROUTE_REGISTRATION_OTP_TEMPLATE;

  t.after(() => {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  t.mock.method(console, "info", () => {});

  t.mock.method(pool, "getConnection", async () => ({
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql) => {
      if (sql.includes("FROM users WHERE role_id = 1")) return [[]];
      if (sql.includes("FROM companies WHERE name = ?")) return [[{ id: 1 }]];
      if (sql.includes("FROM users WHERE email = ? OR mobile = ?")) return [[]];
      if (sql.includes("INSERT INTO users")) return [{ insertId: 1 }];
      return [[]];
    },
  }));

  const capturedRounds = [];

  t.mock.method(bcrypt, "hash", async (_password, rounds) => {
    capturedRounds.push(rounds);
    return "mock-hash";
  });

  t.mock.method(authModel, "checkRegistrationDuplicate", async () => null);

  const registrationToken = "a".repeat(43);
  let pendingDetails;

  t.mock.method(registrationOtpStore, "issue", async (details) => {
    assert.equal(details.passwordHash, "mock-hash");
    assert.equal(details.password, undefined);
    pendingDetails = details;

    return {
      registrationToken,
      mobile: details.mobile,
      otp: "123456",
    };
  });

  t.mock.method(registrationOtpStore, "confirmDelivery", async () => 299);

  t.mock.method(registrationOtpStore, "verify", async (token, otp) => {
    assert.equal(token, registrationToken);
    assert.equal(otp, "123456");
    return pendingDetails;
  });

  const create = t.mock.method(
    authModel,
    "registerCustomer",
    async (details) => {
      assert.equal(details.passwordHash, "mock-hash");
      assert.equal(details.mobileVerified, true);
      return { id: 10 };
    }
  );

  await createAdmin({
    name: "Admin",
    email: "admin@example.test",
    mobile: "9876543210",
    companyName: "PayTeam",
    password: "Password123",
  });

  const challenge = await authService.register({
    name: "Customer",
    email: "customer@example.test",
    mobile: "+919876543211",
    password: "Password123",
  });

  assert.equal(challenge.otpRequired, true);
  assert.equal(challenge.registrationToken, registrationToken);
  assert.equal(create.mock.callCount(), 0);

  assert.deepEqual(
    await authService.verifyRegistrationOtp({
      registrationToken,
      otp: "123456",
    }),
    { id: 10 }
  );

  assert.equal(create.mock.callCount(), 1);

  assert.deepEqual(capturedRounds, [
    getAuthConfig().bcryptSaltRounds,
    getAuthConfig().bcryptSaltRounds,
  ]);
});
