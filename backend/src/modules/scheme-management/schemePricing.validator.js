import ApiError from "../../utils/ApiError.js";

function exactFields(value, fields, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== fields.length || fields.some((field) => !Object.hasOwn(value, field))) {
    throw new ApiError(400, `${label} has missing or unsupported fields`);
  }
}

function amount(value, label) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(value)) {
    throw new ApiError(400, `${label} must be a non-negative INR amount with up to two decimal places`);
  }
  const [whole, fractional = ""] = value.split(".");
  return `${whole}.${fractional.padEnd(2, "0")}`;
}

function rate(value, label) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,2})(\.\d{1,4})?$/.test(value) || Number(value) > 100) {
    throw new ApiError(400, `${label} must be between 0 and 100% with up to four decimal places`);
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
    exactFields(rule, ["type", "value"], label);
    return { type, value: readValue(type, rule.value, label) };
  }
  exactFields(rule, ["type", "slabs"], label);
  if (!Array.isArray(rule.slabs) || rule.slabs.length < 2 || rule.slabs.length > 20) {
    throw new ApiError(400, `${label} must contain 2 to 20 slabs`);
  }
  let previous = 0n;
  const slabs = rule.slabs.map((slab, index) => {
    const slabLabel = `${label} slab ${index + 1}`;
    exactFields(slab, ["upTo", "type", "value"], slabLabel);
    let upTo = null;
    if (index === rule.slabs.length - 1) {
      if (slab.upTo !== null) throw new ApiError(400, `${label} must end with an uncapped slab`);
    } else {
      upTo = amount(slab.upTo, `${slabLabel} upper limit`);
      const paise = BigInt(upTo.replace(".", ""));
      if (paise <= previous) throw new ApiError(400, `${label} upper limits must be positive and increasing`);
      previous = paise;
    }
    return { upTo, type: slab.type, value: readValue(slab.type, slab.value, slabLabel) };
  });
  return { type, slabs };
}

function parsePricing(body) {
  exactFields(body, ["charge", "cashback"], "Operator pricing");
  return { charge: parseRule(body.charge, "Charge"), cashback: parseRule(body.cashback, "Cashback") };
}

export { parsePricing };
