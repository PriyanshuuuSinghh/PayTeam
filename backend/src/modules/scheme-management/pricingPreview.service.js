import { effectiveServiceStatusSql } from "./serviceAvailability.js";
import { randomUUID } from "node:crypto";
import ApiError from "../../utils/ApiError.js";
import { parsePaise } from "../payments/money.js";
import model from "./schemeManagement.model.js";
import { parseId } from "./schemeManagement.validator.js";
import { resolveCustomerScheme } from "./schemeResolution.js";
import { parsePricing } from "./schemePricing.validator.js";
import { calculatePricing } from "./pricingEngine.js";
import {
  serviceIntegration,
  verifiedGatewayCode,
} from "./serviceIntegration.js";
import {
  findPublishedPricing,
  insertQuote,
  findQuote,
  acceptQuote,
} from "./pricingQuote.model.js";

function parseInput(body, admin) {
  const fields = admin
    ? ["customerId", "serviceId", "operatorId", "amount"]
    : ["serviceId", "operatorId", "amount"];
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(body, key))
  ) {
    throw new ApiError(
      400,
      "Pricing preview has missing or unsupported fields",
    );
  }
  return {
    ...(admin ? { customerId: parseId(body.customerId, "customer") } : {}),
    serviceId: parseId(body.serviceId, "service"),
    operatorId: parseId(body.operatorId, "operator"),
    amountPaise: parsePaise(body.amount),
  };
}

function parseQuoteId(id) {
  if (
    typeof id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      id,
    )
  ) {
    throw new ApiError(400, "Invalid pricing quote identifier");
  }
  return id;
}

function unavailable(message) {
  return new ApiError(409, message, "PRICING_UNAVAILABLE");
}

async function snapshotFor(
  connection,
  customerId,
  { serviceId, operatorId, amountPaise },
  { includeCommission = false } = {},
) {
  const resolution = await resolveCustomerScheme(customerId, connection, {
    activeOnly: true,
  });
  const scheme = resolution.effectiveScheme;
  const row = await findPublishedPricing(
    connection,
    scheme.id,
    serviceId,
    operatorId,
  );
  if (!row)
    throw unavailable(
      "The effective scheme has no unambiguous published pricing version",
    );
  if (row.approved !== 1 || row.configured !== 1)
    throw unavailable(
      "The service or operator is unavailable in the effective version",
    );
  // A prepared Premium 3 scheme must not issue customer quotes while the
  // actual gateway is unavailable. Admin previews remain available.
  if (
    !includeCommission &&
    verifiedGatewayCode(row.serviceCode) === "PREMIUM_PG_3"
  ) {
    const gateway = await model.findPaymentGateway(connection, "PREMIUM_PG_3");
    if (serviceIntegration(row.serviceCode, gateway).status !== "configured") {
      throw unavailable("The payment gateway is unavailable");
    }
  }
  let configuration;
  try {
    configuration = parsePricing({
      charge: row.charge,
      cashback: row.cashback,
      commission: row.commission,
      instantCharge: row.instantCharge,
      coinsMultiplier: row.coinsMultiplier ?? "0",
    });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    throw unavailable(
      "The effective version is missing valid service pricing rules",
    );
  }
  const calculation = calculatePricing(amountPaise, configuration);
  const { commissionPaise, instantChargePaise, ...customerCalculation } =
    calculation;
  return {
    scheme,
    source: resolution.source,
    version: { id: row.versionId, number: row.versionNumber },
    service: { id: serviceId, code: row.serviceCode },
    operator: { id: operatorId, code: row.operatorCode },
    configuration: includeCommission
      ? configuration
      : { charge: configuration.charge, cashback: configuration.cashback },
    ...(includeCommission ? { commissionPaise, instantChargePaise } : {}),
    ...customerCalculation,
  };
}

function previewPricing(body, customerId) {
  const input = parseInput(body, customerId === undefined);
  const owner = customerId ?? input.customerId;
  return model.transaction(
    (connection) =>
      snapshotFor(connection, owner, input, {
        includeCommission: customerId === undefined,
      }),
    { consistentSnapshot: true },
  );
}

function issuePricingQuote(body, customerId) {
  const input = parseInput(body, false);
  return model.transaction(
    async (connection) => {
      const snapshot = await snapshotFor(connection, customerId, input);
      const id = randomUUID();
      await insertQuote(connection, id, customerId, snapshot);
      return findQuote(id, customerId, connection);
    },
    { consistentSnapshot: true },
  );
}

async function getPricingQuote(rawId, customerId) {
  const quote = await findQuote(parseQuoteId(rawId), customerId);
  if (!quote) throw new ApiError(404, "Pricing quote not found");
  return quote;
}

function acceptPricingQuote(rawId, customerId) {
  const id = parseQuoteId(rawId);
  return model.transaction(async (connection) => {
    const quote = await findQuote(id, customerId, connection, true);
    if (!quote) throw new ApiError(404, "Pricing quote not found");
    if (quote.status === "accepted") return quote;
    const [[available]] = await connection.execute(
      `SELECT 1 FROM pricing_quotes q
      JOIN scheme_services link ON link.scheme_version_id=q.scheme_version_id AND link.service_id=q.service_id
      JOIN services service ON service.id=link.service_id
      LEFT JOIN scheme_service_availability live ON live.scheme_id=q.scheme_id AND live.service_id=q.service_id
      WHERE q.id=? AND (${effectiveServiceStatusSql("service", "link", "live")})=1 FOR SHARE`,
      [id],
    );
    if (!available)
      throw unavailable("This service is inactive for the effective scheme");
    if (quote.status === "expired" || !(await acceptQuote(connection, id))) {
      throw new ApiError(410, "Pricing quote expired", "PRICING_QUOTE_EXPIRED");
    }
    return findQuote(id, customerId, connection);
  });
}

export {
  previewPricing,
  issuePricingQuote,
  getPricingQuote,
  acceptPricingQuote,
};
