import { gatewayCodes } from "./payinGateways.js";
import { HOSTED_POLICY } from "./checkoutPolicy.js";

function pendingSettlementPaise(codes = gatewayCodes) {
  if (!Array.isArray(codes) || codes.length === 0) {
    throw new Error("At least one payment gateway code is required");
  }

  const placeholders = codes.map(() => "?").join(", ");

  return {
    sql: `CAST(COALESCE((
      SELECT SUM(p.wallet_credit_paise)
      FROM payment_transactions p
      WHERE p.user_id = u.id
        AND p.gateway_code IN (${placeholders})
        AND p.status = 'SUCCESS'
        AND p.reconciliation_required = 0
        AND p.wallet_credit_paise > 0
        AND JSON_UNQUOTE(JSON_EXTRACT(p.calculation_snapshot, '$.policy')) = ?
        AND JSON_UNQUOTE(JSON_EXTRACT(p.calculation_snapshot, '$.settlementType')) = 'T_PLUS_1'
        AND JSON_UNQUOTE(JSON_EXTRACT(p.provider_response, '$.source')) = 'check-status'
        AND JSON_UNQUOTE(JSON_EXTRACT(p.provider_response, '$.status')) = 'SUCCESS'
        AND JSON_UNQUOTE(JSON_EXTRACT(p.provider_response, '$.settlementStatus'))
          IN ('AWAITING_FUNDS', 'AWAITING_RELEASE')
    ), 0) AS CHAR)`,
    params: [...codes, HOSTED_POLICY],
  };
}

export { pendingSettlementPaise };