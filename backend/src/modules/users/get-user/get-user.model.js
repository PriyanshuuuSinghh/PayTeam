import pool from "../../../config/db.js";
import { formatPaise } from "../../payments/money.js";
import { pendingSettlementPaise } from "../../payments/payin/pendingSettlement.js";
const settlement = pendingSettlementPaise();
const WALLET_FIELDS = `
    w.mainbalance AS main_wallet_balance,
    w.pgbalance AS pg_wallet_balance,
    ${settlement.sql} AS settlement_paise`;

function formatWallet(row) {
  if (row.main_wallet_balance == null) return null;
  return {
    main_wallet: row.main_wallet_balance,
    pg_wallet: row.pg_wallet_balance,
    settlement_wallet: formatPaise(row.settlement_paise),
  };
}

const USER_FIELDS = `
    u.id,
    u.name,
    u.email,
    u.mobile,
    u.shopname,
    u.address,
    u.state,
    u.city,
    u.pincode,
    u.status,
    u.role_id,
    r.name AS role_name,
    r.slug AS role_slug,
    u.company_id,
    c.name AS company_name,
    u.parent_id,
    p.name AS parent_name,
    k.id AS kyc_case_id,
    k.status AS kyc_status,
    k.steps_completed AS kyc_steps_completed,
    k.business_type AS kyc_business_type,
    u.created_at,
    u.updated_at`;
const USER_JOINS = `
  FROM users u
  JOIN roles r ON r.id = u.role_id
  LEFT JOIN companies c ON c.id = u.company_id
  LEFT JOIN users p ON p.id = u.parent_id
  LEFT JOIN kyc_cases k ON k.user_id = u.id
`;

const USER_PROJECTION = `SELECT ${USER_FIELDS} ${USER_JOINS}`;
const WALLET_JOIN = "LEFT JOIN user_wallets w ON w.user_id = u.id";

function formatUserRow(row) {
  if (!row) return null;

  const user = { ...row };
  if (Object.hasOwn(row, "main_wallet_balance")) {
    user.wallet = formatWallet(row);
    delete user.pg_wallet_balance;
    delete user.settlement_paise;
    delete user.main_wallet_balance;
  }

  delete user.kyc_case_id;
  delete user.kyc_status;
  delete user.kyc_steps_completed;
  delete user.kyc_business_type;

  user.kyc = row.kyc_case_id
    ? {
        status: row.kyc_status,
        steps_completed: row.kyc_steps_completed,
        business_type: row.kyc_business_type,
      }
    : null;

  return user;
}

// Retrieve caller role to determine admin privileges.
async function findActorRole(actorId) {
  const [rows] = await pool.execute(
    `SELECT u.id, u.role_id, r.slug AS role_slug
     FROM users u
     JOIN roles r ON r.id = u.role_id
     WHERE u.id = ? AND u.status = 'active'
     LIMIT 1`,
    [actorId],
  );

  return rows[0] || null;
}

// Get all users (Admin view) with optional KYC status and search filters.
async function findAllUsers(options = {}) {
  const directory = options.customers === "directory";
  let query = directory
    ? `SELECT ${USER_FIELDS}, ${WALLET_FIELDS} ${USER_JOINS} ${WALLET_JOIN}`
    : USER_PROJECTION;
  const conditions = [];
  const params = directory ? [...settlement.params] : [];

  if (options.customers) conditions.push("r.slug = 'US'");
  if (options.customers === "active") conditions.push("u.status = 'active'");
  if (options.metricWindow) {
    conditions.push("UNIX_TIMESTAMP(u.created_at) >= ? AND UNIX_TIMESTAMP(u.created_at) < ?");
    params.push(options.metricWindow.start, options.metricWindow.end);
  }

  if (options.kycStatus) {
    conditions.push(`k.status = ?`);
    params.push(options.kycStatus);
  }

  if (options.roleId) {
    conditions.push(`u.role_id = ?`);
    params.push(options.roleId);
  }

  if (options.status) {
    conditions.push("u.status = ?");
    params.push(options.status);
  }

  if (options.search) {
    conditions.push(`(
      u.name LIKE ?
      OR u.mobile LIKE ?
      OR u.email LIKE ?
    )`);

    const searchValue = `%${options.search}%`;

    params.push(searchValue, searchValue, searchValue);
  }

  if (conditions.length > 0) {
    query += ` WHERE ${conditions.join(" AND ")}`;
  }

  query += ` ORDER BY u.id DESC`;
  if (options.limit !== undefined) {
    query += " LIMIT ?";
    params.push(options.limit);
  }

  const [rows] = await pool.execute(query, params);
  return rows.map(formatUserRow);
}

async function findUsersInDescendantScope(actorId, roleId, options = {}) {
  const conditions = ["u.role_id = ?", "scope.id <> ?"];
  const params = [actorId, roleId, actorId];
  if (options.status) {
    conditions.push("u.status = ?");
    params.push(options.status);
  }
  if (options.kycStatus) {
    conditions.push("k.status = ?");
    params.push(options.kycStatus);
  }
  if (options.search) {
    conditions.push(`(u.name LIKE ? OR u.mobile LIKE ? OR u.email LIKE ?)`);
    const value = `%${options.search}%`;
    params.push(value, value, value);
  }
  const [rows] = await pool.execute(
    `WITH RECURSIVE scope AS (
       SELECT id FROM users WHERE id = ?
       UNION DISTINCT
       SELECT child.id FROM users child JOIN scope parent ON child.parent_id = parent.id
     )
     ${USER_PROJECTION}
     JOIN scope ON scope.id = u.id
     WHERE ${conditions.join(" AND ")}
     ORDER BY u.id DESC`,
    params,
  );
  return rows.map(formatUserRow);
}


async function findAllUsersPaginated(options = {}) {
  const conditions = [];
  const params = [];

  if (options.customers) conditions.push("r.slug = 'US'");
  if (options.customers === "active") conditions.push("u.status = 'active'");
  if (options.metricWindow) {
    conditions.push("u.created_at >= FROM_UNIXTIME(?) AND u.created_at < FROM_UNIXTIME(?)");
    params.push(options.metricWindow.start, options.metricWindow.end);
  }
  if (options.kycStatus) {
    conditions.push("k.status = ?");
    params.push(options.kycStatus);
  }
  if (options.roleId) {
    conditions.push("u.role_id = ?");
    params.push(options.roleId);
  }
  if (options.status) {
    conditions.push("u.status = ?");
    params.push(options.status);
  }
  if (options.search) {
    conditions.push("(u.name LIKE ? OR u.mobile LIKE ? OR u.email LIKE ? OR u.shopname LIKE ? OR CAST(u.id AS CHAR) LIKE ?)");
    const value = `%${options.search}%`;
    params.push(value, value, value, value, value);
  }

  const where = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
  const limit = options.pageSize;
  const offset = (options.page - 1) * limit;

  // Only join KYC for the count when the filter actually needs it.
  const countKycJoin = options.kycStatus ? " LEFT JOIN kyc_cases k ON k.user_id = u.id" : "";
  const countQuery = pool.execute(
    `SELECT COUNT(${options.kycStatus ? "DISTINCT u.id" : "*"}) AS total
     FROM users u JOIN roles r ON r.id = u.role_id${countKycJoin}${where}`,
    params,
  );
  const pageQuery = pool.execute(
    `${USER_PROJECTION}${where}
     ORDER BY u.created_at ASC, u.id ASC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  const summaryQuery = options.page === 1 && Number(options.roleId) === 2
    ? pool.execute(
      `SELECT
         COUNT(DISTINCT u.id) AS total,
         COUNT(DISTINCT CASE WHEN u.status = 'active' THEN u.id END) AS active,
         COUNT(DISTINCT CASE WHEN k.status IN ('submitted', 'under_review') THEN u.id END) AS underReview,
         COUNT(DISTINCT CASE WHEN k.status IN ('verified', 'completed', 'approved') THEN u.id END) AS verified
       FROM users u
       LEFT JOIN kyc_cases k ON k.user_id = u.id
       WHERE u.role_id = 2 AND EXISTS (
         SELECT 1 FROM roles customer_role WHERE customer_role.id = u.role_id AND customer_role.slug = 'US'
       )`,
    ) : Promise.resolve([[]]);

  const [[countRows], [rows], [summaryRows]] = await Promise.all([
    countQuery, pageQuery, summaryQuery,
  ]);
  const total = Number(countRows[0]?.total || 0);
  const summary = options.page === 1 && Number(options.roleId) === 2 ? {
    total: Number(summaryRows[0]?.total || 0),
    active: Number(summaryRows[0]?.active || 0),
    underReview: Number(summaryRows[0]?.underReview || 0),
    verified: Number(summaryRows[0]?.verified || 0),
  } : null;

  return {
    items: rows.map(formatUserRow),
    summary,
    pagination: {
      page: options.page,
      pageSize: limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

// Read only the requested page after Redis. A missing wallet is not a zero balance.
async function attachDirectoryWallets(page) {
  if (!page.items.length) return page;
  const ids = page.items.map(user => String(user.id));
  const [rows] = await pool.execute(
    `SELECT u.id, ${WALLET_FIELDS}
     FROM users u
     JOIN roles r ON r.id = u.role_id
     JOIN user_wallets w ON w.user_id = u.id
     WHERE r.slug = 'US' AND u.id IN (${ids.map(() => "?").join(", ")})`,
    [...settlement.params, ...ids],
  );
  const wallets = new Map(rows.map(row => [String(row.id), formatWallet(row)]));
  return {
    ...page,
    items: page.items.map(user => ({ ...user, wallet: wallets.get(String(user.id)) ?? null })),
  };
}

async function findCustomerById(userId) {
  const [rows] = await pool.execute(
    `SELECT ${USER_FIELDS}, u.last_login_at, ${WALLET_FIELDS}
     ${USER_JOINS} ${WALLET_JOIN}
     WHERE u.id = ? AND r.slug = 'US'
     LIMIT 1`,
    [...settlement.params, userId],
  );

  const user = formatUserRow(rows[0]);
  if (!user) return null;
  // Preserve the existing profile field for older clients.
  user.main_wallet_balance = rows[0].main_wallet_balance;
  if (user.kyc) user.kyc.case_id = rows[0].kyc_case_id;
  return user;
}

// List only users created by the authenticated parent.
async function findChildrenByParentId(parentId, options = {}) {
  let query = `${USER_PROJECTION}
    WHERE u.parent_id = ?`;

  const params = [parentId];

  if (options.status) {
    query += " AND u.status = ?";
    params.push(options.status);
  }

  if (options.kycStatus) {
    query += ` AND k.status = ?`;
    params.push(options.kycStatus);
  }

  if (options.search) {
    query += ` AND (
      u.name LIKE ?
      OR u.mobile LIKE ?
      OR u.email LIKE ?
    )`;

    const searchValue = `%${options.search}%`;

    params.push(searchValue, searchValue, searchValue);
  }

  query += ` ORDER BY u.id DESC`;

  const [rows] = await pool.execute(query, params);
  return rows.map(formatUserRow);
}


async function findChildByIdAndParentId(childId, parentId) {
  const [rows] = await pool.execute(
    `${USER_PROJECTION}
     WHERE u.id = ? AND u.parent_id = ?
     LIMIT 1`,
    [childId, parentId],
  );

  return formatUserRow(rows[0]);
}

export {
  findActorRole,
  findUsersInDescendantScope,
  findAllUsers,
  findAllUsersPaginated,
  attachDirectoryWallets,
  findCustomerById,
  findChildrenByParentId,
  findChildByIdAndParentId,
  formatUserRow,
};

export default {
  findActorRole,
  findUsersInDescendantScope,
  findAllUsers,
  findAllUsersPaginated,
  attachDirectoryWallets,
  findCustomerById,
  findChildrenByParentId,
  findChildByIdAndParentId,
  formatUserRow,
};
