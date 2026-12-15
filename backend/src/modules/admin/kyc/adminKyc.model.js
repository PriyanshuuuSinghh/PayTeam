import pool from "../../../config/db.js";

function recordFilters(filters = {}) {
  const { window, step, userId } = filters;
  const params = [];
  let sql = "";
  if (window) {
    sql += ` AND UNIX_TIMESTAMP(kc.created_at) >= ? AND UNIX_TIMESTAMP(kc.created_at) < ?
      AND EXISTS (SELECT 1 FROM users cu JOIN roles cr ON cr.id = cu.role_id
                  WHERE cu.id = kc.user_id AND cr.slug = 'US')`;
    params.push(window.start, window.end);
  }
  if (userId) {
    sql += " AND kc.user_id = ?";
    params.push(userId);
  }
  if (!window && !userId) return { sql: "", params: [] };
  if (step) {
    sql += ` AND (SELECT COUNT(*) FROM kyc_steps ks WHERE ks.case_id = kc.id
                      AND ks.status = 'completed' AND ks.step_number <= ?) = ?`;
    params.push(step, step);
  }
  return { sql, params };
}

const visibleCases = `FROM kyc_cases kc
       INNER JOIN users u ON u.id = kc.user_id`;
const latestDecisionMatch = "d.case_id = kc.id AND d.decision_rank = 1";
const dailyDecisions = `WITH daily_decisions AS (
       SELECT case_id, new_status,
              ROW_NUMBER() OVER (PARTITION BY case_id ORDER BY created_at DESC, id DESC) AS decision_rank
         FROM kyc_status_history
        WHERE old_status IN (?, ?) AND new_status IN ('approved', 'rejected')
          AND created_at >= FROM_UNIXTIME(?) AND created_at < FROM_UNIXTIME(?)
     )`;

function applicationScope(statuses, filters) {
  if (!Array.isArray(statuses) || statuses.length === 0) {
    throw new Error("At least one KYC status is required");
  }

  if (filters?.decisionWindow) {
    const { start, end } = filters.decisionWindow;
    return {
      cte: dailyDecisions,
      sql: `${visibleCases} INNER JOIN daily_decisions d ON ${latestDecisionMatch}`,
      params: [...statuses, start, end],
    };
  }

  const placeholders = statuses.map(() => "?").join(", ");
  const additional = recordFilters(filters);
  return {
    cte: "",
    sql: `${visibleCases} WHERE kc.status IN (${placeholders})${additional.sql}`,
    params: [...statuses, ...additional.params],
  };
}

async function findKycApplications({ statuses, limit, offset, filters }) {
  const scope = applicationScope(statuses, filters);
  const decisionColumn = filters?.decisionWindow
    ? "d.new_status AS decision_status,"
    : "";

  const [rows] = await pool.execute(
    `${scope.cte}
     SELECT
       kc.id AS case_id,
       u.id AS user_id,
       u.name,
       u.email,
       u.mobile,
       u.status AS user_status,
       kc.status AS kyc_status,
       ${decisionColumn}
       kc.submitted_at,
       kc.reviewed_at,
       kc.created_at
     ${scope.sql}
     ORDER BY kc.submitted_at DESC, kc.id DESC
     LIMIT ? OFFSET ?`,
    [...scope.params, limit, offset],
  );

  return rows;
}

/**
 * Count KYC applications matching the selected statuses.
 */
async function countKycApplications(statuses, filters) {
  const scope = applicationScope(statuses, filters);
  const [rows] = await pool.execute(
    `${scope.cte} SELECT COUNT(*) AS total ${scope.sql}`,
    scope.params,
  );

  return Number(rows[0].total);
}

async function getKycQueueSummary(statuses) {
  const placeholders = statuses.map(() => "?").join(", ");
  const [[row]] = await pool.execute(
    `SELECT COUNT(*) AS total,
            AVG(wait_seconds) AS average_wait_seconds,
            COUNT(CASE WHEN wait_seconds < 3600 THEN 1 END) AS under_one_hour,
            COUNT(CASE WHEN wait_seconds BETWEEN 3600 AND 21600 THEN 1 END) AS one_to_six_hours,
            COUNT(CASE WHEN wait_seconds > 21600 THEN 1 END) AS over_six_hours,
            COUNT(*) - COUNT(wait_seconds) AS unknown_wait
       FROM (
         SELECT CASE WHEN submitted_at <= UTC_TIMESTAMP()
                     THEN TIMESTAMPDIFF(SECOND, submitted_at, UTC_TIMESTAMP())
                END AS wait_seconds
           FROM kyc_cases
          WHERE status IN (${placeholders})
       ) AS queue`,
    statuses,
  );

  return {
    total: Number(row.total),
    averageWaitSeconds:
      row.average_wait_seconds == null
        ? null
        : Number(row.average_wait_seconds),
    distribution: {
      underOneHour: Number(row.under_one_hour),
      oneToSixHours: Number(row.one_to_six_hours),
      overSixHours: Number(row.over_six_hours),
      unknownWait: Number(row.unknown_wait),
    },
  };
}

async function getKycReviewSummary([submitted, inReview], { start, end }) {
  const [[row]] = await pool.execute(
    `${dailyDecisions}
     SELECT COUNT(CASE WHEN kc.status = ? THEN 1 END) AS new_submissions,
            COUNT(CASE WHEN kc.status = ? THEN 1 END) AS in_review,
            COUNT(CASE WHEN d.new_status = 'approved' THEN 1 END) AS approved_today,
            COUNT(CASE WHEN d.new_status = 'rejected' THEN 1 END) AS rejected_today
       ${visibleCases}
       LEFT JOIN daily_decisions d ON ${latestDecisionMatch}
      WHERE kc.status IN (?, ?) OR d.case_id IS NOT NULL`,
    [submitted, inReview, start, end, submitted, inReview, submitted, inReview],
  );
  const newSubmissions = Number(row.new_submissions ?? 0);
  const inReviewCount = Number(row.in_review ?? 0);
  const approved = Number(row.approved_today ?? 0);
  const rejected = Number(row.rejected_today ?? 0);
  return {
    awaitingReview: newSubmissions + inReviewCount,
    newSubmissions,
    inReview: inReviewCount,
    reviewedToday: { total: approved + rejected, approved, rejected },
  };
}

/**
 * Read at most two eligible selfies from the user's latest KYC case.
 * Two results mean the selfie is ambiguous. Storage keys stay internal.
 */
async function findActiveSelfiesByUserId(userId) {
  const [rows] = await pool.execute(
    `SELECT id, case_id, asset_type, storage_provider, storage_key, mime_type, status
       FROM media_assets
      WHERE case_id = (
        SELECT id FROM kyc_cases
         WHERE user_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 1
      )
        AND asset_type = 'selfie'
        AND status IN ('uploaded', 'verified')
        AND mime_type IN ('image/jpeg', 'image/png', 'image/webp')
      LIMIT 2`,
    [userId],
  );

  return rows;
}

// Select eligible selfies only from each requested customer's latest case.
// Include every match so the service can reject ambiguous uploads.
export async function findDirectorySelfies(userIds) {
  if (!userIds.length) return [];
  const placeholders = userIds.map(() => "?").join(", ");
  const [rows] = await pool.execute(
    `SELECT u.id AS user_id, m.id, m.case_id, m.asset_type,
            m.storage_provider, m.storage_key, m.mime_type, m.status
       FROM users u
       JOIN roles r ON r.id = u.role_id AND r.slug = 'US'
       JOIN media_assets m ON m.case_id = (
         SELECT k.id FROM kyc_cases k
          WHERE k.user_id = u.id
          ORDER BY k.created_at DESC, k.id DESC LIMIT 1
       )
      WHERE u.id IN (${placeholders})
        AND m.asset_type = 'selfie'
        AND m.status IN ('uploaded', 'verified')
        AND m.mime_type IN ('image/jpeg', 'image/png', 'image/webp')`,
    userIds,
  );
  return rows;
}

async function findKycCaseById(caseId) {
  const [rows] = await pool.execute(
    `SELECT
       kc.id AS case_id,
       kc.user_id,
       kc.business_type,
       kc.status AS kyc_status,
       kc.steps_completed,
       kc.submitted_at,
       kc.reviewed_at,
       kc.rejection_reason,
       kc.created_at,
       kc.updated_at,
       u.name,
       u.email,
       u.mobile,
       u.status AS user_status,
       u.address,
       u.city,
       u.pincode
     FROM kyc_cases kc
     INNER JOIN users u ON u.id = kc.user_id
     WHERE kc.id = ?
     LIMIT 1`,
    [caseId],
  );

  return rows[0] || null;
}

/**
 * Fetch completion status of all KYC steps.
 */
async function findKycStepsByCaseId(caseId) {
  const [rows] = await pool.execute(
    `SELECT
       step_number,
       status,
       completed_at,
       failure_code
     FROM kyc_steps
     WHERE case_id = ?
     ORDER BY step_number ASC`,
    [caseId],
  );

  return rows;
}

/**
 * Fetch Aadhaar and PAN verification summaries.
 * Does not retrieve encrypted identity payloads.
 */
async function findVerificationsByCaseId(caseId) {
  const [rows] = await pool.execute(
    `SELECT
       verification_type,
       provider,
       status,
       masked_identifier,
       verified_name,
       failure_code,
       verified_at
     FROM kyc_verifications
     WHERE case_id = ?
     ORDER BY id ASC`,
    [caseId],
  );

  return rows;
}

/**
 * Fetch safe bank account details.
 * Never retrieve the encrypted account number or provider reference.
 */
async function findBankDetailsByCaseId(caseId) {
  const [rows] = await pool.execute(
    `SELECT
       account_holder_name,
       bank_name,
       ifsc_code,
       account_number_last4,
       verification_status,
       verified_at
     FROM bank_accounts
     WHERE case_id = ?
     LIMIT 1`,
    [caseId],
  );

  return rows[0] || null;
}

/**
 * Fetch uploaded document metadata.
 * Never expose storage_key or private storage URLs.
 */
async function findMediaDetailsByCaseId(caseId) {
  const [rows] = await pool.execute(
    `SELECT
       id,
       asset_type,
       mime_type,
       file_size_bytes,
       status,
       created_at
     FROM media_assets
     WHERE case_id = ?
     ORDER BY created_at DESC, id DESC`,
    [caseId],
  );

  return rows;
}

/**
 * Find one media asset for secure admin document access.
 * Internal use only: never return storage details in the API response.
 */
async function findMediaAssetForAdmin(caseId, assetId) {
  const [rows] = await pool.execute(
    `SELECT
       id,
       case_id,
       asset_type,
       storage_provider,
       storage_key,
       mime_type,
       status
     FROM media_assets
     WHERE case_id = ? AND id = ?
     LIMIT 1`,
    [caseId, assetId],
  );

  return rows[0] || null;
}

/**
 * Fetch agreement acceptance records.
 */
async function findAgreementsByCaseId(caseId) {
  const [rows] = await pool.execute(
    `SELECT
       agreement_code,
       agreement_version,
       accepted_at
     FROM agreement_acceptances
     WHERE case_id = ?
     ORDER BY accepted_at DESC`,
    [caseId],
  );

  return rows;
}

/**
 * Get a dedicated MySQL connection for an admin review transaction.
 */
async function getConnection() {
  return pool.getConnection();
}

/**
 * Lock a KYC case while its review decision is being processed.
 */
async function findKycCaseForUpdate(connection, caseId) {
  const [rows] = await connection.execute(
    `SELECT id, status
       FROM kyc_cases
      WHERE id = ?
      LIMIT 1
      FOR UPDATE`,
    [caseId],
  );

  return rows[0] || null;
}

/**
 * Approve a KYC case.
 * The caller must already have locked the case in a transaction.
 */
async function approveKycCase(connection, caseId) {
  const [result] = await connection.execute(
    `UPDATE kyc_cases
        SET status = 'approved',
            reviewed_at = CURRENT_TIMESTAMP,
            rejection_reason = NULL,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND status IN ('submitted', 'under_review')`,
    [caseId],
  );

  return Number(result.affectedRows || 0) === 1;
}

/**
 * Reject a KYC application.
 *
 * Must be called inside a database transaction
 * after locking the KYC case.
 */
async function rejectKycCase(connection, caseId, rejectionReason) {
  const [result] = await connection.execute(
    `UPDATE kyc_cases
        SET status = 'rejected',
            rejection_reason = ?,
            reviewed_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND status IN ('submitted', 'under_review')`,
    [rejectionReason, caseId],
  );

  return Number(result.affectedRows || 0) === 1;
}

/**
 * Insert a KYC status-history record.
 * Must use the same connection as the case update.
 */
async function insertStatusHistory(
  connection,
  { caseId, oldStatus, newStatus, actorUserId, reason },
) {
  const [result] = await connection.execute(
    `INSERT INTO kyc_status_history
       (case_id, old_status, new_status, actor_user_id, reason)
     VALUES (?, ?, ?, ?, ?)`,
    [caseId, oldStatus, newStatus, actorUserId, reason ?? null],
  );

  return result.insertId;
}

const adminKycModel = {
  getKycQueueSummary,
  getKycReviewSummary,
  findKycApplications,
  countKycApplications,
  findKycCaseById,
  findActiveSelfiesByUserId,
  findKycStepsByCaseId,
  findVerificationsByCaseId,
  findBankDetailsByCaseId,
  findMediaDetailsByCaseId,
  findMediaAssetForAdmin,
  findAgreementsByCaseId,
  getConnection,
  findKycCaseForUpdate,
  approveKycCase,
  rejectKycCase,
  insertStatusHistory,
};

export {
  findKycApplications,
  countKycApplications,
  findKycCaseById,
  findActiveSelfiesByUserId,
  findKycStepsByCaseId,
  findVerificationsByCaseId,
  findBankDetailsByCaseId,
  findMediaDetailsByCaseId,
  findMediaAssetForAdmin,
  findAgreementsByCaseId,
  getConnection,
  findKycCaseForUpdate,
  approveKycCase,
  rejectKycCase,
  insertStatusHistory,
};

export default adminKycModel;
