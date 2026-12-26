import { createHmac, randomUUID } from "node:crypto";
import ApiError from "../../../utils/ApiError.js";
import { quoteCreditCardBill, quoteBbpsAmount } from "./bbpsPricing.js";
import { formatPaise } from "../money.js";
import { readBbpsPaymentPolicy } from "./bbpsPaymentPolicy.js";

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
  readPolicy = readBbpsPaymentPolicy,
  readEnabledKey = "BBPS_READ_ENABLED",
  namespace = "bbps",
  providerFee,
}) {
  function assertEnabled() {
    if (env[readEnabledKey] !== "true") throw unavailable();
  }

  async function listOperators(userId) {
    assertEnabled();
    await resolvePricing(userId);
    return { operators: await catalogue.list() };
  }

  function publicQuote(quote) {
    return {
      billAmount: formatPaise(quote.billPaise),
      serviceCharge: formatPaise(quote.serviceChargePaise),
      customerPayable: formatPaise(quote.customerPayablePaise),
      coinsEarned: quote.coinsEarned,
    };
  }

  async function quoteAmount(userId, body) {
    assertEnabled();
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).length !== 2 ||
        typeof body.enquiryId !== "string" ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(body.enquiryId) ||
        typeof body.amount !== "string")
      throw new ApiError(400, "Invalid payment details", [], "BBPS_INPUT_INVALID");
    const policy = readPolicy(env);
    let snapshot;
    try {
      const redis = await getRedisClient();
      snapshot = JSON.parse(await redis.get(`${keyPrefix}:${namespace}:enquiry:${userId}:${body.enquiryId}`));
    } catch {
      throw unavailable();
    }
    if (!snapshot || snapshot.ownerId !== String(userId) ||
        !snapshot.pricing || !snapshot.outstandingPaise ||
        !Number.isFinite(snapshot.fetchedAt) ||
        !Number.isFinite(Date.parse(snapshot.expiresAt)) ||
        now() >= Math.min(Date.parse(snapshot.expiresAt), snapshot.fetchedAt + policy.fetchSeconds * 1000))
      throw new ApiError(409, "Bill enquiry expired. Fetch the bill again.", [], "BBPS_ENQUIRY_EXPIRED");
    const current = await resolvePricing(userId);
    if (["schemeId", "versionId", "operatorId"].some(key => current[key] !== snapshot[key]))
      throw new ApiError(409, "Bill pricing changed. Fetch the bill again.", [], "BBPS_ENQUIRY_EXPIRED");
    const quote = quoteBbpsAmount(snapshot, body.amount, policy);
    return { quote: publicQuote(quote), panRequired: BigInt(quote.billPaise) >= 5000000n };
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
        `${keyPrefix}:${namespace}:fetch-cooldown:${userId}`,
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
    // The provider amount establishes the outstanding cap. The customer can select a smaller principal.
    const quote =
      bill.billAmount === "0.00"
        ? null
        : quoteCreditCardBill(bill.billAmount, configuration.pricing, providerFee);
    // The clock starts before contacting Inspay, not when its response arrives.
    // A configured shorter provider window must also be reflected in the quote.
    let validitySeconds = FETCH_TTL_SECONDS;
    let paymentLimits = null;
    const outstandingPaise = quote?.billPaise;
    if (quote) {
      try {
        const policy = readPolicy(env);
        validitySeconds = Math.min(FETCH_TTL_SECONDS, policy.fetchSeconds);
        const outstanding = BigInt(outstandingPaise);
        const maximum = outstanding < policy.maximum ? outstanding : policy.maximum;
        if (maximum >= policy.minimum) {
          paymentLimits = { minimum: formatPaise(policy.minimum), maximum: formatPaise(maximum) };
        }
      } catch {
        // Bill fetching remains available while live payment is disabled.
      }
    }
    const expiryMs = fetchedAt + validitySeconds * 1000;
    const remainingSeconds = Math.ceil((expiryMs - now()) / 1000);
    const expiresAt = new Date(expiryMs).toISOString();
    if (quote && remainingSeconds < 1)
      throw new ApiError(409, "Bill enquiry expired. Fetch the bill again.", [], "BBPS_ENQUIRY_EXPIRED");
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
        outstandingPaise,
        pricing: configuration.pricing,
        fetchedAt,
        expiresAt,
      };
      try {
        const saved = await redis.set(
          `${keyPrefix}:${namespace}:enquiry:${userId}:${enquiryId}`,
          JSON.stringify(snapshot),
          {
            NX: true,
            EX: remainingSeconds,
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
      quote: quote && !paymentLimits ? publicQuote(quote) : null,
      paymentLimits,
      paymentAvailable: Boolean(quote && paymentLimits && now() < expiryMs),
      panRequired: false,
    };
  }

  return Object.freeze({ listOperators, fetchBill, quoteAmount });
}
