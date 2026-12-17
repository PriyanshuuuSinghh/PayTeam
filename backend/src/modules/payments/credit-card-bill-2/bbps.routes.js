import { Router } from "express";
import { requireCurrentUser } from "../../../middlewares/auth.middleware.js";
import { requireCustomerFinancialKyc } from "../../kyc/financialEligibility.js";
import { getRedisClient } from "../../../config/redis.js";
import { getRedisConfig } from "../../../config/env.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createInspayClient } from "./inspay.client.js";
import { createInspayOperatorCatalogue } from "./inspayOperators.js";
import { assertBbpsCustomer, createBbpsService } from "./bbps.service.js";
import { resolveBbpsPricing } from "./bbps.repository.js";
import ApiError from "../../../utils/ApiError.js";

export function createBbpsRouter({ service } = {}) {
  const router = Router();
  function getService() {
    if (!service) {
      if (process.env.BBPS_READ_ENABLED !== "true")
        throw new ApiError(
          503,
          "Credit card bill fetching is temporarily unavailable",
          [],
          "BBPS_UNAVAILABLE",
        );
      const { keyPrefix } = getRedisConfig();
      const client = createInspayClient();
      const catalogue = createInspayOperatorCatalogue({
        client,
        getRedisClient,
        keyPrefix,
      });
      service = createBbpsService({
        client,
        catalogue,
        resolvePricing: resolveBbpsPricing,
        getRedisClient,
        keyPrefix,
      });
    }
    return service;
  }

  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use(requireCurrentUser);
  router.use((req, _res, next) => {
    try {
      assertBbpsCustomer(req.currentUserProfile);
      next();
    } catch (error) {
      next(error);
    }
  });
  router.use(requireCustomerFinancialKyc);
  router.get(
    "/operators",
    asyncHandler(async (req, res) => {
      res.json(
        new ApiResponse(200, await getService().listOperators(req.user.id)),
      );
    }),
  );
  router.post(
    "/bill-fetch",
    asyncHandler(async (req, res) => {
      res.json(
        new ApiResponse(
          200,
          await getService().fetchBill(req.user.id, req.body),
        ),
      );
    }),
  );
  return router;
}
