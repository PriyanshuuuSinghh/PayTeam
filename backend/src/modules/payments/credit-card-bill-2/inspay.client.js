import ApiError from "../../../utils/ApiError.js";
import { decimalToUnits, formatPaise, parsePaise } from "../money.js";

const BASE_URL = "https://inspay.in";
const PATHS = Object.freeze({
  operators: "/v3/recharge/operator_list",
  balance: "/v3/recharge/balance",
  fetch: "/v4/credit_card/bill_fetch",
  status: "/v3/recharge/status",
  pay: "/v4/credit_card/bill_pay",
});
const CREDIT_CARD_CATEGORY = "Credit Card";
const PROVIDER_FEE_PAISE = 1180n;

const providerError = () =>
  new ApiError(502, "Inspay returned an unavailable or invalid response", [], "INSPAY_RESPONSE_INVALID");
const inputError = (message) => new ApiError(400, message, [], "BBPS_INPUT_INVALID");

function providerId(value) {
  if (typeof value === "number" && Number.isSafeInteger(value)) value = String(value);
  if (typeof value !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(value)) {
    throw providerError();
  }
  return value;
}

function moneyPaise(value) {
  const raw = typeof value === "number" && Number.isFinite(value) ? String(value) : value;
  if (typeof raw !== "string" || !/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(raw)) {
    throw providerError();
  }
  return decimalToUnits(raw, 2);
}

function safeText(value, maxLength = 160) {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength ||
      /[\u0000-\u001f\u007f]/.test(value)) throw providerError();
  return value.trim();
}

function logoUrl(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > 2048) throw providerError();
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw providerError();
    return parsed.href;
  } catch {
    throw providerError();
  }
}

// Filter before projecting or caching. Keep the provider's string opcode, not
// a numeric index or a hardcoded bank mapping.
export function normalizeCreditCardOperators(rows) {
  if (!Array.isArray(rows)) throw providerError();
  const seen = new Set();
  return rows.filter((row) =>
    typeof row?.category === "string" &&
    row.category.trim().toLowerCase() === CREDIT_CARD_CATEGORY.toLowerCase()
  ).map((row) => {
    const opcode = providerId(row.opcode);
    if (seen.has(opcode)) throw providerError();
    seen.add(opcode);
    return {
      opcode,
      operator_name: safeText(row.operator_name),
      operator_image: logoUrl(row.operator_image),
      category: CREDIT_CARD_CATEGORY,
    };
  });
}

function requireSuccess(response) {
  if (response?.status !== "Success") throw providerError();
  return response;
}

function validateCardDetails({ mobile, card, opcode, orderid }) {
  if (typeof mobile !== "string" || !/^\d{10}$/.test(mobile)) {
    throw inputError("Enter the 10-digit registered mobile number");
  }
  if (typeof card !== "string" || !/^\d{4}$/.test(card)) {
    throw inputError("Enter only the last four credit card digits");
  }
  if (typeof opcode !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(opcode)) {
    throw inputError("Choose a valid credit card issuer");
  }
  if (typeof orderid !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(orderid)) {
    throw inputError("Invalid order reference");
  }
  return { mobile, card, opcode, orderid };
}

// Build the documented payment contract without making a payment. The
// financial service must own fetch_id, amount, orderid and authorization.
// PAN is neither returned in results nor persisted by this module.
export function buildBillPaymentRequest(input) {
  const details = validateCardDetails(input);
  const paise = parsePaise(input.amount);
  const fetch_id = providerId(input.fetch_id);
  const pan = input.pan;
  if ((paise >= 5_000_000n || pan !== undefined) &&
      (typeof pan !== "string" || !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan))) {
    throw inputError("A valid PAN is required for this payment");
  }
  return {
    ...details,
    amount: formatPaise(paise),
    fetch_id,
    ...(pan === undefined ? {} : { pan }),
  };
}

// A lookup failure is not a failed transaction. Require the authenticated
// status response to identify the exact stored order, amount and transaction.
// The observed final Failure response has an empty operator reference.
export function normalizeOrderStatus(response, expectedOrderId, expectedAmountPaise) {
  if (!["Success", "Failure"].includes(response?.status)) return { status: "UNKNOWN" };
  try {
    if (response.orderid !== expectedOrderId ||
        moneyPaise(response.amount) !== expectedAmountPaise) {
      return { status: "UNKNOWN" };
    }
    const reference = providerId(response.txid);
    if (response.status === "Failure") {
      // Only the confirmed failed-order shape is evidence. Missing orders,
      // contradictory success references and incomplete responses stay pending.
      if (response.opid !== "" || response.message === "Order ID not found")
        return { status: "UNKNOWN" };
      return {
        status: "FAILED",
        orderId: expectedOrderId,
        amountPaise: expectedAmountPaise,
        evidenceReference: reference,
      };
    }
    return {
      status: "SUCCESS",
      providerReference: reference,
      providerOperatorReference: providerId(response.opid),
    };
  } catch {
    return { status: "UNKNOWN" };
  }
}

function configuration(env) {
  const username = env.INSPAY_USERNAME?.trim();
  const token = env.INSPAY_TOKEN?.trim();
  const timeout = Number(env.INSPAY_TIMEOUT_MS ?? 15000);
  if (!username || !token || !Number.isInteger(timeout) || timeout < 1000 || timeout > 60000) {
    throw new ApiError(503, "Inspay is not configured", [], "INSPAY_NOT_CONFIGURED");
  }
  return { username, token, timeout };
}

export function inspayConfigured(env) {
  try {
    configuration(env);
    return true;
  } catch {
    return false;
  }
}

export function createInspayClient({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  async function post(path, payload = {}) {
    const { username, token, timeout } = configuration(env);
    try {
      const response = await fetchImpl(BASE_URL + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ ...payload, username, token }),
        signal: AbortSignal.timeout(timeout),
        redirect: "error",
      });
      if (!response.ok) throw providerError();
      const body = await response.json();
      if (!body || typeof body !== "object" || Array.isArray(body)) throw providerError();
      return body;
    } catch {
      // Never include provider messages, request payloads, credentials or
      // upstream errors in customer-facing exceptions/logs.
      throw providerError();
    }
  }

  return Object.freeze({
    async listOperators() {
      const body = requireSuccess(await post(PATHS.operators));
      return normalizeCreditCardOperators(body.operators);
    },
    async getBalancePaise() {
      const body = requireSuccess(await post(PATHS.balance));
      return moneyPaise(body.balance);
    },
    async fetchBill(input) {
      const details = validateCardDetails(input);
      const body = requireSuccess(await post(PATHS.fetch, details));
      return {
        fetch_id: providerId(body.fetch_id),
        customerName: safeText(body.customerName),
        billDate: safeText(body.billDate, 40),
        billDueDate: safeText(body.billDueDate, 40),
        billAmount: formatPaise(moneyPaise(body.billAmount)),
        minimum_due: formatPaise(moneyPaise(body.minimum_due)),
      };
    },
    // The durable financial service is the only caller. Neither a pay response
    // nor a transport exception proves the final outcome. Verify by order ID.
    async submitBillPayment(input) {
      await post(PATHS.pay, buildBillPaymentRequest(input));
    },
    async getOrderStatus({ orderid, amountPaise }) {
      if (typeof orderid !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(orderid) ||
          typeof amountPaise !== "bigint" || amountPaise <= 0n) {
        throw inputError("Invalid BBPS order status request");
      }
      return normalizeOrderStatus(await post(PATHS.status, { orderid }), orderid, amountPaise);
    },
  });
}

export { CREDIT_CARD_CATEGORY, PROVIDER_FEE_PAISE };
