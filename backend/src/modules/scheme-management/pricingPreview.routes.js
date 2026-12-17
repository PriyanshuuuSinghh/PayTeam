import { Router } from "express";
import { requireCustomerFinancialKyc } from "../kyc/financialEligibility.js";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import asyncHandler from "../../utils/asyncHandler.js";
import ApiResponse from "../../utils/ApiResponse.js";
import { validateEmptyAction } from "./schemeManagement.validator.js";
import {
  previewPricing,
  issuePricingQuote,
  getPricingQuote,
  acceptPricingQuote,
} from "./pricingPreview.service.js";

const router = Router();
router.use(requireAuth);

function response(read, status = 200) {
  return asyncHandler(async (req, res) => {
    const data = await read(req);
    res
      .set("Cache-Control", "no-store")
      .status(status)
      .json(new ApiResponse(status, data));
  });
}

router.post(
  "/preview",
  response((req) => previewPricing(req.body, req.user.id)),
);
router.post(
  "/quotes",
  requireCustomerFinancialKyc,
  response((req) => issuePricingQuote(req.body, req.user.id), 201),
);
router.get(
  "/quotes/:quoteId",
  response((req) => getPricingQuote(req.params.quoteId, req.user.id)),
);
router.post(
  "/quotes/:quoteId/accept",
  requireCustomerFinancialKyc,
  response((req) => {
    validateEmptyAction(req.body);
    return acceptPricingQuote(req.params.quoteId, req.user.id);
  }),
);

export default router;
