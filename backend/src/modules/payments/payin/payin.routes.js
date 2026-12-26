import { requireCustomerFinancialKyc } from "../../kyc/financialEligibility.js";
import { customerDmtEnabled } from "../../scheme-management/transferPricing.service.js";
import { serviceIntegration } from "../../scheme-management/serviceIntegration.js";
import { resolveBbpsPricing } from "../bbps/bbps.repository.js";
import { Router } from "express";
import pool from "../../../config/db.js";
import { getRedisClient } from "../../../config/redis.js";
import { getRedisConfig } from "../../../config/env.js";
import { requireAuth } from "../../../middlewares/auth.middleware.js";
import ApiError from "../../../utils/ApiError.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createPayinService } from "./payin.service.js";
import { safeProviderDiagnostic } from "./nixaPayin.client.js";
import { getPayinGateway, gatewayCodes } from "./payinGateways.js";
import { projectCustomerServiceAvailability } from "../shared/customerServiceAvailability.js";
import { createCustomerDashboardReader } from "../shared/customerDashboard.js";
import { SETTLEMENT_TYPES } from "./checkoutPolicy.js";

// Shared Redis, not an in-memory limiter: multiple app instances must observe
// the same per-customer cooldown. Limits are provisional development defaults.
function createPayinThrottle({
  getClient = getRedisClient,
  getPrefix = () => getRedisConfig().keyPrefix,
} = {}) {
  return async (userId, operation) => {
    const seconds =
      operation === "preview" ? 1 : operation === "initiate" ? 3 : 10;
    if (
      typeof userId !== "string" ||
      !/^[1-9]\d{0,19}$/.test(userId) ||
      !["preview", "initiate", "refresh"].includes(operation)
    ) {
      throw new ApiError(400, "Invalid payment request");
    }
    let result;
    try {
      const redis = await getClient();
      result = await redis.set(
        `${getPrefix()}:pg5:cooldown:${operation}:${userId}`,
        "1",
        { NX: true, EX: seconds },
      );
    } catch {
      throw new ApiError(
        503,
        "Payment service is temporarily unavailable",
        [],
        "PG5_UNAVAILABLE",
      );
    }
    if (result === null)
      throw new ApiError(
        429,
        "Please wait before retrying the payment request",
        [],
        "PG5_RATE_LIMITED",
      );
    if (result !== "OK")
      throw new ApiError(
        503,
        "Payment service is temporarily unavailable",
        [],
        "PG5_UNAVAILABLE",
      );
  };
}

function validatePaymentSelection(body, initiation = false) {
  const allowed = ["amount", "settlementType", "gatewayCode"];
  if (initiation) allowed.push("pricingFingerprint");
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some(key => !allowed.includes(key)) ||
    (body.gatewayCode !== undefined && !getPayinGateway(body.gatewayCode)) ||
    typeof body.amount !== "string" ||
    !SETTLEMENT_TYPES.has(body.settlementType) ||
    (initiation && (
      typeof body.pricingFingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(body.pricingFingerprint)
    ))
  ) {
    throw new ApiError(
      400,
      initiation
        ? "Amount and accepted pricing preview are required"
        : "Amount and settlement type are required",
      [],
      "PG5_INVALID_REQUEST",
    );
  }
}

function createPayinRouter({
  readOnly = false,
  service = createPayinService(pool),
  throttle = createPayinThrottle(),
  dashboardReader = createCustomerDashboardReader({
    db: pool,
    payinService: service,
    gatewayCodes,
  }),
} = {}) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use(requireAuth);

  router.get(
    "/dashboard/overview",
    asyncHandler(async (req, res) => {
      // Keep the original unsectioned response for older clients.
      const section = req.query.section;
      if (section !== undefined && section !== "balances" && section !== "analytics")
        throw new ApiError(400, "Invalid dashboard section");
      const started = performance.now();
      const timing = () => [
        ...(Number.isFinite(req.payteamAuthDurationMs) ? ["auth;dur=" + req.payteamAuthDurationMs.toFixed(1)] : []),
        "dashboard;dur=" + (performance.now() - started).toFixed(1),
      ].join(", ");
      try {
        const data = section === "balances"
          ? await service.dashboardBalances({ userId: req.user.id })
          : await dashboardReader({
              userId: req.user.id,
              ...(section === "analytics" ? { analyticsOnly: true } : {}),
            });
        res.set("Server-Timing", timing());
        res.status(200).json(new ApiResponse(200, data));
      } catch (error) {
        // Never log SQL text, account IDs, parameters, tokens or balances.
        const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,48}$/.test(error.code)
          ? error.code : "UNCLASSIFIED";
        console.error("[PayTeam Dashboard read]", {
          section: section ?? "overview",
          durationMs: Math.round(performance.now() - started),
          code,
        });
        res.set("Server-Timing", timing());
        throw error;
      }
    }),
  );

  router.get("/customer/services", requireCustomerFinancialKyc, asyncHandler(async (req, res) => {
    const userId = req.user.id;
    // A missing configuration for one service must not hide a healthy sibling.
    const [money, bill, transfer] = await Promise.allSettled([
      !readOnly && service.listGateways({ userId }),
      serviceIntegration("BBPS").paymentConfigured && resolveBbpsPricing(userId),
      process.env.NIXASOFT_DMT_PAYOUT_ENABLED === "true" && customerDmtEnabled(pool, userId),
    ]);
    res.json(new ApiResponse(200, projectCustomerServiceAvailability({ money, bill, transfer })));
  }));

  router.get(
    "/customer/wallet-summary",
    asyncHandler(async (req, res) => {
      const data = await service.walletSummary({ userId: req.user.id });
      res.status(200).json(new ApiResponse(200, data));
    }),
  );

  router.get(
    "/customer/activity",
    asyncHandler(async (req, res) => {
      const data = await service.activity({
        userId: req.user.id,
        kind: req.query.kind,
        before: req.query.before,
        direction: req.query.direction,
        source: req.query.source,
        from: req.query.from,
        to: req.query.to,
      });
      res.status(200).json(new ApiResponse(200, data));
    }),
  );

  router.get(
    "/add-money/overview",
    asyncHandler(async (req, res) => {
      res
        .status(200)
        .json(
          new ApiResponse(200, await service.overview({ userId: req.user.id })),
        );
    }),
  );
  // Persisted, owner-scoped status only. Provider verification is a separate POST.
  router.get(
    "/:requestId",
    asyncHandler(async (req, res) => {
      const data = await service.getStatus({
        userId: req.user.id,
        requestId: req.params.requestId,
      });
      const invoice = readOnly
        ? { ...data, canVerify: false, canResumeCheckout: false, payment_url: null }
        : data;
      res.status(200).json(new ApiResponse(200, invoice));
    }),
  );
  if (readOnly) return router;

  router.get(
    "/add-money/gateways",
    asyncHandler(async (req, res) => {
      const started = performance.now();
      const data = await service.listGateways({ userId: req.user.id });
      res.set(
        "Server-Timing",
        "gateways;dur=" + (performance.now() - started).toFixed(1),
      );
      res.status(200).json(new ApiResponse(200, data));
    }),
  );
  router.post(
    "/add-money/preview",
    asyncHandler(async (req, res) => {
      validatePaymentSelection(req.body);
      await throttle(req.user.id, "preview");
      res
        .status(200)
        .json(
          new ApiResponse(
            200,
            await service.preview({
              userId: req.user.id,
              amount: req.body.amount,
              settlementType: req.body.settlementType,
              ...(req.body.gatewayCode === undefined
                ? {}
                : { gatewayCode: req.body.gatewayCode }),
            }),
          ),
        );
    }),
  );
  router.post(
    "/add-money",
    asyncHandler(async (req, res) => {
      validatePaymentSelection(req.body, true);
      await throttle(req.user.id, "initiate");
      try {
        const data = await service.initiate({
          userId: req.user.id,
          amount: req.body.amount,
          idempotencyKey: req.get("Idempotency-Key"),
          pricingFingerprint: req.body.pricingFingerprint,
          settlementType: req.body.settlementType,
          ...(req.body.gatewayCode === undefined
            ? {}
            : { gatewayCode: req.body.gatewayCode }),
        });
        const status = data.replayed ? 200 : 201;
        res.status(status).json(new ApiResponse(status, data));
      } catch (error) {
        // Return only the owner-scoped reference of an already committed order.
        if (
          error instanceof ApiError &&
          error.code === "PG5_RECONCILIATION_REQUIRED" &&
          typeof error.paymentRequestId === "string" &&
          /^[A-Za-z0-9._:-]{8,64}$/.test(error.paymentRequestId)
        ) {
          return res.status(503).json({
            success: false,
            code: error.code,
            // PayTeam safe initiation reason: no raw provider response or credentials.
            message:
              "Payment outcome is not confirmed. Check the existing order.",
            requestId: error.paymentRequestId,
            ...safeProviderDiagnostic({
              reason: error.paymentInitiationReason,
            }),
          });
        }
        throw error;
      }
    }),
  );

  // Status verification can settle money; use POST, never browser redirect data.
  router.post(
    "/:requestId/refresh",
    asyncHandler(async (req, res) => {
      if (
        req.body !== undefined &&
        (!req.body ||
          typeof req.body !== "object" ||
          Array.isArray(req.body) ||
          Object.keys(req.body).length !== 0)
      ) {
        throw new ApiError(
          400,
          "Payment verification does not accept a request body",
          [],
          "PG5_INVALID_REQUEST",
        );
      }
      await throttle(req.user.id, "refresh");
      const data = await service.refresh({
        userId: req.user.id,
        requestId: req.params.requestId,
      });
      res.status(200).json(new ApiResponse(200, data));
    }),
  );
  return router;
}

export { createPayinRouter, createPayinThrottle };
