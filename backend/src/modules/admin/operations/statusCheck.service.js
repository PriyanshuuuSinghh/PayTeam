import ApiError from "../../../utils/ApiError.js";
import { createPayinService } from "../../payments/payin/payin.service.js";
import { createPayinThrottle } from "../../payments/payin/payin.routes.js";
import { safeProviderDiagnostic } from "../../payments/payin/nixaPayin.client.js";
import {
  getPayinGateway,
  payinRoutesEnabled,
} from "../../payments/payin/payinGateways.js";
import { createBbpsPaymentService } from "../../payments/credit-card-bill-2/bbpsPayment.service.js";
import { createBbpsOrdersRepository } from "../../payments/credit-card-bill-2/bbpsOrders.repository.js";
import {
  createInspayClient,
  inspayConfigured,
} from "../../payments/credit-card-bill-2/inspay.client.js";
import { one } from "./repository.js";
import { actorId, choice, fields, invalid, reference } from "./validation.js";

export function createStatusCheckCapability(env = process.env) {
  return (row) => {
    if (row.service === "PG") {
      if (
        !payinRoutesEnabled(env) ||
        !["INITIATED", "PENDING"].includes(row.status)
      )
        return false;
      const gateway = getPayinGateway(row.gateway);
      if (!gateway) return false;
      try {
        const provider = gateway.provider({ env });
        return provider.canVerify?.() !== false && provider.statusConfigured();
      } catch {
        return false;
      }
    }
    return (
      row.service === "BBPS" &&
      row.status === "PENDING" &&
      env.BBPS_STATUS_ENABLED === "true" &&
      inspayConfigured(env)
    );
  };
}

const transactionSql = {
  PG: `SELECT CAST(user_id AS CHAR) AS customerId, request_id AS requestId,
    gateway_code AS gateway,status,provider_order_id AS providerReference,utr,
    CAST(reconciliation_required AS UNSIGNED) AS flagged
    FROM payment_transactions WHERE request_id=?`,
  BBPS: `SELECT CAST(user_id AS CHAR) AS customerId,request_id AS requestId,
    status,provider_reference AS providerReference,provider_operator_reference AS utr,0 AS flagged
    FROM bbps_orders WHERE request_id=?`,
};

// Admin-only diagnostics for the existing fail-closed pay-in verification.
export class StatusCheckUnconfirmedError extends ApiError {
  constructor(row, error, log) {
    const engineStage = error.verificationStage;
    const stage = ["provider_status", "apply_verified_status"].includes(
      engineStage,
    )
      ? engineStage
      : "transaction_state";
    const cause =
      typeof error.verificationCause === "string" &&
      /^(?:PG5_|PG3_|PG2_|PG1_|PREMIUM_PG3_|ER_)[A-Z0-9_]{1,80}$/.test(
        error.verificationCause,
      )
        ? error.verificationCause
        : row.status === "PENDING" && !row.providerReference
          ? "MISSING_PROVIDER_REFERENCE"
          : "UNCONFIRMED_TRANSACTION_STATE";
    const message =
      stage === "apply_verified_status"
        ? "The provider status could not be safely applied to this transaction. No manual change was made."
        : stage === "provider_status"
          ? "The provider could not confirm this transaction. Check again later."
          : "This transaction cannot currently be verified using the saved payment details.";
    super(503, message, [], "PG5_RECONCILIATION_REQUIRED");
    log("[PayTeam Reconciliation Check]", {
      gateway: getPayinGateway(row.gateway)?.code ?? "UNSUPPORTED",
      requestSuffix: row.requestId.slice(-4),
      recordedStatus: row.status,
      hasProviderReference: Boolean(row.providerReference),
      stage,
      cause,
      ...(stage === "provider_status"
        ? safeProviderDiagnostic(error.verificationDiagnostic)
        : {}),
    });
  }
}

export function createStatusCheckService(
  db,
  {
    env = process.env,
    canCheck = createStatusCheckCapability(env),
    payin = createPayinService(db, { env }),
    bbps = createBbpsPaymentService({
      repository: createBbpsOrdersRepository({ db }),
      client: createInspayClient({ env }),
      env,
    }),
    throttle = createPayinThrottle(),
    log = console.warn,
  } = {},
) {
  return {
    canCheck,
    async check(adminId, body) {
      fields(body, ["service", "requestId"]);
      const actor = actorId(adminId);
      const service = choice(body.service, ["PG", "BBPS"], "service");
      const requestId = reference(body.requestId);
      if (
        service === "PG"
          ? !/^[A-Za-z0-9._:-]{8,64}$/.test(requestId)
          : !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
              requestId,
            )
      )
        throw invalid("Invalid transaction reference");
      const read = async () => {
        const row = await one(db, transactionSql[service], [requestId]);
        if (!row) throw new ApiError(404, "Transaction not found");
        return { ...row, service };
      };
      const row = await read();
      if (!canCheck(row))
        throw new ApiError(
          409,
          "Status verification is not available for this transaction.",
          [],
          "STATUS_CHECK_UNAVAILABLE",
        );
      // Existing Redis cooldown per admin and owner; BBPS also claims its
      // existing database status lease, coordinating with the background worker.
      await throttle(actor, "refresh");
      const userId = actorId(row.customerId);
      if (actor !== userId) await throttle(userId, "refresh");
      let outcome;
      try {
        outcome =
          service === "PG"
            ? await payin.refreshForReconciliation({
                userId,
                requestId: row.requestId,
              })
            : await bbps.readOrder(userId, row.requestId, { refresh: true });
      } catch (error) {
        if (
          service === "PG" &&
          error instanceof ApiError &&
          error.statusCode === 503 &&
          error.code === "PG5_RECONCILIATION_REQUIRED"
        )
          throw new StatusCheckUnconfirmedError(row, error, log);
        throw error;
      }
      const current = await read();
      if (
        service === "PG" &&
        outcome.verificationResult === "VERIFIED_NOT_APPLIED"
      ) {
        log("[PayTeam Reconciliation Check]", {
          gateway: getPayinGateway(row.gateway)?.code ?? "UNSUPPORTED",
          requestSuffix: row.requestId.slice(-4),
          recordedStatus: current.status,
          observedStatus: outcome.providerStatus,
          stage: "verified_not_applied",
          cause: outcome.verificationIssue,
        });
      }
      // These services can deliberately defer a check or retain pending state.
      // Never label every successful HTTP response as a verified provider result.
      return {
        requestId: current.requestId,
        status: current.status,
        ...(service === "PG"
          ? { verificationResult: outcome.verificationResult }
          : {}),
        providerStatus:
          service === "PG" ? (outcome.providerStatus ?? null) : null,
        settlementStatus:
          service === "PG" ? (outcome.settlementStatus ?? null) : null,
        providerReference: current.providerReference,
        utr: current.utr,
        flagged: Number(current.flagged) === 1,
        statusCheckAvailable: canCheck(current),
      };
    },
  };
}
