
import getUserModel from "./get-user.model.js";
import ApiError from "../../../utils/ApiError.js";
import httpStatus from "../../../utils/httpStatus.js";
import authorizationService from "../../authorization/authorization.service.js";
import { parseMetricRecordWindow } from "../../../utils/metricRecordWindow.js";
import { loadCachedPage } from "./usersDirectoryCache.js";

const VALID_KYC_STATUSES = new Set([
  "pending",
  "submitted",
  "under_review",
  "approved",
  "rejected",
]);

async function getActor(actorId) {
  const parentId = Number(actorId);

  if (!actorId || !Number.isSafeInteger(parentId) || parentId <= 0) {
    throw new ApiError(
      httpStatus.UNAUTHORIZED,
      "Authentication required",
      [],
      "UNAUTHORIZED",
    );
  }

  const actor = await getUserModel.findActorRole(parentId);

  if (!actor) {
    throw new ApiError(
      httpStatus.UNAUTHORIZED,
      "Active authenticated user not found",
      [],
      "UNAUTHORIZED",
    );
  }

  return actor;
}

function isAdmin(actor) {
  return Number(actor.role_id) === 1 || actor.role_slug === "AD";
}

// Query parameters arrive as strings; reject arrays, booleans and non-decimal values.
function isIntegerInput(value) {
  return typeof value === "number"
    ? Number.isSafeInteger(value)
    : typeof value === "string" && /^\d+$/.test(value);
}

async function getUsers(actorId, options = {}) {
  const actor = await getActor(actorId);
  const actorIsAdmin = isAdmin(actor);

  const kycStatus = options.kycStatus;
  const pageRequested = options.page !== undefined;
  let page;
  let pageSize;
  if (pageRequested) {
    if (!actorIsAdmin) {
      throw new ApiError(httpStatus.FORBIDDEN, "Admin access required for paginated directory", [], "FORBIDDEN");
    }
    page = Number(options.page);
    pageSize = options.pageSize === undefined ? 20 : Number(options.pageSize);
    if (
      !isIntegerInput(options.page) || !Number.isSafeInteger(page) || page < 1 ||
      (options.pageSize !== undefined && !isIntegerInput(options.pageSize)) ||
      !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100 ||
      !Number.isSafeInteger((page - 1) * pageSize)
    ) {
      throw new ApiError(httpStatus.BAD_REQUEST, "Invalid pagination parameters", [], "VALIDATION_ERROR");
    }
  }

  if (
    kycStatus !== undefined &&
    kycStatus !== null &&
    (
      typeof kycStatus !== "string" ||
      !VALID_KYC_STATUSES.has(kycStatus)
    )
  ) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Invalid KYC status",
      [],
      "VALIDATION_ERROR",
    );
  }

  if (options.status !== undefined && !["active", "inactive"].includes(options.status)) {
    throw new ApiError(httpStatus.BAD_REQUEST, "Invalid user status", [], "VALIDATION_ERROR");
  }

  // Search by name, mobile number, or email.
  if (options.search !== undefined && typeof options.search !== "string") {
    throw new ApiError(400, "Invalid search filter", [], "VALIDATION_ERROR");
  }
  const search = options.search?.trim() || "";
  const userOptions = { ...options };
  if (search) userOptions.search = search;
  else delete userOptions.search;

  if (options.customers !== undefined) {
    if (!actorIsAdmin) throw new ApiError(403, "Admin access required", [], "FORBIDDEN");
    if (options.roleId || !["directory", "active", "signups"].includes(options.customers)) {
      throw new ApiError(400, "Invalid customer record filter", [], "VALIDATION_ERROR");
    }
    if (options.customers === "directory") userOptions.roleId = 2;
    if (options.customers === "signups") userOptions.metricWindow = parseMetricRecordWindow(options.from, options.to);
  }

  if (options.limit !== undefined) {
    const limit = typeof options.limit === "string" && /^\d+$/.test(options.limit) ? Number(options.limit) : NaN;
    if (!actorIsAdmin || !search || options.roleId || !Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new ApiError(400, "Invalid admin search limit", [], "VALIDATION_ERROR");
    }
    userOptions.limit = limit;
  }

  let selectedRoleId;
  if (!options.customers && options.roleId !== undefined && options.roleId !== null && options.roleId !== "") {
    selectedRoleId = Number(options.roleId);
    if (!isIntegerInput(options.roleId) || !Number.isSafeInteger(selectedRoleId) || selectedRoleId <= 0) {
      throw new ApiError(httpStatus.BAD_REQUEST, "Invalid role ID", [], "VALIDATION_ERROR");
    }
    const permitted = await authorizationService.canCreateRole(actor.role_id, selectedRoleId);
    if (!permitted) {
      throw new ApiError(httpStatus.FORBIDDEN, "You are not authorized to view users in this role", [], "FORBIDDEN");
    }
    userOptions.roleId = selectedRoleId;
    if (pageRequested) {
      throw new ApiError(httpStatus.BAD_REQUEST, "Pagination is currently supported for the admin customer directory only", [], "VALIDATION_ERROR");
    }
    return getUserModel.findUsersInDescendantScope(actor.id, selectedRoleId, userOptions);
  }

  // Preserve the existing scoped directory for compatibility callers.
  if (!actorIsAdmin) {
    return getUserModel.findChildrenByParentId(actor.id, userOptions);
  }

  if (!pageRequested) {
    return getUserModel.findAllUsers(userOptions);
  }

  // Only the requested admin directory page is loaded or cached.
  const filters = {
    roleId: userOptions.roleId || null,
    search: userOptions.search || "",
    status: userOptions.status || null,
    kycStatus: userOptions.kycStatus || null,
    customers: userOptions.customers || null,
    metricWindow: userOptions.metricWindow || null,
    sort: "created_at_asc",
  };

  return loadCachedPage({
    scope: { actorId: actor.id, roleId: actor.role_id },
    filters,
    page,
    pageSize,
    loadPage: (requestedPage) => getUserModel.findAllUsersPaginated({
      ...userOptions,
      page: requestedPage,
      pageSize,
    }),
  });
}

async function getUserById(actorId, userId) {
  const actor = await getActor(actorId);

  const childId = Number(userId);

  if (!userId || !Number.isSafeInteger(childId) || childId <= 0) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Invalid user ID",
      [],
      "VALIDATION_ERROR",
    );
  }

  if (isAdmin(actor)) {
    const user = await getUserModel.findUserById(childId);

    if (!user) {
      throw new ApiError(
        httpStatus.NOT_FOUND,
        "User not found",
        [],
        "NOT_FOUND",
      );
    }

    return user;
  }

  const child = await getUserModel.findDescendantUserById(
    childId,
    actor.id,
  );

  if (!child) {
    throw new ApiError(
      httpStatus.NOT_FOUND,
      "Child user not found or not created by you",
      [],
      "NOT_FOUND",
    );
  }

  const rolePermitted = await authorizationService.canCreateRole(actor.role_id, child.role_id);
  if (!rolePermitted) {
    throw new ApiError(
      httpStatus.NOT_FOUND,
      "User not found or outside your authorized hierarchy",
      [],
      "NOT_FOUND",
    );
  }

  return child;
}

async function getDescendantRoles(actorId) {
  const actor = await getActor(actorId);
  return getUserModel.findDescendantRoles(actor.id);
}

const getUserService = {
  getUsers,
  getUserById,
  getDescendantRoles,
};

export { getUsers, getUserById, getDescendantRoles };

export default getUserService;
