import ApiError from "../../../utils/ApiError.js";
import { parsePaise } from "../money.js";

const HOSTED_POLICY = "PG5_HOSTED_METHODS_INITIATION_V1";
const TEST_CAP_PAISE = 2000n;
const SETTLEMENT_TYPES = new Set(["T_PLUS_1", "INSTANT"]);
function initiationTestConfigured(env = process.env) {
  return env.APP_ENV === "development" && (!env.NODE_ENV || env.NODE_ENV === "development") &&
    env.PAYTEAM_PG5_INITIATION_TEST_ENABLED === "true" &&
    env.PAYTEAM_SILVER_PG5_ROUTES_ENABLED === "true" &&
    /^[1-9]\d{0,19}$/.test(env.PAYTEAM_PG5_INITIATION_TEST_USER_ID || "");
}
function requireTestOwner(userId, env = process.env) {
  if (!initiationTestConfigured(env) || userId !== env.PAYTEAM_PG5_INITIATION_TEST_USER_ID) {
    throw new ApiError(503, "Live payment initiation is restricted to the authorized development test account", [], "PG5_TEST_ONLY");
  }
}
function validateHostedSelection(amount, settlementType) {
  if (!SETTLEMENT_TYPES.has(settlementType)) throw new ApiError(400, "Choose T+1 or Instant", [], "SETTLEMENT_TYPE_REQUIRED");
  const paise = parsePaise(amount);
  // PayTeam's explicit amount-selection rule, not a provider requirement. Never alter a confirmed amount.
  if (paise % 1000n === 0n) throw new ApiError(400, "Choose a non-round amount before reviewing charges", [], "PG5_NON_ROUND_AMOUNT_REQUIRED");
  return paise;
}
function requireTestAmount(paise) {
  if (paise > TEST_CAP_PAISE) throw new ApiError(400, "Development checkout is limited to INR 20", [], "PG5_TEST_AMOUNT_LIMIT");
}
function storedHostedCalculation(row) {
  const raw = row?.calculation_snapshot;
  const snapshot = typeof raw === "string" ? JSON.parse(raw) : raw;
  return snapshot?.policy === HOSTED_POLICY ? snapshot : null;
}
export { HOSTED_POLICY, TEST_CAP_PAISE, SETTLEMENT_TYPES, initiationTestConfigured, requireTestOwner, validateHostedSelection, requireTestAmount, storedHostedCalculation };
