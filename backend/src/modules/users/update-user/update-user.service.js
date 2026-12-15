import pool from "../../../config/db.js";
import userModel from "../user.model.js";
import ApiError from "../../../utils/ApiError.js";
import httpStatus from "../../../utils/httpStatus.js";
import { invalidateUsersDirectoryCache } from "../get-user/usersDirectoryCache.js";
import {
  normalizeEmail,
  normalizeMobile,
} from "../../../utils/validationHelper.js";
import {
  invalidateUserResetCredentials,
  recordAccountSecurityEvent,
} from "../../auth/auth.model.js";
import recoveryDelivery from "../../auth/recoveryDelivery.js";

async function updateUser({ actorId, targetUserId, fields }) {
  if (!actorId) {
    throw new ApiError(
      httpStatus.UNAUTHORIZED,
      "Authentication required",
      [],
      "UNAUTHORIZED",
    );
  }

  const targetId = Number(targetUserId);

  if (!Number.isSafeInteger(targetId) || targetId <= 0) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Invalid user ID",
      [],
      "VALIDATION_ERROR",
    );
  }

  const connection = await pool.getConnection();
  const notices = [];
  let updatedUser;

  try {
    await connection.beginTransaction();

    const actor = await userModel.findUserForAuth(actorId, connection);
    if (!actor) {
      throw new ApiError(
        httpStatus.UNAUTHORIZED,
        "Active authenticated user not found",
        [],
        "UNAUTHORIZED",
      );
    }
    if (Number(actor.role_id) !== 1) {
      throw new ApiError(
        httpStatus.FORBIDDEN,
        "Only administrators can update users",
        [],
        "FORBIDDEN",
      );
    }
    if (String(actor.id) === String(targetId)) {
      throw new ApiError(
        403,
        "Use the Admin Profile verification flow to edit your own account.",
        [],
        "ADMIN_OTP_REQUIRED",
      );
    }

    // Recovery issuance, consumption and password writes take this same user lock.
    const current = await userModel.lockUserContacts(targetId, connection);
    if (!current) {
      throw new ApiError(
        httpStatus.NOT_FOUND,
        "User not found",
        [],
        "NOT_FOUND",
      );
    }

    const changes = { ...fields };
    const contactChanges = [];

    for (const [type, normalize] of [
      ["email", normalizeEmail],
      ["mobile", normalizeMobile],
    ]) {
      if (fields[type] === undefined) continue;

      const normalized = normalize(fields[type]);
      if (normalized === normalize(current[type])) {
        delete changes[type];
      } else {
        changes[type] = normalized;
        contactChanges.push(type);

        if (current[`${type}_verified_at`]) {
          notices.push({ type, destination: current[type] });
        }
      }
    }

    if (contactChanges.length) {
      const email = changes.email ?? current.email;
      const mobile = changes.mobile ?? current.mobile;
      const duplicate = await userModel.checkDuplicateUser(
        { email, mobile, excludeUserId: targetId },
        connection,
      );

      if (duplicate) {
        throw new ApiError(
          httpStatus.CONFLICT,
          normalizeEmail(duplicate.email) === normalizeEmail(email)
            ? "Email already belongs to another user"
            : "Mobile number already belongs to another user",
          [],
          "DUPLICATE_ENTRY",
        );
      }
    }

    if (Object.keys(changes).length) {
      const updated = await userModel.updateUserFields(
        targetId,
        changes,
        connection,
      );

      if (contactChanges.length) {
        if (!updated) {
          throw new Error("Contact update did not affect one user");
        }

        await invalidateUserResetCredentials(connection, targetId);
        await recordAccountSecurityEvent(connection, {
          actorId: actor.id,
          targetId,
          eventType: "contacts_changed",
        });
      }
    }

    updatedUser = await userModel.findUserSafeById(targetId, connection, {
      current: true,
    });
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
      connection.release();
    } catch {
      connection.destroy();
    }

    if (error?.code === "ER_DUP_ENTRY") {
      throw new ApiError(
        httpStatus.CONFLICT,
        "Email or mobile number already belongs to another user",
        [],
        "DUPLICATE_ENTRY",
      );
    }

    throw error;
  }

  connection.release();

  await invalidateUsersDirectoryCache();
  await Promise.allSettled(
    notices.map((notice) => recoveryDelivery.sendContactChanged(notice)),
  );

  return updatedUser;
}

async function setUserAccountStatus({ actorId, targetUserId, status }) {
  if (!actorId)
    throw new ApiError(
      httpStatus.UNAUTHORIZED,
      "Authentication required",
      [],
      "UNAUTHORIZED",
    );
  if (!["active", "inactive"].includes(status))
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Status must be active or inactive",
      [],
      "VALIDATION_ERROR",
    );
  const targetId = Number(targetUserId);
  if (!Number.isSafeInteger(targetId) || targetId <= 0)
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Invalid user ID",
      [],
      "VALIDATION_ERROR",
    );

  const connection = await pool.getConnection();
  let updatedUser;
  try {
    await connection.beginTransaction();
    const actor = await userModel.findUserForAuth(actorId, connection);
    if (!actor)
      throw new ApiError(
        httpStatus.UNAUTHORIZED,
        "Active authenticated user not found",
        [],
        "UNAUTHORIZED",
      );
    if (Number(actor.role_id) !== 1)
      throw new ApiError(
        httpStatus.FORBIDDEN,
        "Only administrators can change account status",
        [],
        "FORBIDDEN",
      );
    if (String(actor.id) === String(targetId))
      throw new ApiError(
        httpStatus.FORBIDDEN,
        "Administrators cannot change their own account status",
        [],
        "FORBIDDEN",
      );

    const [[target]] = await connection.execute(
      "SELECT id, status FROM users WHERE id = ? FOR UPDATE",
      [targetId],
    );
    if (!target)
      throw new ApiError(
        httpStatus.NOT_FOUND,
        "User not found",
        [],
        "NOT_FOUND",
      );
    if (target.status === "blocked")
      throw new ApiError(
        httpStatus.CONFLICT,
        "Blocked accounts cannot be reactivated through this action",
        [],
        "ACCOUNT_BLOCKED",
      );
    if (target.status === status)
      throw new ApiError(
        httpStatus.CONFLICT,
        `Account is already ${status}`,
        [],
        "STATUS_UNCHANGED",
      );

    const [result] = await connection.execute(
      "UPDATE users SET status = ?, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      [status, targetId],
    );
    if (Number(result.affectedRows) !== 1)
      throw new Error("Account status update did not affect one user");
    await recordAccountSecurityEvent(connection, {
      actorId: actor.id,
      targetId,
      eventType:
        status === "inactive" ? "account_deactivated" : "account_reactivated",
    });
    updatedUser = await userModel.findUserSafeById(targetId, connection);
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
      connection.release();
    } catch {
      connection.destroy();
    }
    throw error;
  }
  connection.release();
  await invalidateUsersDirectoryCache();
  return updatedUser;
}

export { updateUser, setUserAccountStatus };
export default { updateUser, setUserAccountStatus };
