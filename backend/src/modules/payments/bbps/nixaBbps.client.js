import ApiError from "../../../utils/ApiError.js";
import { decimalToUnits, formatPaise } from "../money.js";
import { normalizeCreditCardOperators } from "./inspay.client.js";

const BASE_URL = "https://api.nixasoft.in/api/service/bbps-billpay";
const invalid = () => new ApiError(502, "NixaSoft returned an unavailable or invalid response", [], "NIXA_BBPS_RESPONSE_INVALID");

function configuration(env) {
  // The account token is shared with the existing NixaSoft integration.
  const token = env.NIXASOFT_SILVER_PG_1_API_TOKEN?.trim();
  const timeout = Number(env.NIXASOFT_TIMEOUT_MS ?? 15000);
  if (!token || !Number.isInteger(timeout) || timeout < 1000 || timeout > 60000)
    throw new ApiError(503, "NixaSoft BBPS is not configured", [], "NIXA_BBPS_NOT_CONFIGURED");
  return { token, timeout };
}

export function nixaBbpsConfigured(env) {
  try { configuration(env); return true; } catch { return false; }
}

function safeText(value, max = 160) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    throw invalid();
  return value.trim();
}

function money(value) {
  if (typeof value === "number" && Number.isFinite(value)) value = String(value);
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(value))
    throw invalid();
  return formatPaise(decimalToUnits(value, 2));
}

export function createNixaBbpsClient({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  async function request(path, payload) {
    const { token, timeout } = configuration(env);
    try {
      const response = await fetchImpl(BASE_URL + path, {
        method: payload ? "POST" : "GET",
        headers: { apiToken: token, Accept: "application/json", ...(payload ? { "Content-Type": "application/json" } : {}) },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok) throw invalid();
      const body = await response.json();
      if (body?.statuscode !== "TXN") throw invalid();
      return body;
    } catch {
      throw invalid();
    }
  }

  return Object.freeze({
    async listOperators() {
      const body = await request("/CREDITCARD");
      if (!Array.isArray(body.data)) throw invalid();
      try {
        return normalizeCreditCardOperators(body.data.map(row => ({
          category: row?.category,
          opcode: row?.api_operator_code,
          operator_name: row?.service_operator,
          operator_image: null,
        })));
      } catch {
        throw invalid();
      }
    },
    async fetchBill({ mobile, card, opcode }) {
      if (typeof mobile !== "string" || !/^\d{10}$/.test(mobile) ||
          typeof card !== "string" || !/^\d{4}$/.test(card) ||
          typeof opcode !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(opcode))
        throw new ApiError(400, "Invalid credit card details", [], "BBPS_INPUT_INVALID");
      const body = await request("/fetch-bill", { biller_id: "CREDITCARD", mobile, param1: card, param2: opcode });
      if (body.mobile !== mobile || body.card !== card || body.opcode !== opcode ||
          typeof body.fetch_id !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(body.fetch_id))
        throw invalid();
      return {
        fetch_id: body.fetch_id,
        customerName: safeText(body.customerName),
        billDate: safeText(body.billDate, 40),
        billDueDate: safeText(body.billDueDate, 40),
        billAmount: money(body.billAmount),
        minimum_due: money(body.minimum_due),
      };
    },
  });
}
