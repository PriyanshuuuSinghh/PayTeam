import { randomBytes } from "node:crypto";

// IST has a fixed UTC+05:30 offset. Uniqueness is enforced by the payout insert.
export function dmtRequestId(now = Date.now()) {
  const date = new Date(now + 330 * 60000)
    .toISOString()
    .slice(2, 10)
    .replaceAll("-", "");
  return `PT-DMT-${date}-${randomBytes(8).toString("hex").toUpperCase()}`;
}

export async function insertDmtPayout(insert) {
  for (let attempt = 1; ; attempt++) {
    const id = dmtRequestId();
    try {
      await insert(id);
      return id;
    } catch (error) {
      if (
        attempt >= 3 ||
        error.code !== "ER_DUP_ENTRY" ||
        !/for key '(?:payouts\.)?uq_payout_request_id'$/i.test(
          error.sqlMessage || error.message,
        )
      )
        throw error;
    }
  }
}
