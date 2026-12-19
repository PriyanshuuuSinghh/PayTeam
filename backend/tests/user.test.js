import assert from "node:assert/strict";
import { test } from "node:test";
import "../src/modules/auth/setupEnv.js";
import { gatewayCodes } from "../src/modules/payments/payin/payinGateways.js";
import { HOSTED_POLICY } from "../src/modules/payments/payin/checkoutPolicy.js";
import {
  normalizeMobile,
  isValidMobile,
  isValidShopname,
  isValidAddress,
  isValidPincode,
  isValidPassword,
} from "../src/utils/validationHelper.js";
test("validationHelper: normalizes mobile and validates Indian format", () => {
  // Normal 10-digit number
  assert.equal(normalizeMobile("9876543210"), "+919876543210");
  assert.equal(isValidMobile("9876543210"), true);

  // Number with +91
  assert.equal(normalizeMobile("+919876543210"), "+919876543210");
  assert.equal(isValidMobile("+919876543210"), true);

  // Number with leading 0
  assert.equal(normalizeMobile("09876543210"), "+919876543210");
  assert.equal(isValidMobile("09876543210"), true);

  // Number with 91 prefix without plus
  assert.equal(normalizeMobile("919876543210"), "+919876543210");
  assert.equal(isValidMobile("919876543210"), true);

  // Number with spaces and hyphens
  assert.equal(normalizeMobile(" 98765 43210 "), "+919876543210");
  assert.equal(normalizeMobile("+91 98765-43210"), "+919876543210");
  assert.equal(normalizeMobile("098765-43210"), "+919876543210");

  // Number starting with invalid digit (< 6)
  assert.equal(isValidMobile("5876543210"), false);
  assert.equal(isValidMobile("0000000000"), false);
  assert.equal(isValidMobile("1234567890"), false);

  // Invalid length
  assert.equal(isValidMobile("12345"), false);
  assert.equal(isValidMobile("987654321012345"), false);

  // Null, undefined, empty
  assert.equal(normalizeMobile(null), "");
  assert.equal(normalizeMobile(undefined), "");
  assert.equal(isValidMobile(null), false);
  assert.equal(isValidMobile(undefined), false);
  assert.equal(isValidMobile(""), false);
});

test("validationHelper: validates shopname, address, and pincode", () => {
  assert.equal(isValidShopname("Aqua Kirana Store"), true);
  assert.equal(isValidShopname("a".repeat(151)), false);

  assert.equal(isValidAddress("123, MG Road, Sector 4"), true);
  assert.equal(isValidAddress("a".repeat(256)), false);

  assert.equal(isValidPincode("110001"), true);
  assert.equal(isValidPincode("010001"), false); // Pincodes don't start with 0
  assert.equal(isValidPincode("12345"), false); // 5 digits
  assert.equal(isValidPincode("1234567"), false); // 7 digits
});

test("validationHelper: validates password length and UTF-8 byte boundary", () => {
  // Shorter than 8 characters
  assert.equal(isValidPassword("short"), false);
  assert.equal(isValidPassword("1234567"), false);
  assert.equal(isValidPassword(""), false);

  // Valid passwords (>= 8 characters and <= 72 bytes)
  assert.equal(isValidPassword("12345678"), true);
  assert.equal(isValidPassword("Password@123"), true);
  assert.equal(isValidPassword("a".repeat(72)), true);

  // Exceeding 72 ASCII bytes (73 characters)
  assert.equal(isValidPassword("a".repeat(73)), false);

  // Multibyte characters within 72 bytes (each ₹ is 3 bytes: 24 * 3 = 72 bytes)
  assert.equal(isValidPassword("₹".repeat(24)), true);

  // Multibyte characters exceeding 72 bytes (25 * 3 = 75 bytes, even though character length is 25)
  assert.equal(isValidPassword("₹".repeat(25)), false);

  // 4-byte characters (emojis: 18 * 4 = 72 bytes)
  assert.equal(isValidPassword("🔑".repeat(18)), true);
  assert.equal(isValidPassword("🔑".repeat(19)), false);

  // Non-strings
  assert.equal(isValidPassword(null), false);
  assert.equal(isValidPassword(undefined), false);
  assert.equal(isValidPassword(12345678), false);
  assert.equal(isValidPassword({}), false);
});

test("get-user service: admin gets all users, non-admin gets only created users", async () => {
  const getUserModel = (await import("../src/modules/users/get-user/get-user.model.js")).default;
  const getUserService = (await import("../src/modules/users/get-user/get-user.service.js")).default;
  const authorizationService = (await import("../src/modules/authorization/authorization.service.js")).default;

  const originalFindActorRole = getUserModel.findActorRole;
  const originalFindAllUsers = getUserModel.findAllUsers;
  const originalFindChildrenByParentId = getUserModel.findChildrenByParentId;
  const originalCanCreateRole = authorizationService.canCreateRole;

  try {
    let called = "";

    getUserModel.findActorRole = async (actorId) => {
      if (actorId === 1) return { id: 1, role_id: 1, role_slug: "AD" }; // Admin
      return { id: 5, role_id: 7, role_slug: "DT" }; // Distributor
    };

    let allUserOptions;
    getUserModel.findAllUsers = async (options) => {
      called = "findAllUsers";
      allUserOptions = options;
      return [{ id: 10, name: "User 10" }, { id: 20, name: "User 20" }];
    };

    getUserModel.findChildrenByParentId = async (parentId) => {
      called = `findChildren_${parentId}`;
      return [{ id: 20, name: "User 20", parent_id: parentId }];
    };

    authorizationService.canCreateRole = async () => true;

    // 1. Admin gets all users
    const adminUsers = await getUserService.getUsers(1);
    assert.equal(called, "findAllUsers");
    assert.equal(adminUsers.length, 2);
    await getUserService.getUsers(1, { search: " User ", limit: "11" });
    assert.equal(allUserOptions.limit, 11);
    assert.equal(allUserOptions.search, "User");
    await getUserService.getUsers(1, { customers: "signups", from: "10", to: "20" });
    assert.deepEqual(allUserOptions.metricWindow, { start: 10, end: 20 });
    await assert.rejects(getUserService.getUsers(5, { customers: "active" }), { statusCode: 403 });
    await assert.rejects(getUserService.getUsers(1, { search: "User", limit: "51" }), { statusCode: 400 });
    await assert.rejects(getUserService.getUsers(5, { search: "User", limit: "11" }), { statusCode: 400 });

    // 2. Non-admin gets only their children
    const nonAdminUsers = await getUserService.getUsers(5);
    assert.equal(called, "findChildren_5");
    assert.equal(nonAdminUsers.length, 1);

  } finally {
    getUserModel.findActorRole = originalFindActorRole;
    getUserModel.findAllUsers = originalFindAllUsers;
    getUserModel.findChildrenByParentId = originalFindChildrenByParentId;
    authorizationService.canCreateRole = originalCanCreateRole;
  }
});

test("customer detail route uses active-admin authorization", async () => {
  const { default: router } = await import("../src/modules/users/get-user/get-user.routes.js");
  const { requireActiveAdmin, requireAuth } = await import("../src/middlewares/auth.middleware.js");
  const detailRoute = router.stack.find(layer => layer.route?.path === "/:id").route;
  const handlers = detailRoute.stack.map(layer => layer.handle);
  assert.ok(handlers.includes(requireActiveAdmin));
  assert.ok(!handlers.includes(requireAuth));
});

test("customer detail validates IDs and performs one customer lookup without hierarchy", async () => {
  const { default: model } = await import("../src/modules/users/get-user/get-user.model.js");
  const { getUserById } = await import("../src/modules/users/get-user/get-user.service.js");
  const original = model.findCustomerById;
  const calls = [];
  const customer = { id: 99, role_slug: "US", parent_id: null, kyc: { status: "approved" } };
  try {
    model.findCustomerById = async id => {
      calls.push(id);
      return id === 99 ? customer : null;
    };
    for (const id of [undefined, "", "0", "-1", "1.5", "1e2", "0x10", " 99 ", "9007199254740992"]) {
      await assert.rejects(getUserById(id), { statusCode: 400, code: "VALIDATION_ERROR" });
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(await getUserById("99"), customer);
    assert.deepEqual(calls, [99]);
    await assert.rejects(getUserById("100"), { statusCode: 404, code: "NOT_FOUND" });
    assert.deepEqual(calls, [99, 100]);
  } finally {
    model.findCustomerById = original;
  }
});

test("customer detail model restricts the SQL to US and preserves the profile projection", async () => {
  const { default: pool } = await import("../src/config/db.js");
  const { default: model } = await import("../src/modules/users/get-user/get-user.model.js");
  const original = pool.execute;
  let calls = 0;
  try {
    pool.execute = async (sql, params) => {
      calls++;
      assert.match(sql, /WHERE u\.id = \? AND r\.slug = 'US'/);
      assert.deepEqual(params, [...gatewayCodes, HOSTED_POLICY, 99]);
      assert.match(sql, /w\.mainbalance AS main_wallet_balance/);
      assert.doesNotMatch(sql, /password_hash|WITH RECURSIVE/);
      return [[{ id: 99, role_slug: "US", parent_id: null, kyc_case_id: 7,
        kyc_status: "approved", kyc_steps_completed: 7, kyc_business_type: "Sole Proprietorship",
        main_wallet_balance: "10.00", pg_wallet_balance: "0.00", settlement_paise: "305" }]];
    };
    const customer = await model.findCustomerById(99);
    assert.equal(calls, 1);
    assert.equal(customer.kyc.case_id, 7);
    assert.equal(customer.kyc.status, "approved");
    assert.equal(customer.main_wallet_balance, "10.00");
    assert.deepEqual(customer.wallet, {
      main_wallet: "10.00", pg_wallet: "0.00", settlement_wallet: "3.05",
    });
    assert.equal(customer.pg_wallet_balance, undefined);
    assert.equal(customer.settlement_paise, undefined);
    assert.equal(customer.kyc_case_id, undefined);
  } finally {
    pool.execute = original;
  }
});

test("get-user service authorizes selected roles server-side and scopes records to descendant users", async () => {
  const getUserModel = (await import("../src/modules/users/get-user/get-user.model.js")).default;
  const getUserService = (await import("../src/modules/users/get-user/get-user.service.js")).default;
  const authorizationService = (await import("../src/modules/authorization/authorization.service.js")).default;
  const originals = {
    findActorRole: getUserModel.findActorRole,
    findUsersInDescendantScope: getUserModel.findUsersInDescendantScope,
    canCreateRole: authorizationService.canCreateRole,
  };
  try {
    getUserModel.findActorRole = async () => ({ id: 10, role_id: 3, role_slug: "NSM" });
    authorizationService.canCreateRole = async (actorRoleId, roleId) => actorRoleId === 3 && roleId === 8;
    getUserModel.findUsersInDescendantScope = async (actorId, roleId, options) => {
      assert.equal(actorId, 10);
      assert.equal(roleId, 8);
      assert.equal(options.roleId, 8);
      return [{ id: 99, role_id: 8 }];
    };
    assert.deepEqual(await getUserService.getUsers(10, { roleId: "8" }), [{ id: 99, role_id: 8 }]);
    await assert.rejects(getUserService.getUsers(10, { roleId: "2" }), (error) => error.statusCode === 403);
  } finally {
    getUserModel.findActorRole = originals.findActorRole;
    getUserModel.findUsersInDescendantScope = originals.findUsersInDescendantScope;
    authorizationService.canCreateRole = originals.canCreateRole;
  }
});

test("admin password reset is restricted to Admin and returns no password material", async () => {
  const model = (await import("../src/modules/users/reset-password/reset-password.model.js")).default;
  const service = (await import("../src/modules/users/reset-password/reset-password.service.js")).default;
  const bcrypt = (await import("bcryptjs")).default;
  const originals = {
    getConnection: model.getConnection,
    findActiveUserForUpdate: model.findActiveUserForUpdate,
    findTargetForUpdate: model.findTargetForUpdate,
    updatePasswordHash: model.updatePasswordHash,
    recordAccountSecurityEvent: model.recordAccountSecurityEvent,
    hash: bcrypt.hash,
  };
  let actorRoleId = 2;
  let targetRoleId = 2;
  let writtenHash;
  const calls = [];
  try {
    model.getConnection = async () => ({
      beginTransaction: async () => calls.push("begin"),
      commit: async () => calls.push("commit"),
      rollback: async () => calls.push("rollback"),
      release: () => calls.push("release"),
    });
    model.findActiveUserForUpdate = async (_connection, actorId) => ({ id: actorId, role_id: actorRoleId, status: "active" });
    model.findTargetForUpdate = async (_connection, targetId) => ({ id: targetId, role_id: targetRoleId, parent_id: null, status: "active" });
    bcrypt.hash = async (password) => {
      assert.equal(password, "NewSecurePassword123");
      return "bcrypt-hash-only";
    };
    model.updatePasswordHash = async (_connection, targetId, hash) => {
      writtenHash = hash;
      assert.equal(targetId, 52);
      return true;
    };
    model.recordAccountSecurityEvent = async (_connection, event) => {
      assert.deepEqual(event, { actorId: 1, targetId: 52, eventType: "admin_password_reset" });
      calls.push("audit");
    };

    await assert.rejects(
      service.resetCustomerPassword({ actorId: 20, targetUserId: 52, newPassword: "NewSecurePassword123" }),
      (error) => error.statusCode === 403 && error.code === "FORBIDDEN",
    );
    assert.equal(calls.includes("commit"), false);

    actorRoleId = 1;
    targetRoleId = 1;
    await assert.rejects(
      service.resetCustomerPassword({ actorId: 1, targetUserId: 52, newPassword: "NewSecurePassword123" }),
      { statusCode: 404, code: "NOT_FOUND" },
    );
    assert.equal(writtenHash, undefined);
    targetRoleId = 2;
    const result = await service.resetCustomerPassword({ actorId: 1, targetUserId: 52, newPassword: "NewSecurePassword123" });
    assert.deepEqual(result, { message: "User password reset successfully" });
    assert.equal(writtenHash, "bcrypt-hash-only");
    assert.equal(JSON.stringify(result).includes("NewSecurePassword123"), false);
    assert.equal(JSON.stringify(result).includes("bcrypt-hash-only"), false);
    assert.equal(calls.at(-1), "release");
    assert.deepEqual(calls.slice(-3), ["audit", "commit", "release"]);
  } finally {
    model.getConnection = originals.getConnection;
    model.findActiveUserForUpdate = originals.findActiveUserForUpdate;
    model.findTargetForUpdate = originals.findTargetForUpdate;
    model.updatePasswordHash = originals.updatePasswordHash;
    model.recordAccountSecurityEvent = originals.recordAccountSecurityEvent;
    bcrypt.hash = originals.hash;
  }
});

test("get-user model: formatUserRow correctly formats KYC details", async () => {
  const { formatUserRow } = await import("../src/modules/users/get-user/get-user.model.js");

  const rowWithKyc = {
    id: 10,
    name: "Test User",
    email: "test@example.com",
    kyc_case_id: 42,
    kyc_status: "under_review",
    kyc_steps_completed: 3,
    kyc_business_type: "Retail Store",
  };

  const formattedWithKyc = formatUserRow(rowWithKyc);

  assert.equal(formattedWithKyc.id, 10);
  assert.equal(formattedWithKyc.kyc_case_id, undefined);
  assert.equal(formattedWithKyc.kyc_status, undefined);
  assert.equal(formattedWithKyc.kyc_steps_completed, undefined);
  assert.equal(formattedWithKyc.kyc_business_type, undefined);

  assert.deepEqual(formattedWithKyc.kyc, {
    status: "under_review",
    steps_completed: 3,
    business_type: "Retail Store",
  });

  const rowWithoutKyc = {
    id: 1,
    name: "Admin User",
    email: "admin@example.com",
    kyc_case_id: null,
    kyc_status: null,
    kyc_steps_completed: null,
    kyc_business_type: null,
  };

  const formattedWithoutKyc = formatUserRow(rowWithoutKyc);

  assert.equal(formattedWithoutKyc.id, 1);
  assert.equal(formattedWithoutKyc.kyc, null);
});

test("get-user service: passes kycStatus filter to model", async () => {
  const getUserModel = (await import("../src/modules/users/get-user/get-user.model.js")).default;
  const getUserService = (await import("../src/modules/users/get-user/get-user.service.js")).default;

  const originalFindActorRole = getUserModel.findActorRole;
  const originalFindAllUsers = getUserModel.findAllUsers;
  const originalFindChildrenByParentId = getUserModel.findChildrenByParentId;

  try {
    let capturedFilter = null;

    getUserModel.findActorRole = async (actorId) => {
      if (actorId === 1) return { id: 1, role_id: 1, role_slug: "AD" };
      return { id: 5, role_id: 7, role_slug: "DT" };
    };

    getUserModel.findAllUsers = async (options) => {
      capturedFilter = options;
      return [{ id: 10, name: "User 10" }];
    };

    getUserModel.findChildrenByParentId = async (parentId, options) => {
      capturedFilter = options;
      return [{ id: 20, name: "User 20" }];
    };

    await getUserService.getUsers(1, { kycStatus: "under_review" });
    assert.deepEqual(capturedFilter, { kycStatus: "under_review" });

    await getUserService.getUsers(5, { kycStatus: "approved" });
    assert.deepEqual(capturedFilter, { kycStatus: "approved" });
  } finally {
    getUserModel.findActorRole = originalFindActorRole;
    getUserModel.findAllUsers = originalFindAllUsers;
    getUserModel.findChildrenByParentId = originalFindChildrenByParentId;
  }
});

test("get-user service: rejects invalid KYC status without querying users", async () => {
  const getUserModel = (await import("../src/modules/users/get-user/get-user.model.js")).default;
  const getUserService = (await import("../src/modules/users/get-user/get-user.service.js")).default;

  const originalFindActorRole = getUserModel.findActorRole;
  const originalFindAllUsers = getUserModel.findAllUsers;
  const originalFindChildrenByParentId = getUserModel.findChildrenByParentId;

  try {
    let modelCalled = false;

    getUserModel.findActorRole = async (actorId) => ({
      id: actorId,
      role_id: 1,
      role_slug: "AD",
    });

    getUserModel.findAllUsers = async () => {
      modelCalled = true;
      return [];
    };

    getUserModel.findChildrenByParentId = async () => {
      modelCalled = true;
      return [];
    };

    await assert.rejects(
      getUserService.getUsers(1, { kycStatus: "invalid" }),
      (error) => {
        assert.equal(error.statusCode, 400);
        assert.equal(error.code, "VALIDATION_ERROR");
        assert.equal(error.message, "Invalid KYC status");
        return true;
      },
    );

    assert.equal(modelCalled, false);
  } finally {
    getUserModel.findActorRole = originalFindActorRole;
    getUserModel.findAllUsers = originalFindAllUsers;
    getUserModel.findChildrenByParentId = originalFindChildrenByParentId;
  }
});

test("get-user service rejects malformed pagination and filters before listing records", async (t) => {
  const model = (await import("../src/modules/users/get-user/get-user.model.js")).default;
  const service = (await import("../src/modules/users/get-user/get-user.service.js")).default;
  t.mock.method(model, "findActorRole", async () => ({ id: 1, role_id: 1, role_slug: "AD" }));
  const find = t.mock.method(model, "findAllUsers", async () => []);
  const paginated = t.mock.method(model, "findAllUsersPaginated", async () => []);
  const scoped = t.mock.method(model, "findUsersInDescendantScope", async () => []);

  for (const value of [["1"], {}, true, null, "1e0", "0x1", " 1 ", "1.0", "9007199254740992"]) {
    for (const options of [{ page: value }, { page: 1, pageSize: value }]) {
      await assert.rejects(service.getUsers(1, options), { statusCode: 400, code: "VALIDATION_ERROR" });
    }
  }
  for (const options of [
    { page: Number.MAX_SAFE_INTEGER, pageSize: 100 },
    { search: ["name"] }, { roleId: ["2"] }, { roleId: "0x2" },
  ]) {
    await assert.rejects(service.getUsers(1, options), { statusCode: 400, code: "VALIDATION_ERROR" });
  }
  assert.equal(find.mock.callCount(), 0);
  assert.equal(paginated.mock.callCount(), 0);
  assert.equal(scoped.mock.callCount(), 0);
});

test("get-user model applies status filters on unpaginated directory reads", async (t) => {
  const pool = (await import("../src/config/db.js")).default;
  const model = (await import("../src/modules/users/get-user/get-user.model.js")).default;
  const execute = t.mock.method(pool, "execute", async (sql, params) => {
    assert.match(sql, /u\.status = \?/);
    assert.equal(params.at(-1), "inactive");
    return [[]];
  });

  await model.findAllUsers({ status: "inactive" });
  await model.findUsersInDescendantScope(1, 2, { status: "inactive" });
  await model.findChildrenByParentId(5, { status: "inactive" });
  assert.equal(execute.mock.callCount(), 3);
});

test("directory cache loads only the requested page and never duplicates a successful database read", async () => {
  const { loadCachedPage } = await import("../src/modules/users/get-user/usersDirectoryCache.js");
  const stored = new Map();
  const reads = [];
  const result = { items: [], pagination: { totalPages: 10 } };
  const client = {
    get: async (key) => stored.get(key) ?? null,
    set: async (key, value, options) => {
      assert.equal(options.EX, 30);
      stored.set(key, value);
    },
  };
  const options = {
    scope: { actorId: 1, roleId: 1 }, filters: {}, page: 2, pageSize: 20,
    getClient: async () => client,
    loadPage: async (page) => { reads.push(page); return result; },
  };

  assert.deepEqual(await loadCachedPage(options), result);
  assert.deepEqual(await loadCachedPage(options), result);
  assert.deepEqual(reads, [2]);

  stored.clear();
  client.set = async () => { throw new Error("Redis write failed"); };
  assert.deepEqual(await loadCachedPage(options), result);
  assert.deepEqual(reads, [2, 2]);

  assert.deepEqual(await loadCachedPage({
    ...options, getClient: async () => { throw new Error("Redis unavailable"); },
  }), result);
  assert.deepEqual(reads, [2, 2, 2]);

  await assert.rejects(loadCachedPage({
    ...options, loadPage: async () => { throw new Error("Database unavailable"); },
  }), /Database unavailable/);
});

test("legacy account creation and descendant-role endpoints are no longer registered", async () => {
  const { default: users } = await import("../src/modules/users/user.routes.js");
  const { default: reads } = await import("../src/modules/users/get-user/get-user.routes.js");
  assert.ok(!users.stack.some(layer => layer.route?.path === "/" && layer.route.methods.post));
  assert.ok(!reads.stack.some(layer => layer.route?.path === "/roles/descendants"));
});

test("customer directory requires an active AD role before reading wallets", async (t) => {
  const model = (await import("../src/modules/users/get-user/get-user.model.js")).default;
  const { getUsers } = await import("../src/modules/users/get-user/get-user.service.js");
  const actor = t.mock.method(model, "findActorRole", async () => null);
  t.mock.method(model, "findAllUsers", () => assert.fail("unexpected directory read"));
  t.mock.method(model, "attachDirectoryWallets", () => assert.fail("unexpected wallet read"));

  await assert.rejects(getUsers(7, { customers: "directory" }), { statusCode: 401 });
  for (const role of [{ role_id: 2, role_slug: "US" }, { role_id: 1, role_slug: "US" }]) {
    actor.mock.mockImplementation(async () => ({ id: 7, ...role }));
    await assert.rejects(getUsers(7, { customers: "directory" }), { statusCode: 403 });
    await assert.rejects(getUsers(7, { customers: "directory", page: "1" }), { statusCode: 403 });
  }
});

test("only the admin customer directory selects balances on unpaginated reads", async (t) => {
 const pool = (await import("../src/config/db.js")).default;
const { findAllUsers, findChildrenByParentId } = await import("../src/modules/users/get-user/get-user.model.js");
  t.mock.method(pool, "execute", async (sql, params) => {
    if (sql.includes("user_wallets")) {
      assert.match(sql, /r.slug = 'US'/);
      assert.deepEqual(params, [...gatewayCodes, HOSTED_POLICY, 2]);
      return [[{ id: 4, main_wallet_balance: "0.00", pg_wallet_balance: "1.21", settlement_paise: "0" }]];
    }
    return [[{ id: 4 }]];
  });
  const [customer] = await findAllUsers({ customers: "directory", roleId: 2 });
  assert.deepEqual(customer.wallet, { main_wallet: "0.00", pg_wallet: "1.21", settlement_wallet: "0.00" });
  assert.equal(customer.main_wallet_balance, undefined);
  assert.equal((await findAllUsers())[0].wallet, undefined);
  assert.equal((await findChildrenByParentId(1))[0].wallet, undefined);
});
