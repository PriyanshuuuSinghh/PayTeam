import { parseJson } from "../paymentPersistenceValues.js";

const PAYMENT_SELECT = `SELECT * FROM payment_transactions`;
const JSON_FIELDS = [
  "configuration_snapshot",
  "charges_snapshot",
  "gateway_response",
];

async function insertPayment(
  connection,
  data,
  { gatewayFallback = null } = {},
) {
  const charges = data.charges || {};
  const values = [
    data.user_id,
    data.initiator_user_id || data.user_id,
    data.customer_user_id || null,
    data.operation,
    data.gateway || gatewayFallback,
    data.request_id,
    data.gateway_order_id || null,
    data.txn_id || null,
    data.idempotency_key,
    data.idempotency_payload_hash,
    data.amount_paise ?? null,
    data.currency || "INR",
    data.status || "PENDING",
    data.initiation_status_code || null,
    data.settlement_status ||
      (data.operation === "ADD_MONEY_DIAMOND_4"
        ? "UNCONFIRMED"
        : "NOT_APPLICABLE"),
    data.intended_settlement_mode || "NOT_APPLICABLE",
    data.settlement_amount_paise || null,
    charges.serviceChargePaise || "0",
    charges.instantChargePaise || "0",
    data.payment_url || null,
    data.payment_mode || null,
    data.utr || null,
    data.provider_reference || null,
    data.scheme_id || null,
    data.scheme_configuration_id || null,
    data.service_code || null,
    data.operator || data.operator_code || null,
    jsonParam(data.configuration_snapshot),
    jsonParam(charges),
    jsonParam(data.gateway_response),
    Boolean(data.reconciliation_required),
  ];
  const [result] = await connection.execute(
    `INSERT INTO payment_transactions
     (user_id, initiator_user_id, customer_user_id, operation, gateway, request_id, gateway_order_id, txn_id,
      idempotency_key, idempotency_payload_hash, amount_paise, currency, status, initiation_status_code,
      settlement_status, intended_settlement_mode, settlement_amount_paise, service_charge_paise,
      instant_charge_paise, payment_url, payment_mode, utr, provider_reference, scheme_id,
      scheme_configuration_id, service_code, operator_code, configuration_snapshot,
      charges_snapshot, gateway_response, reconciliation_required)
     VALUES (${values.map(() => "?").join(", ")})`,
    values,
  );
  const [rows] = await connection.execute(`${PAYMENT_SELECT} WHERE id = ?`, [
    result.insertId,
  ]);
  return mapPayment(rows[0]);
}

function mapPayment(row) {
  if (!row) return null;
  const result = {
    ...row,
    amount_paise: row.amount_paise == null ? null : String(row.amount_paise),
    settlement_amount_paise:
      row.settlement_amount_paise == null
        ? null
        : String(row.settlement_amount_paise),
  };
  for (const field of JSON_FIELDS) result[field] = parseJson(row[field]);
  result.charges = result.charges_snapshot;
  return result;
}

function jsonParam(value) {
  return value == null ? null : JSON.stringify(value);
}

export { PAYMENT_SELECT, insertPayment, mapPayment, jsonParam };
