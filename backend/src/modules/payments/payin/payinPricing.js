import ApiError from "../../../utils/ApiError.js";
import { parsePaise, formatPaise } from "../money.js";
import { effectiveServiceStatusSql } from "../../scheme-management/serviceAvailability.js";
import { parsePricing } from "../../scheme-management/schemePricing.validator.js";
import { calculatePricing, calculateWalletLoadPricing } from "../../scheme-management/pricingEngine.js";
import {
  HOSTED_POLICY,
  T1_DELAY_HOURS,
  readT1DelayHours,
  isProductionPaymentRuntime,
  validateHostedSelection,
  enforceAmountLimits,
  assertMappedMethods,
  assertUniformPricing,
  useDeferredStandardPricing,
  assertStandardMethods,
  readGatewayCheckoutPolicy,
} from "./checkoutPolicy.js";
import { findPublishedPricing, findPublishedPricingBatch } from "../../scheme-management/pricingQuote.model.js";
import { payinPolicyEnv } from "./payinGateways.js";
import { PAYIN_OPERATOR_CODES } from "../../schemes/serviceCatalogue.js";

const GATEWAY = "SILVER_PG_5";
const SERVICE = "Silver 5";
const OPERATOR = "PG5_CHECKOUT";
const PROVIDER_SETTLEMENT_POLICY = "PG5_PROVIDER_SETTLED_V1";

const pricingChanged = () =>
  new ApiError(
    409,
    "Payment eligibility or pricing changed; request a new quote",
    [],
    "PG5_PRICING_CHANGED",
  );

// Translate principal-plus-charge pricing to PG5's gross-inclusive contract.
// There is no second fee calculator here: parsePricing and calculatePricing are shared.
function buildPg5Calculation(
  schemeId,
  serviceId,
  operatorId,
  row,
  requestedAmount,
) {
  if (
    !row ||
    Number(row.approved) !== 1 ||
    Number(row.configured) !== 1 ||
    row.serviceCode !== SERVICE ||
    row.operatorCode !== OPERATOR
  )
    throw pricingChanged();
  let configuration;
  try {
    configuration = parsePricing({
      charge: row.charge,
      cashback: row.cashback,
      instantCharge: row.instantCharge,
      coinsMultiplier: row.coinsMultiplier,
    });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    throw pricingChanged();
  }
  const amount = parsePaise(requestedAmount);
  const shared = calculatePricing(amount, configuration);
  const charge = BigInt(shared.chargePaise);
  // PG5 does not have a confirmed instant-settlement selection or cashback policy.
  // Never silently waive or deduct an unapproved nonzero fee/benefit.
  if (
    BigInt(shared.instantChargePaise) !== 0n ||
    BigInt(shared.cashbackPaise) !== 0n
  ) {
    throw new ApiError(
      409,
      "PG5 instant charge or cashback requires an approved settlement policy",
      [],
      "PG5_PRICING_POLICY_UNCONFIRMED",
    );
  }
  if (charge >= amount) throw pricingChanged();
  return {
    scheme: { id: String(schemeId) },
    schemeVersion: { id: String(row.versionId), number: row.versionNumber },
    service: { id: String(serviceId), code: SERVICE },
    operator: { id: String(operatorId), code: OPERATOR },
    selectedGateway: { code: GATEWAY, operationallyAvailable: true },
    currency: "INR",
    rounding: shared.rounding,
    requestedAmount: formatPaise(amount),
    totalCustomerPayable: formatPaise(amount),
    netMainWalletCredit: formatPaise(amount - charge),
    charges: [{ code: "SERVICE_CHARGE", amount: formatPaise(charge) }],
    taxes: [],
    totalCharges: formatPaise(charge),
    totalTaxes: "0.00",
    cashback: { amount: "0.00" },
    rewardPoints: "0",
    coinsEarned: shared.coinsEarned,
    coinsMultiplier: shared.coinsMultiplier,
    // Commission is a persisted audit value only, not a deduction or payout.
    commission: {
      amount: formatPaise(shared.commissionPaise),
      treatment: "NOT_SETTLED",
    },
    instantCharge: formatPaise(shared.instantChargePaise),
    pricingRules: configuration,
  };
}

// Pricing reads share the repository's transaction and customer eligibility checks.
function createPayinPricing({ gateway, env, transaction, customerFor, readCustomer }) {
  const { code: GATEWAY, service: SERVICE, endpoint } = gateway;
  const policyEnv = payinPolicyEnv(GATEWAY, env);
  async function resolvePricing(connection, schemeId, requestedAmount) {
    if (GATEWAY !== "SILVER_PG_5" || isProductionPaymentRuntime(env))
      throw pricingChanged();
    // The assigned, active scheme is mandatory; never fall back to another scheme.
    // This gateway-wide operator does not guess the eventual card/UPI method.
    const [rows] = await connection.execute(
      `SELECT CAST(service.id AS CHAR) AS serviceId,
        CAST(op.id AS CHAR) AS operatorId
      FROM schemes s
      JOIN services service ON service.code = ? AND service.status = 1
      JOIN service_operators mapping ON mapping.service_id = service.id AND mapping.status = 1
      JOIN operators op ON op.id = mapping.operator_id AND op.code = ? AND op.status = 1
      JOIN payment_gateway_configs g ON g.gateway_code = ? AND g.enabled = 1
        AND g.endpoint_suffix = 'nixa-silver-5' AND g.callback_auth_confirmed = 1
      WHERE s.id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND s.status = 1 FOR SHARE`,
      [SERVICE, OPERATOR, GATEWAY, schemeId],
    );
    if (rows.length !== 1) throw pricingChanged();
    const { serviceId, operatorId } = rows[0];
    const row = await findPublishedPricing(
      connection,
      schemeId,
      serviceId,
      operatorId,
      { lock: true },
    );
    return buildPg5Calculation(
      schemeId,
      serviceId,
      operatorId,
      row,
      requestedAmount,
    );
  }

  async function resolveHostedPricing(
    connection,
    schemeId,
    requestedAmount,
    settlementType,
    { ratesOnly = false, preparationOnly = false } = {},
  ) {
    if (
      preparationOnly &&
      (!ratesOnly ||
        GATEWAY !== "PREMIUM_PG_3" ||
        env.NIXASOFT_PREMIUM_PG3_ENABLED !== "false")
    )
      throw pricingChanged();
    const amountPaise = ratesOnly
      ? null
      : validateHostedSelection(requestedAmount, settlementType);
    let checkoutPolicy;
    if (preparationOnly) {
      // Indicative published rates only; never create a payable calculation from
      // unverified provider mode mappings.
      try {
        const minimumPaise = parsePaise(policyEnv.PAYTEAM_PG5_MIN_AMOUNT);
        const maximumPaise = parsePaise(policyEnv.PAYTEAM_PG5_MAX_AMOUNT);
        if (minimumPaise > maximumPaise) throw pricingChanged();
        checkoutPolicy = {
          minimumPaise,
          maximumPaise,
          t1MinimumDelayHours: readT1DelayHours(policyEnv),
        };
      } catch {
        throw pricingChanged();
      }
    } else checkoutPolicy = readGatewayCheckoutPolicy(GATEWAY, env, policyEnv);
    const deferred =
      !preparationOnly &&
      useDeferredStandardPricing(GATEWAY, env, checkoutPolicy);
    const includeStaged = deferred && GATEWAY === "SILVER_PG_5";
    if (deferred)
      checkoutPolicy = {
        minimumPaise: checkoutPolicy.minimumPaise,
        maximumPaise: checkoutPolicy.maximumPaise,
        t1MinimumDelayHours: checkoutPolicy.t1MinimumDelayHours,
        modeMappings: [],
      };
    if (checkoutPolicy.t1MinimumDelayHours !== T1_DELAY_HOURS)
      throw pricingChanged();
    if (!ratesOnly) enforceAmountLimits(amountPaise, checkoutPolicy);
    // Only real, approved catalogue methods; never the retired gateway-wide placeholder.
    const [rows] = await connection.execute(
      `SELECT CAST(service.id AS CHAR) AS serviceId,
        CAST(op.id AS CHAR) AS operatorId, op.code AS operatorCode, op.name AS operatorName
      FROM schemes s
      JOIN services service ON service.code = ? AND service.status = 1
      JOIN service_operators mapping ON mapping.service_id = service.id${includeStaged ? "" : " AND mapping.status = 1"}
      JOIN operators op ON op.id = mapping.operator_id AND op.status = 1 AND op.operator_type IN ('PAYMENT_METHOD','CARD_NETWORK','TRANSFER_CHANNEL')
      JOIN payment_gateway_configs g ON g.gateway_code = ? AND g.enabled = ${preparationOnly ? 0 : 1} AND g.endpoint_suffix = ?
      WHERE s.id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND s.status = 1 AND op.code <> 'PG5_CHECKOUT'
      ${deferred ? "AND op.code IN (?, ?, ?, ?, ?)" : ""}
      ORDER BY op.id LIMIT 101 FOR SHARE`,
      [
        SERVICE,
        GATEWAY,
        endpoint,
        schemeId,
        ...(deferred ? PAYIN_OPERATOR_CODES : []),
      ],
    );
    if (!rows.length || rows.length > 100) throw pricingChanged();
    const serviceId = rows[0].serviceId;
    if (rows.some((row) => row.serviceId !== serviceId)) throw pricingChanged();
    const prices = await findPublishedPricingBatch(
      connection,
      schemeId,
      serviceId,
      rows.map((row) => row.operatorId),
      { lock: true },
    );
    if (!prices) throw pricingChanged();
    let version = null;
    const methods = [];
    for (const entry of rows) {
      const row = prices.get(entry.operatorId);
      if (
        !row ||
        (!includeStaged && Number(row.approved) !== 1) ||
        Number(row.configured) !== 1 ||
        row.serviceCode !== SERVICE ||
        row.operatorCode !== entry.operatorCode
      )
        throw pricingChanged();
      const identity = { id: String(row.versionId), number: row.versionNumber };
      if (version && version.id !== identity.id) throw pricingChanged();
      version = identity;
      let configuration;
      try {
        configuration = parsePricing({
          charge: row.charge,
          cashback: row.cashback,
          instantCharge: row.instantCharge,
          coinsMultiplier: row.coinsMultiplier,
        });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        throw pricingChanged();
      }
      if (configuration.cashback?.type !== "disabled")
        throw pricingChanged();
      if (ratesOnly) {
        methods.push({
          operator: {
            id: entry.operatorId,
            code: entry.operatorCode,
            name: entry.operatorName,
          },
          charge: configuration.charge,
          instantCharge:
            settlementType === "INSTANT" ? configuration.instantCharge : null,
          coinsMultiplier: configuration.coinsMultiplier,
        });
        continue;
      }
      const pricing = calculateWalletLoadPricing(
        amountPaise,
        configuration,
        settlementType,
      );
      methods.push({
        operator: {
          id: entry.operatorId,
          code: entry.operatorCode,
          name: entry.operatorName,
        },
        serviceCharge: formatPaise(pricing.serviceChargePaise),
        instantCharge: formatPaise(pricing.instantChargePaise),
        totalCharges: formatPaise(pricing.totalChargePaise),
        walletCredit: formatPaise(pricing.walletCreditPaise),
        coinsEarned: pricing.coinsEarned,
        pricingRules: {
          charge: configuration.charge,
          instantCharge: configuration.instantCharge,
          coinsMultiplier: configuration.coinsMultiplier,
        },
      });
    }
    if (deferred) assertStandardMethods(methods);
    else if (!preparationOnly) assertMappedMethods(methods, checkoutPolicy);
    if (ratesOnly) {
      // The gateway list is indicative published pricing, not a payable quote.
      // Conservative uniform-mode check: identical rule definitions across methods.
      if (checkoutPolicy.uniformOperatorCodes) {
        const signature = ({ operator, ...rules }) => JSON.stringify(rules);
        if (
          !methods.every(
            (method) => signature(method) === signature(methods[0]),
          )
        )
          throw pricingChanged();
      }
      return {
        settlementType,
        methods,
        uniformPricing: Boolean(checkoutPolicy.uniformOperatorCodes),
        ...(deferred || checkoutPolicy.verificationPending
          ? { verificationPending: true }
          : {}),
        minimum: formatPaise(checkoutPolicy.minimumPaise),
        maximum: formatPaise(checkoutPolicy.maximumPaise),
      };
    }
    assertUniformPricing(methods, checkoutPolicy);
    // New orders use the provider-confirmed settlement contract, not merchant prefunding.
    // Persist the policy in the immutable snapshot; legacy orders retain their original rules.
    return {
      policy: HOSTED_POLICY,
      fundingPolicy: PROVIDER_SETTLEMENT_POLICY,
      settlementType,
      scheme: { id: String(schemeId) },
      schemeVersion: version,
      service: { id: rows[0].serviceId, code: SERVICE },
      selectedGateway: { code: GATEWAY, operationallyAvailable: true },
      currency: "INR",
      requestedAmount: formatPaise(amountPaise),
      totalCustomerPayable: formatPaise(amountPaise),
      methods,
      modeMappings: checkoutPolicy.modeMappings,
      t1MinimumDelayHours: T1_DELAY_HOURS,
      ...(deferred ? { deferredMethodVerification: true } : {}),
      ...(checkoutPolicy.callbackOperatorPricing
        ? {
            callbackOperatorPricing: true,
            corporateSubtypes: checkoutPolicy.corporateSubtypes,
            verificationPending: checkoutPolicy.verificationPending,
          }
        : {}),
      ...(checkoutPolicy.uniformOperatorCodes
        ? { uniformOperatorCodes: checkoutPolicy.uniformOperatorCodes }
        : {}),
      reservedPaise: "0",
    };
  }

  async function calculate({
    customerId,
    serviceCode,
    requestedAmount,
    context,
  }) {
    if (serviceCode !== "ADD_MONEY" || context?.gatewayCode !== GATEWAY)
      throw pricingChanged();
    return transaction(async (connection) => {
      const customer = await customerFor(customerId, connection, true);
      return context.settlementType === undefined
        ? resolvePricing(connection, customer.schemeId, requestedAmount)
        : resolveHostedPricing(
            connection,
            customer.schemeId,
            requestedAmount,
            context.settlementType,
          );
    });
  }

  async function listOffers(userId, { preparationOnly = false } = {}) {
    return transaction(async (connection) => {
      const customer = await readCustomer(userId, connection, true);
      // PayTeam transaction-local offer reads: reuse identical locked SELECTs
      // across settlement types only. Never cache across transactions or payments.
      const reads = new Map();
      const offerConnection = {
        async execute(sql, params) {
          if (!/^\s*SELECT\b/i.test(sql) || !/FOR SHARE\s*$/i.test(sql)) {
            return connection.execute(sql, params);
          }
          const key = JSON.stringify([sql, params]);
          if (!reads.has(key))
            reads.set(key, await connection.execute(sql, params));
          return reads.get(key);
        },
      };
      const modes = [];
      for (const settlementType of ["T_PLUS_1", "INSTANT"]) {
        try {
          modes.push(
            await resolveHostedPricing(
              offerConnection,
              customer.schemeId,
              null,
              settlementType,
              { ratesOnly: true, preparationOnly },
            ),
          );
        } catch (error) {
          // Unpublished/incomplete pricing is not a customer option. Database
          // connectivity or other unexpected failures must still propagate.
          if (
            !(error instanceof ApiError) ||
            ![
              "PG5_PRICING_CHANGED",
              "PG5_METHOD_PRICING_INCOMPLETE",
              "PG5_POLICY_UNAVAILABLE",
              "PG5_UNIFORM_PRICING_MISMATCH",
            ].includes(error.code)
          )
            throw error;
        }
      }
      return modes;
    });
  }
  // Published catalogue rates are display-only. A staged operator may have a
  // valid published price without being eligible for a live provider checkout.
  async function listPublishedStandardRates(
    userId,
    { preparationOnly = false } = {},
  ) {
    if (
      preparationOnly &&
      (GATEWAY !== "PREMIUM_PG_3" ||
        env.NIXASOFT_PREMIUM_PG3_ENABLED !== "false")
    )
      return [];
    return transaction(async (connection) => {
      const customer = await readCustomer(userId, connection, true);
      const [rows] = await connection.execute(
        `SELECT CAST(v.id AS CHAR) AS versionId,
          CAST(o.id AS CHAR) AS operatorId, o.code AS operatorCode, o.name AS operatorName,
          p.charge, p.cashback, p.commission, p.instant_charge AS instantCharge, p.coins_multiplier AS coinsMultiplier
        FROM schemes s
        JOIN scheme_versions v ON v.scheme_id=s.id AND v.status='published'
          AND v.published_at IS NOT NULL AND v.published_by IS NOT NULL
        JOIN services service ON service.code=? AND service.status=1
        JOIN scheme_services ss ON ss.scheme_version_id=v.id AND ss.service_id=service.id
        LEFT JOIN scheme_service_availability live ON live.scheme_id=s.id AND live.service_id=service.id
        JOIN service_operators m ON m.service_id=service.id
        JOIN operators o ON o.id=m.operator_id AND o.status=1
        JOIN scheme_operator_pricing p ON p.scheme_version_id=v.id AND p.service_id=service.id AND p.operator_id=o.id
        JOIN payment_gateway_configs g ON g.gateway_code=? AND g.endpoint_suffix=? AND g.enabled=?
        WHERE s.id=CAST(CAST(? AS CHAR) AS UNSIGNED) AND s.status=1
          AND (${effectiveServiceStatusSql("service", "ss", "live")})=1
          AND o.code IN (?, ?, ?, ?, ?)
        LIMIT 11 FOR SHARE`,
        [
          SERVICE,
          GATEWAY,
          endpoint,
          preparationOnly ? 0 : 1,
          customer.schemeId,
          ...PAYIN_OPERATOR_CODES,
        ],
      );
      if (
        rows.length !== PAYIN_OPERATOR_CODES.length ||
        new Set(rows.map((row) => row.versionId)).size !== 1
      )
        return [];
      const methods = [];
      for (const code of PAYIN_OPERATOR_CODES) {
        const matching = rows.filter((row) => row.operatorCode === code);
        if (matching.length !== 1) return [];
        const row = matching[0];
        let rules;
        try {
          rules = parsePricing({
            charge: row.charge,
            cashback: row.cashback,
            instantCharge: row.instantCharge,
            coinsMultiplier: row.coinsMultiplier,
          });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          return [];
        }
        if (rules.cashback.type !== "disabled")
          return [];
        methods.push({
          operator: { id: row.operatorId, code, name: row.operatorName },
          charge: rules.charge,
          instantCharge: rules.instantCharge,
          coinsMultiplier: rules.coinsMultiplier,
        });
      }
      return ["T_PLUS_1", "INSTANT"].map((settlementType) => ({
        settlementType,
        methods: methods.map((method) => ({
          ...method,
          instantCharge:
            settlementType === "INSTANT" ? method.instantCharge : null,
        })),
      }));
    });
  }
  return {
    resolvePricing,
    resolveHostedPricing,
    calculate,
    listOffers,
    listPublishedStandardRates,
  };
}

export { createPayinPricing, buildPg5Calculation, pricingChanged, PROVIDER_SETTLEMENT_POLICY, T1_DELAY_HOURS };
