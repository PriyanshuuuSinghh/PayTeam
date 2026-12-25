import { Router } from "express";
import { requireCurrentUser } from "../../../middlewares/auth.middleware.js";
import { requireCustomerFinancialKyc } from "../../kyc/financialEligibility.js";
import { getRedisClient } from "../../../config/redis.js";
import { getRedisConfig } from "../../../config/env.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createInspayClient } from "./inspay.client.js";
import { createNixaBbpsClient } from "./nixaBbps.client.js";
import { BBPS_2_SERVICE_CODE } from "./bbpsPricing.js";
import { createInspayOperatorCatalogue } from "./inspayOperators.js";
import { assertBbpsCustomer, createBbpsService } from "./bbps.service.js";
import { resolveBbpsPricing } from "./bbps.repository.js";
import ApiError from "../../../utils/ApiError.js";
import { createBbpsOrdersRepository } from "./bbpsOrders.repository.js";
import { createBbpsPaymentService } from "./bbpsPayment.service.js";

export function createBbpsRouter({ service, paymentService, nixa = false } = {}) {
  const router = Router();
  const readEnabledKey = nixa ? "BBPS_2_READ_ENABLED" : "BBPS_READ_ENABLED";
  function getService() {
    if (!service) {
      if (process.env[readEnabledKey] !== "true")
        throw new ApiError(
          503,
          "Credit card bill fetching is temporarily unavailable",
          [],
          "BBPS_UNAVAILABLE",
        );
      const { keyPrefix } = getRedisConfig();
      const client = nixa ? createNixaBbpsClient() : createInspayClient();
      const catalogue = createInspayOperatorCatalogue({
        client,
        getRedisClient,
        keyPrefix,
        ...(nixa ? { cacheKey: "bbps:nixa:operators:credit-card" } : {}),
      });
      service = createBbpsService({
        client,
        catalogue,
        resolvePricing: nixa ? userId => resolveBbpsPricing(userId, BBPS_2_SERVICE_CODE) : resolveBbpsPricing,
        getRedisClient,
        keyPrefix,
        readEnabledKey,
        ...(nixa ? { namespace: "bbps2", providerFee: null, readPolicy: () => { throw new ApiError(503, "BBPS 2 payment is not enabled", [], "BBPS_PAYMENT_DISABLED"); } } : {}),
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
  // NixaSoft rollout is read-only. No quote/payment/order routes are mounted yet.
  if (nixa) return router;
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
