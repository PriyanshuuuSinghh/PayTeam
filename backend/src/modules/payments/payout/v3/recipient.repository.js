// Use the application's mysql2 pool. Read BIGINT identifiers without rounding.
const select = `SELECT CAST(id AS CHAR) AS recipientId,
                       mobile_number AS recipientNumber, full_name AS fullName
                  FROM dmt_v3_recipients WHERE payer_id = ?`;

export function recipientRepository(pool) {
  async function find(predicate, payerId, value) {
    const [rows] = await pool.execute(select + predicate, [payerId, value]);
    return rows[0] ?? null;
  }

  const byNumber = (payerId, number) => find(" AND mobile_number = ?", payerId, number);
  return {
    byNumber,
    byId: (payerId, id) => find(" AND id = ?", payerId, id),
    async register(payerId, { recipientNumber, fullName }) {
      // Let the unique index serialize concurrent submissions. Never overwrite a name.
      try {
        await pool.execute(
          "INSERT INTO dmt_v3_recipients (payer_id, mobile_number, full_name) VALUES (?, ?, ?)",
          [payerId, recipientNumber, fullName],
        );
      } catch (error) {
        if (error.code !== "ER_DUP_ENTRY") throw error;
      }
      const saved = await byNumber(payerId, recipientNumber);
      if (!saved) throw new Error("Recipient registration could not be confirmed");
      return saved;
    },
  };
}
