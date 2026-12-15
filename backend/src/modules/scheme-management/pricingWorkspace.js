import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import ApiError from "../../utils/ApiError.js";
import { parseId } from "./schemeManagement.validator.js";
import { parseActivePricing } from "./schemePricing.validator.js";

export const revisionFor = (...parts) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export function validRevision(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export const hasMonetaryCashback = (rule) =>
  Boolean(rule && rule.type !== "disabled");

export function assertNoMonetaryCashback(pricing, previousCashback) {
  if (
    hasMonetaryCashback(pricing.cashback) ||
    hasMonetaryCashback(previousCashback)
  ) {
    throw new ApiError(
      409,
      "Monetary cashback requires an explicit transition decision.",
      "SCHEME_CASHBACK_TRANSITION_REQUIRED",
    );
  }
}

export function parseWorkspaceSave(body) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some(
      (key) => !["revision", "rows", "status"].includes(key),
    ) ||
    !validRevision(body.revision) ||
    !Array.isArray(body.rows) ||
    body.rows.length > 100 ||
    (body.status !== undefined && ![0, 1].includes(body.status)) ||
    (!body.rows.length && body.status === undefined)
  ) {
    throw new ApiError(
      400,
      "Provide a draft revision and operator pricing or a service status.",
    );
  }
  const rows = new Map();
  for (const row of body.rows) {
    if (!row || typeof row !== "object" || Array.isArray(row))
      throw new ApiError(400, "Invalid operator pricing row.");
    const { operatorId, ...pricing } = row;
    const id = parseId(operatorId, "operator");
    if (rows.has(id))
      throw new ApiError(400, "Each operator can be included only once.");
    if (
      !Object.hasOwn(pricing, "instantCharge") ||
      !Object.hasOwn(pricing, "coinsMultiplier")
    ) {
      throw new ApiError(
        400,
        "Each operator row must include instant charge and Coins settings.",
      );
    }
    try {
      const parsed = parseActivePricing({
        cashback: { type: "disabled" },
        ...pricing,
      });
      assertNoMonetaryCashback(parsed);
      rows.set(id, parsed);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      throw new ApiError(
        error.statusCode,
        error.message,
        [{ field: "operatorId", operatorId: id, message: error.message }],
        error.code,
      );
    }
  }
  return { revision: body.revision, rows, status: body.status };
}

export function comparePricingVersions(previous, draft) {
  const group = (rows) => {
    const services = new Map();
    for (const {
      serviceId,
      serviceName,
      status,
      operatorId,
      operatorName,
      charge,
      cashback,
      commission,
      instantCharge,
      coinsMultiplier,
    } of rows) {
      if (!services.has(serviceId))
        services.set(serviceId, { serviceName, status, operators: new Map() });
      if (operatorId)
        services
          .get(serviceId)
          .operators.set(operatorId, {
            operatorName,
            charge,
            cashback,
            commission,
            instantCharge: instantCharge ?? null,
            coinsMultiplier: coinsMultiplier ?? "0.0000",
          });
    }
    return services;
  };
  const before = group(previous);
  const after = group(draft);
  return [...new Set([...before.keys(), ...after.keys()])].flatMap(
    (serviceId) => {
      const from = before.get(serviceId),
        to = after.get(serviceId);
      const changes = [];
      if (from?.status !== to?.status)
        changes.push({ from: from?.status ?? null, to: to?.status ?? null });
      for (const id of new Set([
        ...(from?.operators.keys() ?? []),
        ...(to?.operators.keys() ?? []),
      ])) {
        const old = from?.operators.get(id),
          next = to?.operators.get(id);
        if (!isDeepStrictEqual(old, next))
          changes.push({
            operatorId: id,
            operatorName: next?.operatorName ?? old.operatorName,
            from: old ?? null,
            to: next ?? null,
          });
      }
      return changes.length
        ? [
            {
              serviceId,
              serviceName: to?.serviceName ?? from.serviceName,
              changes,
            },
          ]
        : [];
    },
  );
}
