import ApiError from "../../utils/ApiError.js";
import { decimalToUnits } from "../payments/money.js";

function exactFields(value, fields, label, optional = []) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    fields.some((field) => !Object.hasOwn(value, field)) ||
    Object.keys(value).some(
      (field) => !fields.includes(field) && !optional.includes(field),
    )
  ) {
    throw new ApiError(400, `${label} has missing or unsupported fields`);
  }
}

function parseLimits(rule, label) {
  const limits = {};
  for (const field of ["minimum", "maximum"]) {
    if (Object.hasOwn(rule, field))
      limits[field] = amount(rule[field], `${label} ${field}`);
  }
  if (
    limits.minimum !== undefined &&
    limits.maximum !== undefined &&
    decimalToUnits(limits.minimum, 2) > decimalToUnits(limits.maximum, 2)
  ) {
    throw new ApiError(400, `${label} minimum cannot exceed the maximum`);
  }
  return limits;
}

function amount(value, label) {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(value)
  ) {
    throw new ApiError(
      400,
      `${label} must be a non-negative INR amount with up to two decimal places`,
    );
  }
  const [whole, fractional = ""] = value.split(".");
  return `${whole}.${fractional.padEnd(2, "0")}`;
}

function rate(value, label) {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d{0,2})(\.\d{1,4})?$/.test(value) ||
    Number(value) > 100
  ) {
    throw new ApiError(
      400,
      `${label} must be between 0 and 100% with up to four decimal places`,
    );
  }
  const [whole, fractional = ""] = value.split(".");
  return `${whole}.${fractional.padEnd(4, "0")}`;
}

function coinsMultiplier(value) {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d{0,13})(\.\d{1,4})?$/.test(value)
  ) {
    throw new ApiError(
      400,
      "Coins value must be zero or a positive number with up to four decimal places",
    );
  }
  const [whole, fractional = ""] = value.split(".");
  return `${whole}.${fractional.padEnd(4, "0")}`;
}

function readValue(type, value, label) {
  if (type === "flat") return amount(value, label);
  if (type === "percentage") return rate(value, label);
  throw new ApiError(400, `${label} must use a flat or percentage rate`);
}

function parseRule(rule, label) {
  const type = rule?.type;
  if (type === "disabled") {
    exactFields(rule, ["type"], label);
    return { type };
  }
  if (type !== "slab") {
    exactFields(rule, ["type", "value"], label, ["minimum", "maximum"]);
    return {
      type,
      value: readValue(type, rule.value, label),
      ...parseLimits(rule, label),
    };
  }
  exactFields(rule, ["type", "slabs"], label, ["minimum", "maximum"]);
  if (
    !Array.isArray(rule.slabs) ||
    rule.slabs.length < 2 ||
    rule.slabs.length > 20
  ) {
    throw new ApiError(400, `${label} must contain 2 to 20 slabs`);
  }
  let previous = 0n;
  const slabs = rule.slabs.map((slab, index) => {
    const slabLabel = `${label} slab ${index + 1}`;
    exactFields(slab, ["upTo", "type", "value"], slabLabel);
    let upTo = null;
    if (index === rule.slabs.length - 1) {
      if (slab.upTo !== null)
        throw new ApiError(400, `${label} must end with an uncapped slab`);
    } else {
      upTo = amount(slab.upTo, `${slabLabel} upper limit`);
      const paise = decimalToUnits(upTo, 2);
      if (paise <= previous)
        throw new ApiError(
          400,
          `${label} upper limits must be positive and increasing`,
        );
      previous = paise;
    }
    return {
      upTo,
      type: slab.type,
      value: readValue(slab.type, slab.value, slabLabel),
    };
  });
  return { type, slabs, ...parseLimits(rule, label) };
}

function parseCommission(rule) {
  if (rule?.type === "disabled") {
    exactFields(rule, ["type"], "Commission");
    return { type: "disabled" };
  }
  exactFields(rule, ["type", "value"], "Commission");
  if (!["flat", "percentage"].includes(rule.type)) {
    throw new ApiError(
      400,
      "Commission Type must be flat, percentage, or no charge",
    );
  }
  return {
    type: rule.type,
    value: readValue(rule.type, rule.value, "Commission Charge"),
  };
}

function parseInstantCharge(rule) {
  if (rule === null || rule?.type === "disabled") {
    if (rule?.type === "disabled")
      exactFields(rule, ["type"], "Instant charge");
    return null;
  }
  exactFields(rule, ["type", "value"], "Instant charge");
  if (!["flat", "percentage"].includes(rule.type)) {
    throw new ApiError(
      400,
      "Instant Charge Type must be flat, percentage, or no charge",
    );
  }
  return {
    type: rule.type,
    value: readValue(rule.type, rule.value, "Instant Charge"),
  };
}

function parsePricing(body) {
  exactFields(body, ["charge", "cashback"], "Operator pricing", [
    "commission",
    "instantCharge",
    "coinsMultiplier",
  ]);
  return {
    charge: parseRule(body.charge, "Charge"),
    cashback: parseRule(body.cashback, "Cashback"),
    commission:
      body.commission == null
        ? { type: "disabled" }
        : parseCommission(body.commission),
    instantCharge:
      body.instantCharge == null
        ? null
        : parseInstantCharge(body.instantCharge),
    coinsMultiplier: coinsMultiplier(body.coinsMultiplier ?? "0"),
  };
}

// Historical version decoding remains backward-compatible. New pricing writes
// must not configure a commission. Persist the disabled marker for the existing schema.
function parseActivePricing(body) {
  const parsed = parsePricing(body);
  if (parsed.commission.type !== "disabled") {
    throw new ApiError(
      400,
      "Commission is not supported in PayTeam pricing",
      [],
      "COMMISSION_UNSUPPORTED",
    );
  }
  return parsed;
}

export {
  parsePricing,
  parseActivePricing,
  parseCommission,
  parseInstantCharge,
  coinsMultiplier,
};
