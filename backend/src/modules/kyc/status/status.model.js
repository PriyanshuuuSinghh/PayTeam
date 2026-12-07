import pool from "../../../config/db.js";

async function findCasesByUserId(userId) {
  const [rows] = await pool.execute(
    `SELECT id, status, steps_completed, business_type
       FROM kyc_cases
      WHERE user_id = ?
      ORDER BY id ASC
      LIMIT 2`,
    [userId],
  );
  return rows;
}

// One owner-scoped statement for case metadata and its steps. The bounded
// case subquery preserves ambiguity detection without multiplying case reads.
// The active-user/role join also preserves the submission service's user check.
async function findCaseProgressByUserId(userId) {
  const [rows] = await pool.execute(
    `SELECT c.id AS case_id, c.status AS case_status, c.steps_completed,
            c.submitted_at, c.reviewed_at, c.rejection_reason,
            s.step_number, s.status AS step_status, s.completed_at, s.failure_code
       FROM users u
       INNER JOIN roles r ON r.id = u.role_id
       LEFT JOIN (
         SELECT id, user_id, status, steps_completed,
                submitted_at, reviewed_at, rejection_reason
           FROM kyc_cases
          WHERE user_id = ?
          ORDER BY id ASC
          LIMIT 2
       ) c ON c.user_id = u.id
       LEFT JOIN kyc_steps s ON s.case_id = c.id
      WHERE u.id = ? AND u.status = 'active'
      ORDER BY c.id ASC, s.step_number ASC`,
    [userId, userId],
  );
  const cases = new Map();
  const steps = [];
  for (const row of rows) {
    if (row.case_id == null) continue;
    if (!cases.has(row.case_id)) {
      cases.set(row.case_id, {
        id: row.case_id,
        status: row.case_status,
        steps_completed: row.steps_completed,
        submitted_at: row.submitted_at,
        reviewed_at: row.reviewed_at,
        rejection_reason: row.rejection_reason,
      });
    }
    if (row.step_number != null) {
      steps.push({ step_number: row.step_number, status: row.step_status, completed_at: row.completed_at, ...(row.failure_code ? { failure_code: row.failure_code } : {}) });
    }
  }
  return { active: rows.length > 0, cases: [...cases.values()], steps: cases.size === 1 ? steps : [] };
}

async function findStepsByCaseId(caseId) {
  const [rows] = await pool.execute(
    `SELECT step_number, status, completed_at
       FROM kyc_steps
      WHERE case_id = ?
      ORDER BY step_number ASC`,
    [caseId],
  );
  return rows;
}

/**
 * Read only the verified Aadhaar display fields for this case.
 * The service obtains caseId from the authenticated user's own KYC case.
 */
async function findVerifiedAadhaarByCaseId(caseId) {
  const [rows] = await pool.execute(
    `SELECT v.masked_identifier, v.verified_name
       FROM kyc_verifications v
       INNER JOIN kyc_steps s
         ON s.case_id = v.case_id AND s.step_number = 2
      WHERE v.case_id = ?
        AND v.verification_type = 'aadhaar'
        AND v.status = 'verified'
        AND s.status = 'completed'
      ORDER BY v.id ASC
      LIMIT 2`,
    [caseId],
  );
  return rows;
}

/** Read only the previously verified PAN display fields for this merchant case. */
async function findVerifiedPanByCaseId(caseId) {
  const [rows] = await pool.execute(
    `SELECT v.masked_identifier, v.verified_name
       FROM kyc_verifications v
       INNER JOIN kyc_steps s
         ON s.case_id = v.case_id AND s.step_number = 3
      WHERE v.case_id = ?
        AND v.verification_type = 'pan'
        AND v.status = 'verified'
        AND s.status = 'completed'
      ORDER BY v.id ASC
      LIMIT 2`,
    [caseId],
  );
  return rows;
}

// Read sensitive data only on the dedicated owner-scoped details endpoint.
// LEFT JOIN keeps duplicate verified attempts detectable even if identity is missing.
async function findVerifiedAadhaarDetails(userId, caseId) {
  const [rows] = await pool.execute(
    `SELECT CAST(c.id AS CHAR) AS case_id,
            CAST(v.id AS CHAR) AS verification_id,
            v.masked_identifier, v.verified_name,
            i.payload_ciphertext, i.payload_iv, i.payload_authentication_tag,
            i.encryption_key_version
       FROM kyc_cases c
       INNER JOIN users u ON u.id = c.user_id AND u.status = 'active'
       INNER JOIN roles r ON r.id = u.role_id AND r.slug = 'US'
       INNER JOIN kyc_verifications v ON v.case_id = c.id
       INNER JOIN kyc_steps s ON s.case_id = c.id AND s.step_number = 2
       LEFT JOIN kyc_identity_data i
         ON i.user_id = c.user_id AND i.case_id = c.id
        AND i.verification_id = v.id AND i.identity_type = 'aadhaar'
      WHERE c.user_id = ? AND c.id = ?
        AND v.verification_type = 'aadhaar' AND v.status = 'verified'
        AND s.status = 'completed'
      ORDER BY v.id ASC
      LIMIT 2`,
    [userId, caseId],
  );
  return rows;
}

const statusModel = {
  findCasesByUserId,
  findCaseProgressByUserId,
  findStepsByCaseId,
  findVerifiedAadhaarByCaseId,
  findVerifiedPanByCaseId,
  findVerifiedAadhaarDetails,
};

export {
  findCasesByUserId,
  findCaseProgressByUserId,
  findStepsByCaseId,
  findVerifiedAadhaarByCaseId,
  findVerifiedPanByCaseId,
  findVerifiedAadhaarDetails,
};

export default statusModel;
