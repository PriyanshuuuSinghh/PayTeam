import { invalid } from "../payment.errors.js";
import { parseJson } from "../paymentPersistenceValues.js";
import { PAYMENT_SELECT, insertPayment, jsonParam, mapPayment } from "./paymentTransactionPersistence.js";

export function createBillPaymentRepository({ db, transaction }) {
  async function persistProductChild({
    transactionData,
    gatewayFallback,
    childSql,
    childValues,
    selectSql,
    selectValues,
    resultKey,
  }) {
    return transaction(async (connection) => {
      try {
        const stored = await insertPayment(connection, transactionData, {
          gatewayFallback,
        });
        await connection.execute(childSql, [stored.id, ...childValues]);
        return { created: true, [resultKey]: stored };
      } catch (error) {
        if (error.code !== "ER_DUP_ENTRY") throw error;
        const [rows] = await connection.execute(selectSql, selectValues);
        if (!rows[0]) throw error;
        return { created: false, [resultKey]: mapPayment(rows[0]) };
      }
    });
  }

  return Object.freeze({
    async findIdempotentBillEnquiry(scope) {
      const [rows] = await db.execute(
        "SELECT * FROM credit_card_bill_enquiries WHERE user_id = ? AND idempotency_key = ? LIMIT 1",
        [scope.userId, scope.idempotencyKey],
      );
      return mapEnquiry(rows[0]);
    },
    async persistBillEnquiry(enquiry) {
      return transaction(async (connection) => {
        try {
          const [result] = await connection.execute(
            "INSERT INTO credit_card_bill_enquiries (user_id, request_id, idempotency_key, idempotency_payload_hash, customer_reference_hash, status) VALUES (?, ?, ?, ?, ?, ?)",
            [
              enquiry.user_id,
              enquiry.request_id,
              enquiry.idempotency_key,
              enquiry.idempotency_payload_hash,
              enquiry.customer_reference_hash,
              enquiry.status,
            ],
          );
          const [rows] = await connection.execute(
            "SELECT * FROM credit_card_bill_enquiries WHERE id = ?",
            [result.insertId],
          );
          return { created: true, enquiry: mapEnquiry(rows[0]) };
        } catch (error) {
          if (error.code !== "ER_DUP_ENTRY") throw error;
          const [rows] = await connection.execute(
            "SELECT * FROM credit_card_bill_enquiries WHERE user_id = ? AND idempotency_key = ? FOR UPDATE",
            [enquiry.user_id, enquiry.idempotency_key],
          );
          if (!rows[0]) throw error;
          return { created: false, enquiry: mapEnquiry(rows[0]) };
        }
      });
    },
    async updateBillEnquiry(requestId, patch) {
      return transaction(async (connection) => {
        const [rows] = await connection.execute(
          "SELECT id, status FROM credit_card_bill_enquiries WHERE request_id = ? FOR UPDATE",
          [requestId],
        );
        if (!rows.length) return null;
        const status = ["PENDING", "COMPLETED", "FAILED", "UNKNOWN"].includes(
          patch.status,
        )
          ? monotonicEnquiryStatus(rows[0].status, patch.status)
          : rows[0].status;
        const snapshot = status === "COMPLETED" ? patch.snapshot : null;
        await connection.execute(
          "UPDATE credit_card_bill_enquiries SET status = ?, snapshot = COALESCE(?, snapshot), reconciliation_required = ? WHERE id = ?",
          [
            status,
            jsonParam(snapshot),
            Boolean(patch.reconciliation_required),
            rows[0].id,
          ],
        );
        const [updated] = await connection.execute(
          "SELECT * FROM credit_card_bill_enquiries WHERE id = ?",
          [rows[0].id],
        );
        return mapEnquiry(updated[0]);
      });
    },
    async findBillEnquiryForUser({ userId, enquiryId }) {
      const [rows] = await db.execute(
        "SELECT * FROM credit_card_bill_enquiries WHERE id = ? AND user_id = ? LIMIT 1",
        [enquiryId, userId],
      );
      return mapEnquiry(rows[0]);
    },
    async createBillEnquiry(enquiry) {
      return this.persistBillEnquiry(enquiry);
    },
    async findBillEnquiry({ requestId }) {
      return this.findBillEnquiryByRequestId(requestId);
    },
    async findBillEnquiryByRequestId(requestId) {
      const [rows] = await db.execute(
        "SELECT * FROM credit_card_bill_enquiries WHERE request_id = ? LIMIT 1",
        [requestId],
      );
      return mapEnquiry(rows[0]);
    },
    async findIdempotentBillPayment(scope) {
      const [rows] = await db.execute(
        "SELECT p.* FROM payment_transactions p JOIN credit_card_bill_payments b ON b.payment_transaction_id = p.id WHERE p.user_id = ? AND p.operation = ? AND p.idempotency_key = ? LIMIT 1",
        [scope.userId, scope.operation, scope.idempotencyKey],
      );
      return mapPayment(rows[0]);
    },
    async persistBillPayment(data) {
      const transactionData = {
        ...data,
        gateway: data.gateway || "CREDIT_CARD_BILL_UNCONFIGURED",
        intended_settlement_mode: "NOT_APPLICABLE",
      };
      const childSql =
        "INSERT INTO credit_card_bill_payments (payment_transaction_id, enquiry_id, user_id) VALUES (?, ?, ?)";
      const selectSql =
        "SELECT p.* FROM payment_transactions p JOIN credit_card_bill_payments b ON b.payment_transaction_id = p.id WHERE p.user_id = ? AND p.operation = ? AND p.idempotency_key = ? LIMIT 1";
      return persistProductChild({
        transactionData,
        gatewayFallback: "CREDIT_CARD_BILL_UNCONFIGURED",
        childSql,
        childValues: [data.enquiry_id, data.user_id],
        selectSql,
        selectValues: [data.user_id, data.operation, data.idempotency_key],
        resultKey: "payment",
      });
    },
    async createBillPayment(data) {
      return this.persistBillPayment(data);
    },
    async updateBillPayment(requestId, patch) {
      return transaction(async (connection) => {
        const [rows] = await connection.execute(
          "SELECT id, status FROM payment_transactions WHERE request_id = ? AND operation = 'CREDIT_CARD_BILL_2_PAYMENT' FOR UPDATE",
          [requestId],
        );
        if (!rows.length) return null;
        const next = monotonicProductStatus(rows[0].status, patch.status);
        await connection.execute(
          "UPDATE payment_transactions SET status = ?, provider_reference = ?, reconciliation_required = ? WHERE id = ?",
          [
            next,
            patch.provider_reference || null,
            Boolean(patch.reconciliation_required),
            rows[0].id,
          ],
        );
        const [updated] = await connection.execute(
          `${PAYMENT_SELECT} WHERE id = ?`,
          [rows[0].id],
        );
        return mapPayment(updated[0]);
      });
    },
    async findBillPaymentForUser({ userId, paymentId }) {
      const [rows] = await db.execute(
        "SELECT p.* FROM payment_transactions p JOIN credit_card_bill_payments b ON b.payment_transaction_id = p.id WHERE p.id = ? AND p.user_id = ? LIMIT 1",
        [paymentId, userId],
      );
      return mapPayment(rows[0]);
    },
  });
}

function mapEnquiry(row) {
  return row ? { ...row, snapshot: parseJson(row.snapshot) } : null;
}

function monotonicProductStatus(current, incoming) {
  if (!["PENDING", "UNKNOWN", "SUCCESS", "FAILED"].includes(incoming))
    throw invalid("Invalid product transaction status");
  if (current === "SUCCESS" || current === "FAILED") return current;
  return incoming;
}
function monotonicEnquiryStatus(current, incoming) {
  if (current === "COMPLETED" || current === "FAILED") return current;
  if (incoming === "UNKNOWN") return current;
  return incoming;
}

export { mapEnquiry };
