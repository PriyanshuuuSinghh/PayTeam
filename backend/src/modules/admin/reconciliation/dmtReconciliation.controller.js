import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { invalid } from "../../payments/payment.errors.js";

const requiredFields = ["amount", "status", "evidenceReference"];
const allowedFields = [...requiredFields, "utr"];

export function createDmtFundedReconciliationController({ reconcileFundedPayout }) {
  return createOutcomeHandler(reconcileFundedPayout, true, "Unexpected payout reconciliation fields");
}

export function createDmtDevelopmentReconciliationController({ reconcileDevelopmentPayout }) {
  return createOutcomeHandler(reconcileDevelopmentPayout, false, "Unexpected reconciliation fields");
}

function createOutcomeHandler(reconcile, requireOutcomeFields, invalidMessage) {
  return asyncHandler(async (req, res) => {
    const fields = req.body;
    if (
      !fields ||
      typeof fields !== "object" ||
      Array.isArray(fields) ||
      (requireOutcomeFields && !requiredFields.every((key) => Object.hasOwn(fields, key))) ||
      Object.keys(fields).some((key) => !allowedFields.includes(key))
    ) {
      throw invalid(invalidMessage);
    }

    const receipt = await reconcile({
      ...fields,
      adminId: req.user.id,
      requestId: req.params.requestId,
    });
    res.json(new ApiResponse(200, receipt));
  });
}

export function createDmtReconciliationQueueController({ list, developmentAvailable }) {
  return asyncHandler(async (req, res) => {
    const raw = req.query.offset;
    if (Array.isArray(raw) || (raw !== undefined && !/^(0|[1-9]\d{0,6})$/.test(raw))) {
      throw invalid("Invalid reconciliation offset");
    }
    const data = await list({ offset: raw === undefined ? 0 : Number(raw), developmentAvailable });
    res.json(new ApiResponse(200, data));
  });
}
