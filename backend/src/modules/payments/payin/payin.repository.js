import { requireFinancialKyc } from "../../kyc/financialEligibility.js";
import { fingerprintPayinRecovery } from "../../kyc/bank-details/bankAccountEncryption.js";
import { hashIdempotencyPayload } from "../paymentIdempotency.js";
import { grantPayoutEligibility, readPayoutEligibility, verifyEligibilityProof } from "../payout/payoutEligibility.js";
import { activePayoutReservationPaise } from "../payout/payoutWallet.js";
import { pg5Failure } from "./pg5Diagnostics.js";
import { createHash } from "node:crypto";
import ApiError from "../../../utils/ApiError.js";
import { parsePaise, unsigned, formatPaise } from "../money.js";
import { reconciliationRequired as unavailable } from "../payment.errors.js";
import { createPayinPricing, pricingChanged, PROVIDER_SETTLEMENT_POLICY, T1_DELAY_HOURS } from "./payinPricing.js";
import {
  HOSTED_POLICY,
  LEGACY_HOSTED_POLICY,
  isProductionPaymentRuntime,
  storedHostedCalculation,
  readCheckoutPolicy,
  resolveVerifiedMethod,
  assertSilverSettlementContract,
} from "./checkoutPolicy.js";
import {
  availableFunding,
  finishInstant,
  recordT1Funding,
  validateFundingReference,
} from "./funding.js";
import { getPayinGateway, gatewayCodes, payinPolicyEnv } from "./payinGateways.js";
import { verifiedPg1StatusOperator } from "./payinCallback.js";

const isProviderSettled = (snapshot) =>
  snapshot?.policy === HOSTED_POLICY &&
  snapshot.fundingPolicy === PROVIDER_SETTLEMENT_POLICY;
const MAX_WALLET_PAISE = 999999999999999999n;
const TERMINAL = new Set(["SUCCESS", "FAILED", "REVERSED"]);
const fields = `CAST(id AS CHAR) AS id, CAST(user_id AS CHAR) AS user_id,
  request_id, idempotency_payload_hash, gateway_code, status, provider_order_id, payment_link,
  EXISTS(SELECT 1 FROM payment_state_events e WHERE e.payment_id=payment_transactions.id
    AND e.new_state='PENDING' AND e.reason='PG5_INITIATION_RESPONSE') AS checkout_issued,
  CAST(requested_amount_paise AS CHAR) AS requested_amount_paise,
  CAST(payable_amount_paise AS CHAR) AS payable_amount_paise,
  CAST(wallet_credit_paise AS CHAR) AS wallet_credit_paise,
  CAST(cashback_paise AS CHAR) AS cashback_paise, CAST(reward_points AS CHAR) AS reward_points,
  CAST(coins_earned AS CHAR) AS coins_earned,
  reconciliation_required, currency, calculation_snapshot, provider_response, payment_method, utr, completed_at, created_at, updated_at`;
const denied = () =>
  new ApiError(
    403,
    "An active customer with approved KYC, an assigned scheme and a wallet is required",
    [],
    "PG5_CUSTOMER_INELIGIBLE",
  );
const mismatch = () =>
  new ApiError(
    409,
    "Payment evidence does not match the stored transaction",
    [],
    "PG5_EVIDENCE_MISMATCH",
  );

function decimalPaise(value) {
  if (typeof value !== "string" || !/^\d{1,16}(?:\.\d{1,2})?$/.test(value))
    throw unavailable();
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}
function decimalCoins(value) {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d{0,31})(?:\.\d{1,6})?$/.test(value)
  )
    throw unavailable();
  const [whole, fraction = ""] = value.split(".");
  return `${whole}.${fraction.padEnd(6, "0")}`;
}
function coinsArePositive(value) {
  return BigInt(value.replace(".", "")) > 0n;
}
const digest = (value) => createHash("sha256").update(value).digest("hex");

// MySQL JSON can reorder keys. Use the same canonical hash as payment idempotency.
function orderProof(userId, requestId, gateway, calculation) {
  return fingerprintPayinRecovery(hashIdempotencyPayload([
    "order", userId, requestId, gateway, calculation,
  ]));
}

function releaseProof(row, evidence, credit, coins) {
  return fingerprintPayinRecovery(hashIdempotencyPayload([
    "release", storedHostedCalculation(row).productionProof, row.provider_order_id,
    evidence, credit, decimalCoins(coins),
  ]));
}

function reviewRequired() {
  return new ApiError(409, "Payment requires provenance review", [], "PG5_RECOVERY_REVIEW");
}

function createPayinRepository(
  db,
  {
    env = process.env,
    verifyPayoutClearingEvidence,
    gatewayCode = "SILVER_PG_5",
    overviewAcrossGateways = false,
  } = {},
) {
  const gateway = getPayinGateway(gatewayCode);
  if (!gateway) throw unavailable();
  const GATEWAY = gateway.code;
  function requireProductionOrder(row) {
    if (!isProductionPaymentRuntime(env)) return;
    const snapshot = storedHostedCalculation(row);
    if (!isProviderSettled(snapshot) || !snapshot.productionProof) throw reviewRequired();
    const { productionProof, ...calculation } = snapshot;
    if (
      row.gateway_code !== GATEWAY || calculation.selectedGateway?.code !== GATEWAY ||
      row.currency !== "INR" || calculation.totalCustomerPayable !== formatPaise(row.payable_amount_paise) ||
      calculation.requestedAmount !== formatPaise(row.requested_amount_paise) ||
      unsigned(row.cashback_paise) !== 0n || unsigned(row.reward_points) !== 0n ||
      productionProof !== orderProof(row.user_id, row.request_id, GATEWAY, calculation)
    ) throw reviewRequired();
  }
  const overviewCodes = overviewAcrossGateways ? gatewayCodes : [GATEWAY];
  const overviewPlaceholders = overviewCodes.map(() => "?").join(", ");
  async function transaction(work) {
    const connection = await db.getConnection();
    let reusable = true;
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      try {
        await connection.rollback();
      } catch {
        reusable = false;
        connection.destroy();
      }
      throw error;
    } finally {
      if (reusable) connection.release();
    }
  }

  async function customerFor(userId, connection = db, lock = false) {
    await requireFinancialKyc(connection, userId);
    return readCustomer(userId, connection, lock);
  }

  async function readCustomer(userId, connection = db, lock = false) {
    const [rows] = await connection.execute(
      `SELECT u.name, u.email, u.mobile, CAST(u.scheme_id AS CHAR) AS schemeId
      FROM users u JOIN roles r ON r.id = u.role_id AND r.slug = 'US'
      JOIN kyc_cases k ON k.user_id = u.id AND k.status = 'approved'
      JOIN user_wallets w ON w.user_id = u.id
      WHERE u.id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND u.status = 'active' AND u.scheme_id IS NOT NULL${lock ? " FOR SHARE" : ""}`,
      [userId],
    );
    if (rows.length !== 1) throw denied();
    return rows[0];
  }

  const {
    resolvePricing,
    resolveHostedPricing,
    calculate,
    listOffers,
    listPublishedStandardRates,
  } = createPayinPricing({ gateway, env, transaction, customerFor, readCustomer });

  async function overview(userId, { loadAdditional } = {}) {
    // Read access to an owner's wallet and recent PG5 orders does not initiate
    // payments. Active customer/role validation is independent of gateway readiness.
    // Pending T+1 is a read model of verified, unreleased payments. Read both
    // balances in one statement so an atomic release cannot be counted twice.
    // The existing settlementwallet column is not mutated or added to this PG5 view.
    const [[wallet]] = await db.execute(
      `SELECT CAST(w.mainbalance AS CHAR) AS balance,
      CAST(COALESCE((SELECT SUM(p.wallet_credit_paise) FROM payment_transactions p
        WHERE p.user_id=u.id AND p.gateway_code${overviewAcrossGateways ? ` IN (${overviewPlaceholders})` : "=?"} AND p.status='SUCCESS'
          AND p.reconciliation_required=0 AND p.wallet_credit_paise>0
          AND JSON_UNQUOTE(JSON_EXTRACT(p.calculation_snapshot, '$.policy'))=?
          AND JSON_UNQUOTE(JSON_EXTRACT(p.calculation_snapshot, '$.settlementType'))='T_PLUS_1'
          AND JSON_UNQUOTE(JSON_EXTRACT(p.provider_response, '$.source'))='check-status'
          AND JSON_UNQUOTE(JSON_EXTRACT(p.provider_response, '$.status'))='SUCCESS'
          AND JSON_UNQUOTE(JSON_EXTRACT(p.provider_response, '$.settlementStatus')) IN ('AWAITING_FUNDS','AWAITING_RELEASE')), 0) AS CHAR) AS settlementPaise
      FROM user_wallets w JOIN users u ON u.id=w.user_id JOIN roles r ON r.id=u.role_id
      WHERE u.id=CAST(CAST(? AS CHAR) AS UNSIGNED) AND u.status='active' AND r.slug='US'`,
      [...overviewCodes, HOSTED_POLICY, userId],
    );
    if (!wallet) throw denied();
    // Dashboard analytics and recent history can run together after owner validation.
    // The ordinary history API retains its original twenty-row contract.
    const dashboard = typeof loadAdditional === "function";
    const [[payments], additional] = await Promise.all([
      db.execute(
        `SELECT ${fields} FROM payment_transactions
        WHERE user_id=CAST(CAST(? AS CHAR) AS UNSIGNED) AND gateway_code${overviewAcrossGateways ? ` IN (${overviewPlaceholders})` : "=?"}
        ORDER BY ${dashboard ? "created_at DESC,id DESC LIMIT 3" : "id DESC LIMIT 20"}`,
        [userId, ...overviewCodes],
      ),
      dashboard ? Promise.resolve().then(loadAdditional) : undefined,
    ]);
    return {
      balance: wallet.balance,
      settlementBalance: formatPaise(wallet.settlementPaise),
      payments,
      ...(dashboard ? { additional } : {}),
    };
  }
  async function findByKey(userId, key) {
    // Do not filter gateway here: the DB's unique user/key constraint covers all gateways.
    const [[row]] = await db.execute(
      `SELECT ${fields} FROM payment_transactions WHERE user_id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND idempotency_key = ?`,
      [userId, key],
    );
    return row ?? null;
  }
  async function findOwned(userId, requestId, connection = db, lock = false) {
    const [[row]] = await connection.execute(
      `SELECT ${fields} FROM payment_transactions
      WHERE user_id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND request_id = ? AND gateway_code = ?${lock ? " FOR UPDATE" : ""}`,
      [userId, requestId, GATEWAY],
    );
    return row ?? null;
  }
  async function requireOwned(userId, requestId, connection, lock = false) {
    const row = await findOwned(userId, requestId, connection, lock);
    if (!row) throw new ApiError(404, "Payment not found", [], "PG5_NOT_FOUND");
    return row;
  }
  async function stateEvent(
    connection,
    id,
    previous,
    next,
    reason,
    metadata = null,
  ) {
    await connection.execute(
      `INSERT INTO payment_state_events (payment_id, previous_state, new_state, reason, metadata)
      VALUES (?, ?, ?, ?, ?)`,
      [
        id,
        previous,
        next,
        reason,
        metadata === null ? null : JSON.stringify(metadata),
      ],
    );
  }

  async function create({ userId, requestId, key, payloadHash, calculation }) {
    try {
      return await transaction(async (connection) => {
        const customer = await customerFor(userId, connection, true);
        if (customer.schemeId !== String(calculation.scheme.id))
          throw pricingChanged();
        // Re-read the full published shared pricing under locks before persisting.
        const hosted = calculation.policy === HOSTED_POLICY;
        if (!hosted && (GATEWAY !== "SILVER_PG_5" || isProductionPaymentRuntime(env)))
          throw pricingChanged();
        if (
          hosted &&
          (calculation.reservedPaise !== "0" || !isProviderSettled(calculation))
        )
          throw pricingChanged();
        const fresh = hosted
          ? await resolveHostedPricing(
              connection,
              customer.schemeId,
              calculation.requestedAmount,
              calculation.settlementType,
            )
          : await resolvePricing(
              connection,
              customer.schemeId,
              calculation.requestedAmount,
            );
        if (JSON.stringify(fresh) !== JSON.stringify(calculation))
          throw pricingChanged();
        const requested = decimalPaise(calculation.requestedAmount);
        const payable = decimalPaise(calculation.totalCustomerPayable);
        // The actual hosted payment method is not known at initiation. Persist the
        // entire immutable pricing matrix, with zero allocated wallet/coins until reconciliation.
        const credit = hosted
          ? 0n
          : decimalPaise(calculation.netMainWalletCredit);
        const cashback = hosted
          ? 0n
          : decimalPaise(calculation.cashback.amount);
        const points = hosted ? 0n : unsigned(calculation.rewardPoints);
        const coins = hosted
          ? "0.000000"
          : decimalCoins(calculation.coinsEarned ?? "0");
        const deductions = hosted
          ? 0n
          : decimalPaise(calculation.totalCharges) +
            decimalPaise(calculation.totalTaxes);
        if (
          requested <= 0n ||
          payable !== requested ||
          (!hosted && (credit <= 0n || credit + deductions !== requested)) ||
          credit + cashback > MAX_WALLET_PAISE ||
          points > 18446744073709551615n
        )
          throw pricingChanged();
        await connection.execute(
          `INSERT INTO payment_transactions
          (request_id, idempotency_key, idempotency_payload_hash, user_id, scheme_id, scheme_version_id,
           gateway_code, requested_amount_paise, payable_amount_paise, wallet_credit_paise, cashback_paise,
           reward_points, coins_earned, currency, status, charge_snapshot, calculation_snapshot, reconciliation_required)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', 'INITIATED', ?, ?, 1)`,
          [
            requestId,
            key,
            payloadHash,
            userId,
            customer.schemeId,
            calculation.schemeVersion.id,
            GATEWAY,
            requested.toString(),
            payable.toString(),
            credit.toString(),
            cashback.toString(),
            points.toString(),
            coins,
            JSON.stringify(
              hosted
                ? {
                    policy: HOSTED_POLICY,
                    settlementType: calculation.settlementType,
                    methods: calculation.methods,
                  }
                : {
                    charges: calculation.charges,
                    taxes: calculation.taxes,
                    totalCharges: calculation.totalCharges,
                    totalTaxes: calculation.totalTaxes,
                  },
            ),
            JSON.stringify(hosted && isProductionPaymentRuntime(env)
              ? { ...calculation, productionProof: orderProof(userId, requestId, GATEWAY, calculation) }
              : calculation),
          ],
        );
        const payment = await requireOwned(userId, requestId, connection);
        await stateEvent(
          connection,
          payment.id,
          null,
          "INITIATED",
          "PG5_ORDER_CREATED",
        );
        return {
          created: true,
          payment,
          customer: {
            name: customer.name,
            email: customer.email,
            mobile: customer.mobile,
          },
        };
      });
    } catch (error) {
      if (error.code !== "ER_DUP_ENTRY") throw error;
      // Only a matching persisted idempotency row may be replayed. A collision on
      // another unique constraint is not an authorization to send another order.
      const payment = await findByKey(userId, key);
      if (!payment) throw error;
      return { created: false, payment };
    }
  }

  async function saveInitiation(userId, requestId, evidence) {
    return transaction(async (connection) => {
      const row = await requireOwned(userId, requestId, connection, true);
      if (
        row.status !== "INITIATED" ||
        row.provider_order_id !== null ||
        evidence.requestId !== row.request_id ||
        evidence.amount !== formatPaise(row.payable_amount_paise) ||
        !["PENDING", "FAILED"].includes(evidence.status) ||
        typeof evidence.orderId !== "string" ||
        !evidence.orderId ||
        (evidence.status === "PENDING"
          ? !evidence.paymentUrl
          : evidence.paymentUrl !== null)
      )
        throw mismatch();
      const next = evidence.status;
      const hosted = storedHostedCalculation(row);
      if (
        next === "FAILED" &&
        hosted?.policy === HOSTED_POLICY &&
        BigInt(hosted.reservedPaise) > 0n
      ) {
        await finishInstant(
          connection,
          row.id,
          BigInt(hosted.reservedPaise),
          0n,
        );
      }
      await connection.execute(
        `UPDATE payment_transactions SET status = ?, provider_request_id = ?, provider_order_id = ?,
        payment_link = ?, provider_response = ?, reconciliation_required = 0,
        pending_at = CASE WHEN ? = 'PENDING' THEN UTC_TIMESTAMP(3) ELSE NULL END,
        completed_at = CASE WHEN ? = 'FAILED' THEN UTC_TIMESTAMP(3) ELSE NULL END,
        failure_reason = CASE WHEN ? = 'FAILED' THEN 'PG5_INITIATION_REJECTED' ELSE NULL END,
        gateway_order_id = ?
        WHERE id = CAST(CAST(? AS CHAR) AS UNSIGNED)`,
        [
          next,
          requestId,
          evidence.orderId,
          evidence.paymentUrl,
          JSON.stringify({
            source: "initiation",
            statuscode: next === "PENDING" ? "TXN" : "TXF",
          }),
          next,
          next,
          next,
          evidence.gatewayOrderId ?? null,
          row.id,
        ],
      );
      await stateEvent(
        connection,
        row.id,
        row.status,
        next,
        "PG5_INITIATION_RESPONSE",
      );
      return requireOwned(userId, requestId, connection);
    });
  }

  async function markUncertain(userId, requestId) {
    await db.execute(
      `UPDATE payment_transactions SET reconciliation_required = 1
      WHERE user_id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND request_id = ? AND gateway_code = ? AND status IN ('INITIATED', 'PENDING') AND reconciliation_required=0`,
      [userId, requestId, GATEWAY],
    );
  }

  async function applyVerifiedStatus(userId, requestId, evidence) {
    let stage = "verify_transaction";
    return transaction(async (connection) => {
      stage = "verify_payment_lock";
      let row = await requireOwned(userId, requestId, connection, true);
      requireProductionOrder(row);
      stage = "verify_evidence";
      if (
        evidence.requestId !== row.request_id ||
        typeof evidence.orderId !== "string" ||
        !evidence.orderId ||
        evidence.orderId.length > 255 ||
        evidence.amount !== formatPaise(row.payable_amount_paise) ||
        !["SUCCESS", "PENDING", "FAILED"].includes(evidence.status)
      )
        throw mismatch();
      if (row.status === "INITIATED" && !row.provider_order_id) {
        // Only the authenticated, reference/amount/service-checked status response
        // can attach a missing provider order. Keep the original payment ID and ledger.
        await connection.execute(
          `UPDATE payment_transactions SET status='PENDING', provider_request_id=?, provider_order_id=?,
          pending_at=UTC_TIMESTAMP(3) WHERE id=CAST(CAST(? AS CHAR) AS UNSIGNED)`,
          [row.request_id, evidence.orderId, row.id],
        );
        await stateEvent(
          connection,
          row.id,
          "INITIATED",
          "PENDING",
          "PG5_ORDER_RECOVERED",
        );
        row = await requireOwned(userId, requestId, connection);
      }
      if (!row.provider_order_id || evidence.orderId !== row.provider_order_id)
        throw mismatch();
      if (TERMINAL.has(row.status)) {
        if (row.status !== evidence.status && evidence.status !== "PENDING") {
          // Conflicting final outcomes need reconciliation, never a second posting.
          await connection.execute(
            "UPDATE payment_transactions SET reconciliation_required = 1 WHERE id = CAST(CAST(? AS CHAR) AS UNSIGNED)",
            [row.id],
          );
          return requireOwned(userId, requestId, connection);
        }
        return row;
      }
      if (row.status !== "PENDING") throw unavailable();
      const next = evidence.status;
      if (next === "SUCCESS") assertSilverSettlementContract(GATEWAY, env);
      const safeEvidence = {
        source: "check-status",
        status: next,
        amount: evidence.amount,
        charges: evidence.charges ?? null,
        settlementAmount: evidence.settlementAmount ?? null,
      };
      const hosted = storedHostedCalculation(row);
      if (
        GATEWAY !== "SILVER_PG_5" &&
        (!isProviderSettled(hosted) ||
          hosted.selectedGateway?.code !== GATEWAY ||
          hosted.reservedPaise !== "0")
      )
        throw mismatch();
      if (hosted) {
        const previous =
          typeof row.provider_response === "string"
            ? JSON.parse(row.provider_response)
            : row.provider_response;
        if (previous?.status === "SUCCESS") return row;
        if (next === "SUCCESS") {
          let confirmedPolicy = null;
          if (hosted.deferredMethodVerification === true) {
            try {
              confirmedPolicy = readCheckoutPolicy(
                payinPolicyEnv(GATEWAY, env),
              );
            } catch {
              /* Unconfirmed mode policy: retain pending order. */
            }
          }
          const operator =
            hosted.callbackOperatorPricing === true
              ? GATEWAY === "SILVER_PG_1"
                ? verifiedPg1StatusOperator(evidence, hosted)
                : null
              : evidence.paymentMode;
          const method = resolveVerifiedMethod(
            hosted,
            operator,
            confirmedPolicy,
          );
          const providerSettled = isProviderSettled(hosted);
          // A SUCCESS response alone must still match the immutable pricing and cover the net credit.
          // Invalid or incomplete evidence leaves a new order pending for reconciliation/retry.
          if (
            providerSettled &&
            (!method ||
              hosted.reservedPaise !== "0" ||
              !["INSTANT", "T_PLUS_1"].includes(hosted.settlementType))
          )
            throw mismatch();
          let settlementStatus = "HELD",
            reason = "UNMAPPED_PROVIDER_METHOD";
          let credit = 0n,
            coins = "0.000000",
            appliedPricing = null;
          if (method) {
            credit = decimalPaise(method.walletCredit);
            coins = decimalCoins(method.coinsEarned);
            if (
              credit <= 0n ||
              credit + decimalPaise(method.totalCharges) !==
                unsigned(row.payable_amount_paise)
            )
              throw mismatch();
            if (providerSettled)
              assertProviderSettlement(row, evidence, credit);
            appliedPricing = {
              operator: method.operator,
              serviceCharge: method.serviceCharge,
              instantCharge: method.instantCharge,
              totalCharges: method.totalCharges,
              walletCredit: method.walletCredit,
              coinsEarned: coins,
            };
            if (hosted.settlementType === "INSTANT") {
              await requireFinancialKyc(connection, row.user_id);
              if (!providerSettled)
                await finishInstant(
                  connection,
                  row.id,
                  BigInt(hosted.reservedPaise),
                  credit,
                );
              stage = "wallet_posting";
              await creditWallet(
                connection,
                {
                  ...row,
                  wallet_credit_paise: credit.toString(),
                  coins_earned: coins,
                },
                evidence,
                providerSettled ? hosted.settlementType : null,
              );
              settlementStatus = "SETTLED";
              reason = "INSTANT_WALLET_CREDITED";
            } else if (providerSettled) {
              settlementStatus = "AWAITING_RELEASE";
              reason = "T1_PROVIDER_SETTLED";
            } else {
              settlementStatus = "AWAITING_FUNDS";
              reason = "T1_AWAITING_CONFIRMED_FUNDS";
            }
          } else if (hosted.policy === LEGACY_HOSTED_POLICY) {
            reason = "LEGACY_SETTLEMENT_REVIEW";
          }
          const storedEvidence = {
            ...safeEvidence,
            settlementStatus,
            reason,
            appliedPricing,
            providerMode: evidence.paymentMode ?? null,
            verifiedAt: new Date().toISOString(),
          };
          if (settlementStatus === "AWAITING_RELEASE" && isProductionPaymentRuntime(env))
            storedEvidence.releaseProof = releaseProof(row, storedEvidence, credit.toString(), coins);
          stage = "verify_status_update";
          await connection.execute(
            `UPDATE payment_transactions SET status='SUCCESS', provider_response=?, reconciliation_required=?,
            wallet_credit_paise=?, coins_earned=?, utr=?, payment_method=?, completed_at=UTC_TIMESTAMP(3),
            payment_link=NULL WHERE id=CAST(CAST(? AS CHAR) AS UNSIGNED)`,
            [
              JSON.stringify(storedEvidence),
              settlementStatus === "HELD" ? 1 : 0,
              credit.toString(),
              coins,
              evidence.utr ?? null,
              evidence.paymentMode ?? null,
              row.id,
            ],
          );
          stage = "verify_state_event";
          await stateEvent(
            connection,
            row.id,
            row.status,
            "SUCCESS",
            reason,
            storedEvidence,
          );
          return requireOwned(userId, requestId, connection);
        }
        if (
          next === "FAILED" &&
          hosted.policy === HOSTED_POLICY &&
          BigInt(hosted.reservedPaise) > 0n
        ) {
          await finishInstant(
            connection,
            row.id,
            BigInt(hosted.reservedPaise),
            0n,
          );
        }
      }
      if (next === "SUCCESS") {
        await requireFinancialKyc(connection, row.user_id);
        stage = "wallet_posting";
        await creditWallet(connection, row, evidence);
      }
      stage = "verify_status_update";
      await connection.execute(
        `UPDATE payment_transactions SET status = ?, provider_response = ?, reconciliation_required = 0,
        utr = ?, payment_method = ?, completed_at = CASE WHEN ? IN ('SUCCESS', 'FAILED') THEN UTC_TIMESTAMP(3) ELSE NULL END,
        failure_reason = CASE WHEN ? = 'FAILED' THEN 'PG5_PAYMENT_FAILED' ELSE NULL END WHERE id = CAST(CAST(? AS CHAR) AS UNSIGNED)`,
        [
          next,
          JSON.stringify(safeEvidence),
          evidence.utr ?? null,
          evidence.paymentMode ?? null,
          next,
          next,
          row.id,
        ],
      );
      stage = "verify_state_event";
      if (row.status !== next)
        await stateEvent(
          connection,
          row.id,
          row.status,
          next,
          "PG5_VERIFIED_STATUS",
          safeEvidence,
        );
      return requireOwned(userId, requestId, connection);
    }).catch((error) => {
      throw pg5Failure(error, stage);
    });
  }

  async function creditWallet(connection, row, evidence, settlementType = null) {
    // Payment lock (already held) + wallet lock + immutable ledger keys + single
    // DB transaction prevent concurrent or repeated verification from double crediting.
    const [[wallet]] = await connection.execute(
      "SELECT CAST(mainbalance AS CHAR) AS mainbalance FROM user_wallets WHERE user_id = CAST(CAST(? AS CHAR) AS UNSIGNED) FOR UPDATE",
      [row.user_id],
    );
    if (!wallet) throw unavailable();
    let balance = decimalPaise(wallet.mainbalance);
    const credit = unsigned(row.wallet_credit_paise);
    const cashback = unsigned(row.cashback_paise);
    const points = unsigned(row.reward_points);
    const coins = decimalCoins(row.coins_earned ?? "0");
    const reserved = await activePayoutReservationPaise(
      connection,
      row.user_id,
    );
    if (
      credit + cashback <= 0n ||
      balance + credit + cashback + reserved > MAX_WALLET_PAISE
    )
      throw unavailable();
    for (const [type, amount, suffix] of [
      ["CREDIT", credit, "add-money"],
      ["CASHBACK", cashback, "cashback"],
    ]) {
      if (amount === 0n) continue;
      const next = balance + amount;
      await connection.execute(
        `INSERT INTO wallet_ledger_entries
        (user_id, wallet_balance_type, entry_type, amount, balance_before, balance_after, payment_id, idempotency_key, reason, provider_reference)
        VALUES (?, 'MAIN', ?, ?, ?, ?, ?, ?, 'ADD_MONEY_SETTLEMENT', ?)`,
        [
          row.user_id,
          type,
          formatPaise(amount),
          formatPaise(balance),
          formatPaise(next),
          row.id,
          digest(`${row.request_id}:${suffix}`),
          evidence.utr ?? null,
        ],
      );
      balance = next;
    }
    if (points > 0n)
      await connection.execute(
        `INSERT INTO reward_ledger_entries
      (user_id, payment_id, entry_type, points, idempotency_key, reason) VALUES (?, ?, 'CREDIT', ?, ?, 'ADD_MONEY_SETTLEMENT')`,
        [
          row.user_id,
          row.id,
          points.toString(),
          digest(`${row.request_id}:reward-points`),
        ],
      );
    if (coinsArePositive(coins))
      await connection.execute(
        `INSERT INTO coin_ledger_entries
      (user_id, payment_id, entry_type, coins, idempotency_key, reason)
      VALUES (?, ?, 'CREDIT', ?, ?, 'ADD_MONEY_SETTLEMENT')`,
        [row.user_id, row.id, coins, digest(`${row.request_id}:coins`)],
      );
    const [updated] = await connection.execute(
      "UPDATE user_wallets SET mainbalance = ? WHERE user_id = CAST(CAST(? AS CHAR) AS UNSIGNED)",
      [formatPaise(balance), row.user_id],
    );
    if (updated.affectedRows !== 1) throw unavailable();

    // Only newly posted, settlement-checked principal can qualify. The trusted
    // verifier must independently establish clearing and source permission
    // from local evidence. Never perform provider I/O under the wallet lock.
    if (!settlementType || !verifyPayoutClearingEvidence || credit === 0n) return;
    const userId = row.user_id;
    const state = await readPayoutEligibility(connection, userId, balance);
    const entry = state.ledger.findLast(item => item.entry_type === "CREDIT" && item.payment_id === row.id);
    if (!entry ||
        BigInt(entry.after_paise) - BigInt(entry.before_paise) !== credit)
      throw mismatch();
    const input = {
      userId, ledgerEntryId: entry.id, proofReference: row.request_id,
      paymentId: row.id, gatewayCode: GATEWAY, providerOrderId: row.provider_order_id,
      settlementType, walletCreditPaise: credit.toString(),
      paymentMethod: evidence.paymentMode ?? evidence.providerMode,
      settlementAmount: evidence.settlementAmount,
      fundingReference: evidence.fundingReference,
    };
    const proof = await verifyEligibilityProof(verifyPayoutClearingEvidence, input, { allowPending: true });
    if (proof) await grantPayoutEligibility(connection, state, input, proof);
  }

  // Historical balance only. New orders never reserve or deposit merchant funds.
  async function getInstantFunding() {
    if (GATEWAY !== "SILVER_PG_5") throw unavailable();
    return { available: formatPaise(await availableFunding(db)) };
  }
  function assertProviderSettlement(row, evidence, credit) {
    assertSilverSettlementContract(GATEWAY, env);
    if (
      evidence.status !== "SUCCESS" ||
      typeof evidence.settlementAmount !== "string"
    )
      throw mismatch();
    const received = decimalPaise(evidence.settlementAmount);
    if (
      credit <= 0n ||
      received < credit ||
      received > unsigned(row.payable_amount_paise)
    )
      throw mismatch();
  }

  // Cursor-based, bounded scans. Persisted rows survive browser closure and backend restart.
  // No network I/O while a database transaction or payment lock is held.
  async function listProviderSettlementJobs(kind, afterId = "0") {
    if (
      !["verify", "release"].includes(kind) ||
      typeof afterId !== "string" ||
      !/^\d{1,20}$/.test(afterId) ||
      BigInt(afterId) > 18446744073709551615n
    )
      throw unavailable();
    const filter =
      kind === "verify"
        ? `(p.status='PENDING' OR (p.status='INITIATED' AND p.provider_order_id IS NULL
        AND p.created_at <= UTC_TIMESTAMP(3) - INTERVAL 2 MINUTE))`
        : `p.status='SUCCESS' AND p.reconciliation_required=0
        AND p.wallet_credit_paise>0 AND p.completed_at <= UTC_TIMESTAMP(3) - INTERVAL 24 HOUR
        AND JSON_UNQUOTE(JSON_EXTRACT(p.calculation_snapshot, '$.settlementType'))='T_PLUS_1'
        AND JSON_UNQUOTE(JSON_EXTRACT(p.provider_response, '$.source'))='check-status'
        AND JSON_UNQUOTE(JSON_EXTRACT(p.provider_response, '$.status'))='SUCCESS'
        AND JSON_UNQUOTE(JSON_EXTRACT(p.provider_response, '$.settlementStatus'))='AWAITING_RELEASE'`;
    const [rows] = await db.execute(
      `SELECT CAST(p.id AS CHAR) AS id, CAST(p.user_id AS CHAR) AS userId, p.request_id AS requestId
      FROM payment_transactions p WHERE p.gateway_code=? AND p.id>CAST(? AS UNSIGNED)
      AND JSON_UNQUOTE(JSON_EXTRACT(p.calculation_snapshot, '$.policy'))=?
      AND JSON_UNQUOTE(JSON_EXTRACT(p.calculation_snapshot, '$.fundingPolicy'))=? AND ${filter}
      ORDER BY p.id LIMIT 10`,
      [GATEWAY, afterId, HOSTED_POLICY, PROVIDER_SETTLEMENT_POLICY],
    );
    return rows;
  }

  async function releaseProviderT1({ requestId }) {
    let stage = "release_transaction";
    return transaction(async (connection) => {
      stage = "release_payment_lookup";
      const [[row]] = await connection.execute(
        `SELECT ${fields}, TIMESTAMPDIFF(SECOND, completed_at, UTC_TIMESTAMP(3)) AS elapsedSeconds
        FROM payment_transactions WHERE request_id=? AND gateway_code=? FOR UPDATE`,
        [requestId, GATEWAY],
      );
      if (!row) return false;
      stage = "release_evidence";
      await requireFinancialKyc(connection, row.user_id);
      requireProductionOrder(row);
      const snapshot = storedHostedCalculation(row);
      const evidence =
        typeof row.provider_response === "string"
          ? JSON.parse(row.provider_response)
          : row.provider_response;
      // Re-check every condition under the payment lock. Repeated workers are harmless.
      if (
        !isProviderSettled(snapshot) ||
        (GATEWAY !== "SILVER_PG_5" &&
          snapshot.selectedGateway?.code !== GATEWAY) ||
        snapshot.settlementType !== "T_PLUS_1" ||
        snapshot.reservedPaise !== "0" ||
        snapshot.t1MinimumDelayHours !== T1_DELAY_HOURS ||
        row.status !== "SUCCESS" ||
        Number(row.reconciliation_required) !== 0 ||
        evidence?.source !== "check-status" ||
        evidence?.status !== "SUCCESS" ||
        evidence.settlementStatus !== "AWAITING_RELEASE" ||
        !Number.isFinite(Number(row.elapsedSeconds)) ||
        Number(row.elapsedSeconds) < T1_DELAY_HOURS * 3600
      )
        return false;
      if (isProductionPaymentRuntime(env)) {
        const { releaseProof: proof, ...verified } = evidence;
        if (!proof || proof !== releaseProof(row, verified, row.wallet_credit_paise, row.coins_earned))
          throw reviewRequired();
      }
      assertProviderSettlement(
        row,
        evidence,
        unsigned(row.wallet_credit_paise),
      );
      stage = "wallet_posting";
      await creditWallet(connection, row, { ...evidence, utr: row.utr }, snapshot.settlementType);
      const settled = {
        ...evidence,
        settlementStatus: "SETTLED",
        reason: "T1_WALLET_CREDITED",
        settledAt: new Date().toISOString(),
      };
      stage = "release_status_update";
      await connection.execute(
        `UPDATE payment_transactions SET provider_response=? WHERE id=CAST(CAST(? AS CHAR) AS UNSIGNED)`,
        [JSON.stringify(settled), row.id],
      );
      stage = "release_state_event";
      await stateEvent(
        connection,
        row.id,
        "SUCCESS",
        "SUCCESS",
        "T1_WALLET_CREDITED",
        { fundingPolicy: PROVIDER_SETTLEMENT_POLICY },
      );
      stage = "release_commit";
      return true;
    }).catch((error) => {
      throw pg5Failure(error, stage);
    });
  }

  async function releaseT1({ actorId, requestId, amount, reference }) {
    if (GATEWAY !== "SILVER_PG_5") throw unavailable();
    if (
      typeof requestId !== "string" ||
      !/^[A-Za-z0-9._:-]{8,64}$/.test(requestId)
    )
      throw new ApiError(400, "Invalid payment reference");
    const received = parsePaise(amount);
    validateFundingReference(reference);
    return transaction(async (connection) => {
      const [[row]] = await connection.execute(
        `SELECT ${fields}, TIMESTAMPDIFF(SECOND, completed_at, UTC_TIMESTAMP(3)) AS elapsedSeconds
        FROM payment_transactions WHERE request_id=? AND gateway_code=? FOR UPDATE`,
        [requestId, GATEWAY],
      );
      if (!row) throw new ApiError(404, "Payment not found");
      await requireFinancialKyc(connection, row.user_id);
      const snapshot = storedHostedCalculation(row);
      const evidence =
        typeof row.provider_response === "string"
          ? JSON.parse(row.provider_response)
          : row.provider_response;
      if (
        isProviderSettled(snapshot) ||
        snapshot?.policy !== HOSTED_POLICY ||
        snapshot.settlementType !== "T_PLUS_1" ||
        row.status !== "SUCCESS" ||
        evidence?.source !== "check-status" ||
        evidence?.status !== "SUCCESS"
      )
        throw mismatch();
      if (evidence.settlementStatus === "SETTLED") {
        if (
          evidence.fundingReference !== reference ||
          evidence.fundingAmount !== formatPaise(received)
        )
          throw mismatch();
        return { requestId, settlementStatus: "SETTLED", replayed: true };
      }
      if (
        evidence.settlementStatus !== "AWAITING_FUNDS" ||
        Number(row.reconciliation_required) !== 0 ||
        !Number.isInteger(snapshot.t1MinimumDelayHours) ||
        snapshot.t1MinimumDelayHours < T1_DELAY_HOURS ||
        !Number.isFinite(Number(row.elapsedSeconds)) ||
        Number(row.elapsedSeconds) < snapshot.t1MinimumDelayHours * 3600
      ) {
        throw new ApiError(
          409,
          "T+1 release is not eligible yet",
          [],
          "PG5_SETTLEMENT_NOT_ELIGIBLE",
        );
      }
      if (
        received < unsigned(row.wallet_credit_paise) ||
        received > unsigned(row.payable_amount_paise)
      )
        throw mismatch();
      // Admin must independently confirm actual cleared funds and next applicable settlement day.
      // An estimated settlement_amount from check-status is not proof of received money.
      await recordT1Funding(connection, row.id, actorId, received, reference);
      await creditWallet(connection, row, { ...evidence, utr: row.utr, fundingReference: reference }, snapshot.settlementType);
      const settled = {
        ...evidence,
        settlementStatus: "SETTLED",
        reason: "T1_WALLET_CREDITED",
        fundingReference: reference,
        fundingAmount: formatPaise(received),
        settledAt: new Date().toISOString(),
      };
      await connection.execute(
        `UPDATE payment_transactions SET provider_response=? WHERE id=CAST(CAST(? AS CHAR) AS UNSIGNED)`,
        [JSON.stringify(settled), row.id],
      );
      await stateEvent(
        connection,
        row.id,
        "SUCCESS",
        "SUCCESS",
        "T1_WALLET_CREDITED",
        { actorId, fundingReference: reference, amount: formatPaise(received) },
      );
      return { requestId, settlementStatus: "SETTLED", replayed: false };
    });
  }
  return Object.freeze({
    requireProductionOrder,
    customerFor,
    readCustomer,
    calculate,
    listOffers,
    listPublishedStandardRates,
    overview,
    findByKey,
    findOwned,
    create,
    saveInitiation,
    markUncertain,
    applyVerifiedStatus,
    getInstantFunding,
    releaseT1,
    listProviderSettlementJobs,
    releaseProviderT1,
  });
}
export {
  createPayinRepository,
  fields as paymentProjectionFields,
};
