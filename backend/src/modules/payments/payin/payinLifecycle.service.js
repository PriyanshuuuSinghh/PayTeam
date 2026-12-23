import { pg5Failure } from "./pg5Diagnostics.js";
import { getRuntimeEnvironment } from "../../../config/env.js";
import { randomUUID } from "node:crypto";
import ApiError from "../../../utils/ApiError.js";
import { parsePaise, formatPaise } from "../money.js";
import {
  validateIdempotencyKey,
  hashIdempotencyPayload,
  assertIdempotencyPayloadMatches,
} from "../paymentIdempotency.js";
import {
  HOSTED_POLICY,
  LEGACY_HOSTED_POLICY,
  enforceAmountLimits,
  validateHostedSelection,
  storedHostedCalculation,
  readGatewayCheckoutPolicy,
  isProductionPaymentRuntime,
  assertStandardMethods,
} from "./checkoutPolicy.js";

import { getPayinGateway, payinPolicyEnv } from "./payinGateways.js";
import { safeProviderDiagnostic } from "./nixaPayin.client.js";
import { PROVIDER_SETTLEMENT_POLICY } from "./payinPricing.js";
const unavailable = () =>
  new ApiError(
    503,
    "Payment service is temporarily unavailable",
    [],
    "PG5_UNAVAILABLE",
  );
const uncertain = () =>
  new ApiError(
    503,
    "Payment outcome is not confirmed. Do not create a replacement order; check the existing transaction",
    [],
    "PG5_RECONCILIATION_REQUIRED",
  );
const noPayment = () =>
  new ApiError(404, "Payment not found", [], "PG5_NOT_FOUND");

// Internal evidence marker: never serializes into customer responses or errors.
const providerObservations = new WeakMap();

function createPayinLifecycle({
  repository,
  calculator = repository,
  provider,
  requestId = randomUUID,
  env = process.env,
  gatewayCode = "SILVER_PG_5",
  inFlightVerification = new Map(),
}) {
  const gateway = getPayinGateway(gatewayCode);
  if (!gateway) throw unavailable();
  const GATEWAY = gateway.code;
  const policyEnv = payinPolicyEnv(GATEWAY, env);
  async function get(userId, reference, ownedRow) {
    validateOwner(userId);
    if (
      typeof reference !== "string" ||
      !/^[A-Za-z0-9._:-]{8,64}$/.test(reference)
    )
      throw new ApiError(400, "Invalid payment reference");
    // Only the server-side dispatcher can supply a previously selected row.
    // Verify its identity before using it; money writes still reread under lock.
    if (
      ownedRow !== undefined &&
      (ownedRow?.user_id !== userId ||
        ownedRow.request_id !== reference ||
        ownedRow.gateway_code !== GATEWAY)
    )
      throw noPayment();
    const row = ownedRow ?? (await repository.findOwned(userId, reference));
    if (!row) throw noPayment();
    return row;
  }
  function fingerprint(userId, calculation) {
    return hashIdempotencyPayload({
      operation: "PG5_PREVIEW_V1",
      userId,
      calculation,
    });
  }
  async function eligibleCalculation(userId, requestedAmount, settlementType) {
    if (gateway.checkoutPaused) throw unavailable();
    // Legacy single-operator orders remain readable/reconcilable, never newly payable in production.
    if (isProductionPaymentRuntime(env) && settlementType === undefined)
      throw new ApiError(400, "Choose T+1 or Instant", [], "SETTLEMENT_TYPE_REQUIRED");
    // The default repository calculator validates eligibility under a shared lock.
    // Injected calculators still require the explicit eligibility guard.
    if (calculator !== repository) await repository.customerFor(userId);
    const calculation = await calculator.calculate({
      customerId: userId,
      serviceCode: "ADD_MONEY",
      requestedAmount,
      context: {
        gatewayCode: GATEWAY,
        ...(settlementType === undefined ? {} : { settlementType }),
      },
    });
    if (
      calculation?.selectedGateway?.code !== GATEWAY ||
      calculation.selectedGateway.operationallyAvailable !== true ||
      calculation.currency !== "INR" ||
      calculation.requestedAmount !== requestedAmount
    )
      throw unavailable();
    if (calculation.totalCustomerPayable !== requestedAmount) {
      throw new ApiError(
        409,
        "Add Money charges must be deducted from the wallet credit",
        [],
        "PG5_PRICING_CHANGED",
      );
    }
    try {
      await provider.assertReady();
    } catch {
      throw unavailable();
    }
    return calculation;
  }
  async function preview({ userId, amount, settlementType }) {
    validateOwner(userId);
    const requestedAmount = formatPaise(parsePaise(amount));
    if (settlementType !== undefined)
      enforceAmountLimits(
        validateHostedSelection(requestedAmount, settlementType),
        readGatewayCheckoutPolicy(GATEWAY, env, policyEnv),
      );
    const calculation = await eligibleCalculation(
      userId,
      requestedAmount,
      settlementType,
    );
    if (settlementType !== undefined) {
      if (
        calculation.policy !== HOSTED_POLICY ||
        calculation.settlementType !== settlementType
      )
        throw unavailable();
      return {
        amount: requestedAmount,
        settlementType,
        currency: "INR",
        ...(calculation.uniformOperatorCodes ? { uniformPricing: true } : {}),
        ...(calculation.deferredMethodVerification ||
        calculation.verificationPending
          ? { verificationPending: true }
          : {}),
        methods: calculation.methods.map(
          ({ pricingRules, ...method }) => method,
        ),
        publishedRateRules: calculation.methods.map((method) => ({
          operator: method.operator,
          charge: method.pricingRules?.charge,
          instantCharge:
            settlementType === "INSTANT"
              ? method.pricingRules?.instantCharge
              : null,
          coinsMultiplier: method.pricingRules?.coinsMultiplier,
        })),
        pricingFingerprint: fingerprint(userId, calculation),
      };
    }
    return {
      amount: requestedAmount,
      serviceCharge: calculation.totalCharges,
      instantCharge: calculation.instantCharge,
      walletCredit: calculation.netMainWalletCredit,
      coinsEarned: calculation.coinsEarned,
      currency: "INR",
      pricingFingerprint: fingerprint(userId, calculation),
    };
  }
  // PayTeam dashboard parallel reads: optional internal callback, never HTTP input.
  async function overview({ userId, loadAdditional }) {
    validateOwner(userId);
    const { balance, settlementBalance, payments, additional } =
      typeof loadAdditional === "function"
        ? await repository.overview(userId, { loadAdditional })
        : await repository.overview(userId);
    return {
      balance,
      settlementBalance,
      transactions: payments.map((row) => {
        const result = project(row);
        return getPayinGateway(row.gateway_code)?.checkoutPaused
          ? { ...result, canResumeCheckout: false }
          : result;
      }),
      ...(typeof loadAdditional === "function" ? { additional } : {}),
    };
  }
  function checkoutAllowed(row) {
    if (gateway.checkoutPaused) return false;
    const snapshot = storedHostedCalculation(row);
    if (snapshot && (snapshot.fundingPolicy !== PROVIDER_SETTLEMENT_POLICY || snapshot.reservedPaise !== "0"))
      return false;
    if (isProductionPaymentRuntime(env)) {
      if (
        !snapshot ||
        snapshot.uniformOperatorCodes ||
        snapshot.deferredMethodVerification ||
        snapshot.verificationPending ||
        !Array.isArray(snapshot.methods)
      )
        return false;
      try {
        assertStandardMethods(snapshot.methods);
        readGatewayCheckoutPolicy(GATEWAY, env, policyEnv);
      } catch {
        return false;
      }
    }
    return true;
  }
  function view(row, replayed = false, includeCheckout = false) {
    const allowed = checkoutAllowed(row);
    const result = project(row, replayed, includeCheckout && allowed);
    return allowed
      ? result
      : { ...result, payment_url: null, canResumeCheckout: false };
  }
  async function replayCheckout(row, includeCheckout) {
    if (
      row.status === "PENDING" &&
      row.payment_link &&
      !Number(row.reconciliation_required) &&
      checkoutAllowed(row)
    ) {
      await repository.customerFor(row.user_id);
      try {
        await provider.assertReady();
        provider.validateCheckoutUrl?.(row.payment_link);
      } catch {
        return { ...view(row, true), canResumeCheckout: false };
      }
    }
    return view(row, true, includeCheckout);
  }
  async function initiate({
    userId,
    amount,
    idempotencyKey,
    pricingFingerprint,
    settlementType,
  }) {
    validateOwner(userId);
    validateIdempotencyKey(idempotencyKey);
    const requestedAmount = formatPaise(parsePaise(amount));
    if (settlementType !== undefined)
      validateHostedSelection(requestedAmount, settlementType);
    const hash = hashIdempotencyPayload({
      operation:
        settlementType === undefined
          ? "SILVER_PG5_ADD_MONEY_V1"
          : HOSTED_POLICY,
      requestedAmount,
      currency: "INR",
      ...(GATEWAY === "SILVER_PG_5" ? {} : { gatewayCode: GATEWAY }),
      ...(settlementType === undefined
        ? {}
        : { settlementType, pricingFingerprint }),
    });
    const replay = await repository.findByKey(userId, idempotencyKey);
    if (replay) {
      const previous = storedHostedCalculation(replay);
      const replayHash =
        previous?.policy === LEGACY_HOSTED_POLICY &&
        settlementType !== undefined
          ? hashIdempotencyPayload({
              operation: LEGACY_HOSTED_POLICY,
              requestedAmount,
              currency: "INR",
              settlementType,
              pricingFingerprint,
            })
          : hash;
      assertIdempotencyPayloadMatches(replay, replayHash);
      if (replay.gateway_code !== GATEWAY)
        throw new ApiError(409, "Payment gateway mismatch");
      // Active, approved customer is required to resume a checkout, but not to
      // record a payment already completed by the provider.
      if (settlementType !== undefined && !storedHostedCalculation(replay))
        throw unavailable();
      return replayCheckout(replay, previous?.policy !== LEGACY_HOSTED_POLICY);
    }
    if (gateway.checkoutPaused) throw unavailable();
    if (settlementType !== undefined)
      enforceAmountLimits(
        validateHostedSelection(requestedAmount, settlementType),
        readGatewayCheckoutPolicy(GATEWAY, env, policyEnv),
      );
    const calculation = await eligibleCalculation(
      userId,
      requestedAmount,
      settlementType,
    );
    if (
      settlementType !== undefined &&
      (calculation.policy !== HOSTED_POLICY ||
        calculation.settlementType !== settlementType)
    )
      throw unavailable();
    // Public HTTP initiation requires a fingerprint. Internal fixture callers may
    // omit it; repository.create still revalidates the entire pricing snapshot.
    if (
      (settlementType !== undefined || pricingFingerprint !== undefined) &&
      pricingFingerprint !== fingerprint(userId, calculation)
    ) {
      throw new ApiError(
        409,
        "Pricing changed. Request a fresh preview before paying.",
        [],
        "PG5_PREVIEW_STALE",
      );
    }
    const reference = requestId();
    if (
      typeof reference !== "string" ||
      !/^[A-Za-z0-9._:-]{8,64}$/.test(reference)
    )
      throw unavailable();
    const creation = await repository.create({
      userId,
      requestId: reference,
      key: idempotencyKey,
      payloadHash: hash,
      calculation,
    });
    assertIdempotencyPayloadMatches(creation.payment, hash);
    if (creation.payment.gateway_code !== GATEWAY)
      throw new ApiError(409, "Payment gateway mismatch");
    if (!creation.created) {
      return replayCheckout(creation.payment, true);
    }
    let stage = "provider_initiation";
    try {
      const payment = await provider.initiate({
        customer: creation.customer,
        amount: formatPaise(creation.payment.payable_amount_paise),
        requestId: creation.payment.request_id,
      });
      // TXN means link created, never paid. Only a status check can settle money.
      stage = "persist_initiation";
      const result = view(
        await repository.saveInitiation(
          userId,
          creation.payment.request_id,
          payment,
        ),
        false,
        true,
      );
      const reason =
        payment.status === "FAILED"
          ? safeProviderDiagnostic({ reason: payment.diagnosticReason }).reason
          : undefined;
      return reason ? { ...result, initiationReason: reason } : result;
    } catch (error) {
      const code =
        typeof error?.code === "string" &&
        /^(?:PG5_|PG3_|PG2_|PG1_|PREMIUM_PG3_|ER_)[A-Z0-9_]{1,80}$/.test(
          error.code,
        )
          ? error.code
          : "PG5_UNCLASSIFIED_ERROR";
      console.error("[PayTeam pay-in initiation]", {
        gatewayCode: GATEWAY,
        requestId: creation.payment.request_id,
        stage,
        code,
        ...safeProviderDiagnostic(error?.details),
      });
      // Order was committed before the network call. Never automatically re-send
      // an ambiguous initiation; an order may already exist at NixaSoft.
      await repository
        .markUncertain(userId, creation.payment.request_id)
        .catch(() => {});
      const failure = uncertain();
      // Only the authenticated initiator receives this committed order reference.
      failure.paymentRequestId = creation.payment.request_id;
      // Only the allowlisted diagnostic category may leave the server.
      if (stage === "provider_initiation")
        failure.paymentInitiationReason = safeProviderDiagnostic(
          error?.details,
        ).reason;
      throw failure;
    }
  }
  async function getStatus({ userId, requestId }, ownedRow) {
    return view(await get(userId, requestId, ownedRow));
  }
  async function refresh({ userId, requestId }, ownedRow) {
    const row = await get(userId, requestId, ownedRow);
    if (["SUCCESS", "FAILED", "REVERSED"].includes(row.status))
      return view(row);
    const key = JSON.stringify([GATEWAY, userId, requestId]);
    const existing = inFlightVerification.get(key);
    if (existing) return existing;
    const pending = verifyPayment(userId, row);
    inFlightVerification.set(key, pending);
    try {
      return await pending;
    } finally {
      if (inFlightVerification.get(key) === pending)
        inFlightVerification.delete(key);
    }
  }
  // Admin reconciliation needs the actual authenticated gateway outcome, even
  // when the immutable pricing/settlement checks reject applying that outcome.
  // Only the existing refresh path may perform settlement; this method never
  // overrides it or retries a failed financial write.
  async function refreshForReconciliation(input, ownedRow) {
    const row = await get(input.userId, input.requestId, ownedRow);
    if (["SUCCESS", "FAILED", "REVERSED"].includes(row.status))
      return {
        ...view(row),
        verificationResult: "NOT_CHECKED",
        providerStatus: null,
      };
    if (provider.canVerify?.() === false) throw unavailable();
    // Historical inconsistent rows cannot enter the settlement engine. A
    // read-only lookup uses the immutable request/amount and any saved order ID.
    // Do not attach an order ID or rewrite a legacy payment snapshot here.
    const inconsistentOrderState =
      (row.status === "PENDING" && !row.provider_order_id) ||
      (row.status === "INITIATED" && Boolean(row.provider_order_id));
    const recordedSuccess = row.status === "PENDING" && hasStoredProviderSuccess(row);
    if (inconsistentOrderState || recordedSuccess) {
      if (getRuntimeEnvironment() === "production")
        await repository.requireFinancialKyc(input.userId);
      try {
        const verified = await readProviderStatus(row);
        if (!["SUCCESS", "PENDING", "FAILED"].includes(verified.status))
          throw unavailable();
        return {
          verificationResult: "VERIFIED_NOT_APPLIED",
          providerStatus: verified.status,
          verificationIssue: inconsistentOrderState
            ? "INCONSISTENT_SAVED_ORDER_STATE"
            : "STORED_PROVIDER_SUCCESS",
        };
      } catch (error) {
        if (error?.code === gateway.prefix + "_ORDER_NOT_FOUND")
          return { verificationResult: "NOT_FOUND", providerStatus: null };
        // Match existing refresh error semantics and diagnostics.
        throw verificationFailure("provider_status", error);
      }
    }
    try {
      const result = await refresh(input, row);
      const observed = providerObservations.get(result);
      return {
        ...result,
        providerStatus: observed ?? null,
        verificationResult: observed
          ? "VERIFIED"
          : result.providerLookup === "NOT_FOUND"
            ? "NOT_FOUND"
            : result.verificationRetryAfterSeconds
              ? "DEFERRED"
              : "NOT_CHECKED",
      };
    } catch (error) {
      const observed = providerObservations.get(error);
      if (observed && error.verificationStage === "apply_verified_status")
        return {
          verificationResult: "VERIFIED_NOT_APPLIED",
          providerStatus: observed,
          verificationIssue: error.verificationCause,
        };
      if (
        error.verificationStage === "provider_status" &&
        error.verificationCause === gateway.prefix + "_ORDER_NOT_FOUND"
      )
        return { verificationResult: "NOT_FOUND", providerStatus: null };
      throw error;
    }
  }
  function hasStoredProviderSuccess(row) {
    const stored = storedHostedCalculation(row);
    const response =
      typeof row.provider_response === "string"
        ? JSON.parse(row.provider_response)
        : row.provider_response;
    return Boolean(stored && response?.status === "SUCCESS");
  }
  function readProviderStatus(row) {
    return provider.checkStatus({
      requestId: row.request_id,
      orderId: row.provider_order_id,
      amount: formatPaise(row.payable_amount_paise),
    });
  }
  function verificationFailure(stage, error) {
    const failure = uncertain();
    // Internal only: preserve machine-readable causes, not raw provider data.
    failure.verificationStage = stage;
    if (stage === "provider_status")
      Object.defineProperty(failure, "verificationDiagnostic", {
        value: safeProviderDiagnostic(error?.details),
      });
    failure.verificationCause =
      typeof error?.code === "string" &&
      /^(?:PG5_|PG3_|PG2_|PG1_|PREMIUM_PG3_|ER_)[A-Z0-9_]{1,80}$/.test(
        error.code,
      )
        ? error.code
        : "PG5_UNCLASSIFIED_ERROR";
    return pg5Failure(failure, stage, error);
  }
  async function verifyPayment(userId, row) {
    const requestId = row.request_id;
    if (["SUCCESS", "FAILED", "REVERSED"].includes(row.status))
      return view(row);
    if (provider.canVerify?.() === false) return view(row);
    if (getRuntimeEnvironment() === "production")
      await repository.requireFinancialKyc(userId);
    const recovering = row.status === "INITIATED" && !row.provider_order_id;
    if (!recovering && (!row.provider_order_id || row.status !== "PENDING"))
      throw uncertain();
    // Give the original request (maximum provider timeout 60s) time to finish.
    if (recovering) {
      const createdAt = row.created_at
        ? new Date(row.created_at).getTime()
        : NaN;
      if (!Number.isFinite(createdAt)) throw uncertain();
      const remaining = 120000 - (Date.now() - createdAt);
      // A recently created order is in a normal waiting state. Return its
      // persisted pending view, not a provider error or a new payment request.
      if (remaining > 0)
        return {
          ...view(row),
          verificationRetryAfterSeconds: Math.ceil(remaining / 1000),
        };
    }
    if (hasStoredProviderSuccess(row)) return view(row);
    let verificationStage = "provider_status",
      observed;
    try {
      const verified = await readProviderStatus(row);
      observed = verified.status;
      verificationStage = "apply_verified_status";
      const result = view(
        await repository.applyVerifiedStatus(userId, row.request_id, verified),
      );
      if (["SUCCESS", "PENDING", "FAILED"].includes(observed))
        providerObservations.set(result, observed);
      return result;
    } catch (error) {
      if (
        verificationStage === "provider_status" &&
        recovering &&
        error?.code === gateway.prefix + "_ORDER_NOT_FOUND"
      ) {
        const current = await get(userId, row.request_id);
        // Never mark failed or release reserved funding on a not-found response.
        if (
          current.status === "INITIATED" &&
          !current.provider_order_id &&
          !current.payment_link
        ) {
          return { ...view(current), providerLookup: "NOT_FOUND" };
        }
        return view(current);
      }
      await repository.markUncertain(userId, row.request_id).catch(() => {});
      const failure = verificationFailure(verificationStage, error);
      if (
        verificationStage === "apply_verified_status" &&
        ["SUCCESS", "PENDING", "FAILED"].includes(observed)
      )
        providerObservations.set(failure, observed);
      throw failure;
    }
  }
  return Object.freeze({
    preview,
    overview,
    initiate,
    getStatus,
    refresh,
    refreshForReconciliation,
  });
}
function validateOwner(userId) {
  if (
    typeof userId !== "string" ||
    !/^[1-9]\d{0,19}$/.test(userId) ||
    BigInt(userId) > 18446744073709551615n
  )
    throw new ApiError(401, "Authentication required");
}
function project(row, replayed = false, includeCheckout = false) {
  // PayTeam checkout issuance evidence: a persisted provider link and order ID,
  // not a local browser claim or an INITIATED database reservation.
  const checkoutIssued = Boolean(
    row.provider_order_id &&
    (row.payment_link || Number(row.checkout_issued) === 1),
  );
  const hosted = storedHostedCalculation(row);
  const response =
    typeof row.provider_response === "string"
      ? JSON.parse(row.provider_response)
      : row.provider_response;
  if (hosted) {
    const paymentStatus =
      row.status === "REVERSED"
        ? "REVERSED"
        : response?.status === "SUCCESS"
          ? "SUCCESS"
          : row.status;
    const settled = response?.settlementStatus === "SETTLED";
    const settlementStatus =
      response?.settlementStatus ??
      (paymentStatus === "SUCCESS"
        ? "HELD"
        : paymentStatus === "FAILED"
          ? "CANCELLED"
          : "AWAITING_PAYMENT");
    const actual = response?.appliedPricing ?? null;
    return {
      checkoutIssued,
      transactionId: row.id,
      providerOrderId: row.provider_order_id ?? null,
      bankReference: row.utr ?? null,
      request_id: row.request_id,
      gateway: row.gateway_code,
      status: paymentStatus,
      providerStatus: paymentStatus,
      settlementStatus,
      settlementType: hosted.settlementType,
      currency: row.currency,
      payment_url:
        includeCheckout &&
        paymentStatus === "PENDING" &&
        hosted.policy === HOSTED_POLICY &&
        !Number(row.reconciliation_required)
          ? row.payment_link
          : null,
      amount: formatPaise(row.payable_amount_paise),
      requestedAmount: formatPaise(row.requested_amount_paise),
      walletCredit: actual?.walletCredit ?? null,
      coinsEarned: actual?.coinsEarned ?? null,
      totalDeductions: actual?.totalCharges ?? null,
      serviceCharge: actual?.serviceCharge ?? null,
      instantCharge: actual?.instantCharge ?? null,
      paymentMethod: hosted.uniformOperatorCodes
        ? (response?.providerMode ?? row.payment_method ?? null)
        : (actual?.operator?.name ??
          response?.providerMode ??
          row.payment_method ??
          null),
      ...(hosted.uniformOperatorCodes ? { uniformPricing: true } : {}),
      ...((hosted.deferredMethodVerification || hosted.verificationPending) &&
      !actual
        ? { verificationPending: true }
        : {}),
      cashback: "0.00",
      rewardPoints: "0",
      walletCredited: settled,
      canResumeCheckout:
        hosted.policy === HOSTED_POLICY &&
        paymentStatus === "PENDING" &&
        Boolean(row.payment_link) &&
        !Number(row.reconciliation_required),
      ...(actual
        ? {}
        : {
            methods: hosted.methods.map(
              ({ pricingRules, ...method }) => method,
            ),
          }),
      createdAt: row.created_at ?? null,
      reconciliation_required:
        Boolean(Number(row.reconciliation_required)) ||
        settlementStatus === "HELD",
      replayed,
    };
  }
  return {
    checkoutIssued,
    transactionId: row.id,
    providerOrderId: row.provider_order_id ?? null,
    bankReference: row.utr ?? null,
    request_id: row.request_id,
    gateway: row.gateway_code,
    status: row.status,
    payment_url:
      includeCheckout &&
      row.status === "PENDING" &&
      !Number(row.reconciliation_required)
        ? row.payment_link
        : null,
    amount: formatPaise(row.payable_amount_paise),
    requestedAmount: formatPaise(row.requested_amount_paise),
    walletCredit: formatPaise(row.wallet_credit_paise),
    cashback: formatPaise(row.cashback_paise),
    rewardPoints: String(row.reward_points),
    coinsEarned: String(row.coins_earned ?? "0.000000"),
    currency: row.currency,
    settlementStatus:
      row.status === "SUCCESS"
        ? "SETTLED"
        : row.status === "FAILED"
          ? "CANCELLED"
          : "AWAITING_PAYMENT",
    walletCredited: row.status === "SUCCESS",
    paymentMethod: row.payment_method ?? null,
    totalDeductions: formatPaise(
      BigInt(row.requested_amount_paise) - BigInt(row.wallet_credit_paise),
    ),
    createdAt: row.created_at ?? null,
    reconciliation_required: Boolean(Number(row.reconciliation_required)),
    replayed,
  };
}
export { createPayinLifecycle, project as projectPayment };
