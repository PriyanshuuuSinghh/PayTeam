import pool from "../../config/db.js";
import userModel from "../users/user.model.js";
import ApiError from "../../utils/ApiError.js";
import { getAuthConfig } from "../../config/auth.js";
import { requireDefaultScheme } from "../scheme-management/schemeResolution.js";
import { createLoginOtpStore } from "./loginOtpStore.js";

const SAFE_USER_FIELDS = `u.id, u.name AS name, u.email, u.mobile,
  u.role_id, u.company_id, u.parent_id AS parent_id, u.status,
  r.name AS role_name, c.name AS company_name`;

async function getConnection() {
  return pool.getConnection();
}

async function findPasswordHashForUpdate(connection, userId) {
  const [rows] = await connection.execute(
    `SELECT id, role_id, password_hash FROM users
      WHERE id = ? AND status = 'active'
      LIMIT 1 FOR UPDATE`,
    [userId],
  );
  return rows[0] || null;
}

async function invalidateUserResetCredentials(connection, userId) {
  await connection.execute(
    `UPDATE auth_password_reset_tokens
        SET used_at = UTC_TIMESTAMP()
      WHERE user_id = ?
        AND used_at IS NULL`,
    [userId],
  );
}

async function updatePasswordHash(connection, userId, passwordHash) {
  const [result] = await connection.execute(
    "UPDATE users SET password_hash = ?, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    [passwordHash, userId],
  );
  if (Number(result.affectedRows) !== 1) return false;
  await invalidateUserResetCredentials(connection, userId);
  return true;
}

async function findUserByIdentifier(identifier, type) {
  const column = type === "email" ? "email" : "mobile";

  const [rows] = await pool.execute(
    `SELECT
       ${SAFE_USER_FIELDS},
       u.password_hash, u.token_version, u.email_verified_at, u.mobile_verified_at,
       k.id AS kyc_case_id,
       k.status AS kyc_status,
       k.steps_completed AS kyc_steps_completed,
       k.business_type AS kyc_business_type
     FROM users u
     JOIN roles r ON r.id = u.role_id
     LEFT JOIN companies c ON c.id = u.company_id
     LEFT JOIN kyc_cases k ON k.user_id = u.id
     WHERE u.${column} = ?
     LIMIT 1`,
    [identifier],
  );

  const row = rows[0];
  if (!row) return null;

  const {
    kyc_case_id,
    kyc_status,
    kyc_steps_completed,
    kyc_business_type,
    ...user
  } = row;

  return {
    ...user,
    kyc: kyc_case_id
      ? {
          status: kyc_status,
          steps_completed: kyc_steps_completed,
          business_type: kyc_business_type,
        }
      : null,
  };
}

async function findLoginAccountById(userId) {
  const [rows] = await pool.execute(
    `SELECT id, role_id, mobile, password_hash, token_version, status FROM users WHERE id = ? LIMIT 1`,
    [userId],
  );
  return rows[0] || null;
}

async function registerCustomer({ name, email, mobile, passwordHash }) {
  const connection = await getConnection();
  try {
    await connection.beginTransaction();
    const schemeId = await requireDefaultScheme(connection);
    const duplicate = await userModel.checkDuplicateUser(
      { email, mobile },
      connection,
    );
    if (duplicate) {
      throw new ApiError(
        409,
        "An account with this email or mobile already exists",
        "DUPLICATE_ENTRY",
      );
    }
    const userId = await userModel.insertUser(
      {
        name,
        email,
        mobile,
        passwordHash,
        roleId: 2,
        companyId: 1,
        schemeId,
        parentId: null,
      },
      connection,
    );
    await connection.execute("INSERT INTO user_wallets (user_id) VALUES (?)", [
      userId,
    ]);
    await userModel.initKycCaseForUser({ userId, actorId: userId }, connection);
    await connection.commit();
    return { id: userId };
  } catch (error) {
    await connection.rollback().catch(() => {});
    if (error.code === "ER_DUP_ENTRY") {
      throw new ApiError(
        409,
        "An account with this email or mobile already exists",
        "DUPLICATE_ENTRY",
      );
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function findActiveUserById(userId, version) {
  const [rows] = await pool.execute(
    `SELECT
       ${SAFE_USER_FIELDS},
       u.shopname, u.address, u.state, u.city, u.pincode,
       p.name AS parent_name,
       u.created_at,
       k.id AS kyc_case_id,
       k.status AS kyc_status,
       k.steps_completed AS kyc_steps_completed,
       k.business_type AS kyc_business_type,
       (
         SELECT GROUP_CONCAT(ks.step_number ORDER BY ks.step_number ASC)
           FROM kyc_steps ks
          WHERE ks.case_id = k.id AND ks.status = 'completed'
       ) AS kyc_completed_steps_csv,
       (
         SELECT MIN(ks2.step_number)
           FROM kyc_steps ks2
          WHERE ks2.case_id = k.id AND ks2.status <> 'completed'
       ) AS kyc_current_step
     FROM users u
     JOIN roles r ON r.id = u.role_id
     LEFT JOIN companies c ON c.id = u.company_id
     LEFT JOIN users p ON p.id = u.parent_id
     LEFT JOIN kyc_cases k ON k.user_id = u.id
     WHERE u.id = ? AND u.status = 'active' AND u.token_version = ?
     LIMIT 1`,
    [userId, version],
  );

  const row = rows[0];
  if (!row) return null;

  const {
    kyc_case_id,
    kyc_status,
    kyc_steps_completed,
    kyc_business_type,
    kyc_completed_steps_csv,
    kyc_current_step,
    ...user
  } = row;

  const completedSteps = kyc_completed_steps_csv
    ? kyc_completed_steps_csv.split(",").map(Number)
    : [];

  return {
    ...user,
    kyc: kyc_case_id
      ? {
          status: kyc_status,
          steps_completed: kyc_steps_completed,
          business_type: kyc_business_type,
          completedSteps,
          currentStep: kyc_current_step ?? null,
        }
      : null,
  };
}

async function isUserActive(userId, version) {
  const [rows] = await pool.execute(
    "SELECT id FROM users WHERE id = ? AND status = 'active' AND token_version = ? LIMIT 1",
    [userId, version],
  );
  return rows.length > 0;
}

async function isAdmin(userId) {
  const [rows] = await pool.execute(
    `SELECT u.id
       FROM users u
       JOIN roles r ON r.id = u.role_id
      WHERE u.id = ?
        AND u.status = 'active'
        AND r.id = 1
        AND r.slug = 'AD'
      LIMIT 1`,
    [userId],
  );

  return rows.length > 0;
}

async function getAdminAccess(userId, version) {
  const [[row]] = await pool.execute(
    `SELECT (r.id IS NOT NULL) AS is_admin
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id AND r.id = 1 AND r.slug = 'AD'
      WHERE u.id = ? AND u.status = 'active' AND u.token_version = ?
      LIMIT 1`,
    [userId, version],
  );
  if (!row) return "inactive";
  return Number(row.is_admin) === 1 ? "admin" : "forbidden";
}

async function incrementRateLimitCounter(
  bucketHash,
  windowStart,
  expiresAt,
  connection = pool,
) {
  await connection.execute(
    `INSERT INTO auth_rate_limits (bucket_hash, window_start, request_count, expires_at)
     VALUES (?, ?, 1, ?)
     ON DUPLICATE KEY UPDATE request_count = request_count + 1`,
    [bucketHash, windowStart, expiresAt],
  );
  const [rows] = await connection.execute(
    `SELECT request_count FROM auth_rate_limits
     WHERE bucket_hash = ? AND window_start = ? LIMIT 1`,
    [bucketHash, windowStart],
  );
  return rows[0]?.request_count || 0;
}

export async function recordAccountSecurityEvent(
  connection,
  { actorId, targetId, eventType },
) {
  await connection.execute(
    `INSERT INTO account_security_events (actor_user_id, target_user_id, event_type, outcome)
     VALUES (?, ?, ?, 'succeeded')`,
    [actorId, targetId, eventType],
  );
}

const authModel = {
  getLoginOtpStore: () =>
    createLoginOtpStore({ db: pool, secret: getAuthConfig().secret }),
  getConnection,
  findPasswordHashForUpdate,
  updatePasswordHash,
  findUserByIdentifier,
  findLoginAccountById,
  registerCustomer,
  findActiveUserById,
  isUserActive,
  isAdmin,
  getAdminAccess,
  incrementRateLimitCounter,
  invalidateUserResetCredentials,
};

export {
  getConnection,
  findPasswordHashForUpdate,
  updatePasswordHash,
  findUserByIdentifier,
  findLoginAccountById,
  registerCustomer,
  findActiveUserById,
  isUserActive,
  isAdmin,
  incrementRateLimitCounter,
  invalidateUserResetCredentials,
};

export default authModel;
