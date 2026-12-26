import pool from "../../../config/db.js";

// Prefer verified assets first; two rows are sufficient to detect a tie.
export async function findActiveSelfiesByUserId(userId) {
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
      ORDER BY (status = 'verified') DESC, id DESC
      LIMIT 2`,
    [userId],
  );

  return rows;
}
