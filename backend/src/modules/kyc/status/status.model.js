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
  findStepsByCaseId,
  findVerifiedAadhaarByCaseId,
  findVerifiedPanByCaseId,
  findVerifiedAadhaarDetails,
};

export {
  findCasesByUserId,
  findStepsByCaseId,
  findVerifiedAadhaarByCaseId,
  findVerifiedPanByCaseId,
  findVerifiedAadhaarDetails,
};

export default statusModel;
