import { findDmtAvailability, findPublishedDmtPricing } from "./transferPricing.repository.js";
import { parseId } from "./schemeManagement.validator.js";
import pricingModel from "./schemePricing.model.js";
import { calculateTransferPricing, DMT, unavailable } from "./transferPricing.js";
import ApiError from "../../utils/ApiError.js";

export async function hasActivePublishedDmt(connection, schemeId, { lock = false } = {}) {
  const status = await findDmtAvailability(connection, parseId(schemeId, "scheme"), DMT, lock);
  // MySQL can return the CASE expression as a string with bigNumberStrings enabled.
  return status === 1 || status === "1";
}

export async function resolvePublishedTransferPricing(connection, schemeId, request, { lock = false, reportInactive = false } = {}) {
  const row = await findPublishedDmtPricing(connection, parseId(schemeId, "scheme"), DMT, lock);
  if (row?.serviceStatus !== 1) {
    if (reportInactive && row?.serviceStatus === 0) throw new ApiError(409, "DMT is inactive for this scheme", [], "DMT_SCHEME_INACTIVE");
    throw unavailable();
  }
  const operators = await pricingModel.listOperators(row.id, row.serviceId, { connection, lock });
  const result = calculateTransferPricing(row, operators, request);
  return { ...result, serviceId: row.serviceId, operatorId: operators.find(operator => operator.code === result.operatorCode).id };
}
