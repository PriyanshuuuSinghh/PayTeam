import { randomUUID } from "node:crypto";
import ApiError from "../../../../utils/ApiError.js";

export function beneficiaryRepository(pool) {
  async function findRecipient(payerId, recipientId) {
    const [rows] = await pool.execute(
      `SELECT id, payer_id, mobile_number, full_name
       FROM dmt_v3_recipients
       WHERE id = ? AND payer_id = ?`,
      [recipientId, payerId],
    );

    return rows[0] || null;
  }

  async function findById(payerId, beneficiaryId) {
    const [rows] = await pool.execute(
      `SELECT b.*, r.mobile_number
       FROM dmt_v3_beneficiaries b
       INNER JOIN dmt_v3_recipients r
         ON r.id = b.recipient_id
       WHERE b.id = ? AND r.payer_id = ?`,
      [beneficiaryId, payerId],
    );

    return rows[0] || null;
  }

  async function listByRecipient(payerId, recipientId) {
    const [rows] = await pool.execute(
      `SELECT b.*
       FROM dmt_v3_beneficiaries b
       INNER JOIN dmt_v3_recipients r
         ON r.id = b.recipient_id
       WHERE b.recipient_id = ?
         AND r.payer_id = ?
       ORDER BY b.id DESC`,
      [recipientId, payerId],
    );

    return rows;
  }

  async function create(payerId, input) {
    const beneCode = randomUUID().replace(/-/g, "").slice(0, 30);

    const requestId = randomUUID();

    try {
      const [result] = await pool.execute(
        `INSERT INTO dmt_v3_beneficiaries (
           recipient_id,
           bene_code,
           beneficiary_name,
           account_number,
           ifsc_code,
           bank_name,
           email_id,
           request_id,
           status
         )
         SELECT id, ?, ?, ?, ?, ?, ?, ?, 'PENDING'
         FROM dmt_v3_recipients
         WHERE id = ? AND payer_id = ?`,
        [
          beneCode,
          input.beneficiaryName,
          input.accountNumber,
          input.ifscCode,
          input.bankName,
          input.emailId,
          requestId,
          input.recipientId,
          payerId,
        ],
      );

      if (result.affectedRows !== 1) {
        throw new ApiError(
          404,
          "Recipient not found",
          [],
          "RECIPIENT_NOT_FOUND",
        );
      }
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY") {
        throw new ApiError(
          409,
          "Beneficiary already exists or reference conflicts",
          [],
          "BENEFICIARY_CONFLICT",
        );
      }

      throw error;
    }

    const [rows] = await pool.execute(
      `SELECT b.*, r.mobile_number
       FROM dmt_v3_beneficiaries b
       INNER JOIN dmt_v3_recipients r
         ON r.id = b.recipient_id
       WHERE b.bene_code = ?
         AND r.payer_id = ?`,
      [beneCode, payerId],
    );

    return rows[0];
  }

  async function updateStatus(
    payerId,
    beneficiaryId,
    expectedStatus,
    nextStatus,
  ) {
    const transitions = {
      PENDING: ["ACTIVE", "FAILED", "UNKNOWN"],
      UNKNOWN: ["PENDING", "ACTIVE", "FAILED"],
    };

    if (!transitions[expectedStatus]?.includes(nextStatus)) {
      throw new Error("Invalid beneficiary status transition");
    }

    const [result] = await pool.execute(
      `UPDATE dmt_v3_beneficiaries b
       INNER JOIN dmt_v3_recipients r
         ON r.id = b.recipient_id
       SET b.status = ?
       WHERE b.id = ?
         AND r.payer_id = ?
         AND b.status = ?`,
      [nextStatus, beneficiaryId, payerId, expectedStatus],
    );

    return result.affectedRows === 1;
  }

  return {
    findRecipient,
    findById,
    listByRecipient,
    create,
    updateStatus,
  };
}
