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
import { createBbpsOrdersRepository } from "./bbpsOrders.repository.js";
import { createBbpsPaymentService } from "./bbpsPayment.service.js";

export function createBbpsRouter({ service, paymentService } = {}) {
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

  function getPaymentService() {
    if (!paymentService) {
      const { keyPrefix } = getRedisConfig();
      const client = createInspayClient();
      paymentService = createBbpsPaymentService({
        repository: createBbpsOrdersRepository(),
        client,
        catalogue: createInspayOperatorCatalogue({
          client,
          getRedisClient,
          keyPrefix,
        }),
        getRedisClient,
        keyPrefix,
      });
    }
    return paymentService;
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
  router.post(
    "/quote",
    asyncHandler(async (req, res) => {
      res.json(new ApiResponse(200, await getService().quoteAmount(req.user.id, req.body)));
    }),
  );
  router.post(
    "/bill-pay",
    asyncHandler(async (req, res) => {
      res.json(
        new ApiResponse(
          200,
          await getPaymentService().pay(
            req.user.id,
            req.body,
            req.get("Idempotency-Key"),
          ),
        ),
      );
    }),
  );
  router.get(
    "/orders/:orderId",
    asyncHandler(async (req, res) => {
      res.json(
        new ApiResponse(
          200,
          await getPaymentService().readOrder(req.user.id, req.params.orderId),
        ),
      );
    }),
  );
  router.post(
    "/orders/:orderId/status",
    asyncHandler(async (req, res) => {
      res.json(
        new ApiResponse(
          200,
          await getPaymentService().readOrder(req.user.id, req.params.orderId, {
            refresh: true,
          }),
        ),
      );
    }),
  );
  return router;
}
