import { createHmac, randomUUID } from "node:crypto";
import ApiError from "../../../utils/ApiError.js";
import { quoteCreditCardBill } from "./bbpsPricing.js";
import { formatPaise } from "../money.js";
import { bbpsPaymentAvailable } from "./bbpsPaymentPolicy.js";

const FETCH_TTL_SECONDS = 300;
const FETCH_COOLDOWN_SECONDS = 15;

const unavailable = () =>
  new ApiError(
    503,
    "Credit card bill fetching is temporarily unavailable",
    [],
    "BBPS_UNAVAILABLE",
  );

export function assertBbpsCustomer(profile) {
  if (Number(profile?.role_id) !== 2)
    throw new ApiError(403, "Customer access required", [], "FORBIDDEN");
  if (profile.kyc?.status !== "approved")
    throw new ApiError(
      403,
      "Complete KYC approval before using BBPS",
      [],
      "FINANCIAL_KYC_REQUIRED",
    );
}

function validateFetchInput(body) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 3 ||
    typeof body.mobile !== "string" ||
    !/^\d{10}$/.test(body.mobile) ||
    typeof body.card !== "string" ||
    !/^\d{4}$/.test(body.card) ||
    typeof body.opcode !== "string" ||
    !/^[A-Za-z0-9_.:-]{1,128}$/.test(body.opcode)
  ) {
    throw new ApiError(
      400,
      "Choose a credit card issuer and enter the registered mobile and last four card digits",
      [],
      "BBPS_INPUT_INVALID",
    );
  }
  return { mobile: body.mobile, card: body.card, opcode: body.opcode };
}

export function bindBbpsCard(secret, userId, { opcode, mobile, card }) {
  return createHmac("sha256", Buffer.from(secret, "hex"))
    .update(JSON.stringify([String(userId), opcode, mobile, card]))
    .digest("hex");
}

export function createBbpsService({
  client,
  catalogue,
  resolvePricing,
  getRedisClient,
  keyPrefix,
  env = process.env,
  requestId = randomUUID,
  now = Date.now,
}) {
  function assertEnabled() {
    if (env.BBPS_READ_ENABLED !== "true") throw unavailable();
  }

  async function listOperators(userId) {
    assertEnabled();
    await resolvePricing(userId);
    return { operators: await catalogue.list() };
  }

  async function fetchBill(userId, body) {
    assertEnabled();
    const input = validateFetchInput(body);
    const secret = env.BBPS_FETCH_BINDING_SECRET;
    if (typeof secret !== "string" || !/^[a-fA-F0-9]{64}$/.test(secret))
      throw unavailable();
    const configuration = await resolvePricing(userId);
    // Claim a short per-customer fetch cooldown before contacting the provider.
    // An upstream timeout is not retried automatically.
    let redis;
    let claimed;
    try {
      redis = await getRedisClient();
      claimed = await redis.set(
        `${keyPrefix}:bbps:fetch-cooldown:${userId}`,
        "1",
        {
          NX: true,
          EX: FETCH_COOLDOWN_SECONDS,
        },
      );
    } catch {
      throw unavailable();
    }
    if (claimed !== "OK")
      throw new ApiError(
        429,
        "Wait a moment before fetching another bill",
        [],
        "BBPS_FETCH_RATE_LIMIT",
      );
    await catalogue.requireOperator(input.opcode);
    const enquiryId = requestId();
    const fetchedAt = now();
    const bill = await client.fetchBill({ ...input, orderid: enquiryId });
    // The provider amount, not the browser, drives the quote. Zero balance
    // has no payable amount. No minimum/partial payment policy is inferred.
    const quote =
      bill.billAmount === "0.00"
        ? null
        : quoteCreditCardBill(bill.billAmount, configuration.pricing);
    const expiresAt = new Date(now() + FETCH_TTL_SECONDS * 1000).toISOString();
    if (quote) {
      const binding = bindBbpsCard(secret, userId, input);
      // The provider reference remains server-side and is consumed once durably.
      const snapshot = {
        ownerId: String(userId),
        opcode: input.opcode,
        binding,
        fetchId: bill.fetch_id,
        schemeId: configuration.schemeId,
        versionId: configuration.versionId,
        operatorId: configuration.operatorId,
        quote,
        fetchedAt,
        expiresAt,
      };
      try {
        const saved = await redis.set(
          `${keyPrefix}:bbps:enquiry:${userId}:${enquiryId}`,
          JSON.stringify(snapshot),
          {
            NX: true,
            EX: FETCH_TTL_SECONDS,
          },
        );
        if (saved !== "OK") throw unavailable();
      } catch {
        throw unavailable();
      }
    }
    return {
      enquiryId: quote ? enquiryId : null,
      expiresAt: quote ? expiresAt : null,
      bill: {
        customerName: bill.customerName,
        billDate: bill.billDate,
        billDueDate: bill.billDueDate,
        billAmount: bill.billAmount,
        minimumDue: bill.minimum_due,
      },
      quote: quote
        ? {
            billAmount: formatPaise(quote.billPaise),
            serviceCharge: formatPaise(quote.serviceChargePaise),
            customerPayable: formatPaise(quote.customerPayablePaise),
            coinsEarned: quote.coinsEarned,
          }
        : null,
      paymentAvailable: Boolean(
        quote && bbpsPaymentAvailable(env, quote.billPaise),
      ),
      panRequired: Boolean(quote && BigInt(quote.billPaise) >= 5000000n),
    };
  }

  return Object.freeze({ listOperators, fetchBill });
}
