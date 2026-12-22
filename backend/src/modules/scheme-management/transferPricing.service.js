import { parseId } from "./schemeManagement.validator.js";
import pricingModel from "./schemePricing.model.js";
import {
  calculateTransferPricing,
  DMT,
  unavailable,
} from "./transferPricing.js";
import ApiError from "../../utils/ApiError.js";

import { resolveCustomerScheme } from "./schemeResolution.js";

export async function customerDmtEnabled(connection, userId) {
  const { effectiveScheme } = await resolveCustomerScheme(userId, connection, { activeOnly: true });
  return hasActivePublishedDmt(connection, effectiveScheme.id);
}

export async function hasActivePublishedDmt(
  connection,
  schemeId,
  { lock = false } = {},
) {
  const [[row]] = await connection.execute(
    `SELECT CASE WHEN l.service_id IS NOT NULL THEN live.status ELSE 0 END AS serviceStatus
    FROM schemes s JOIN scheme_versions v ON v.scheme_id=s.id AND v.status='published'
    LEFT JOIN services svc ON svc.code=? AND svc.status=1
    LEFT JOIN scheme_services l ON l.scheme_version_id=v.id AND l.service_id=svc.id
    LEFT JOIN scheme_service_availability live ON live.scheme_id=s.id AND live.service_id=svc.id
    WHERE s.id=CAST(? AS UNSIGNED) AND s.status=1
    ORDER BY v.version_number DESC LIMIT 1${lock ? " FOR SHARE" : ""}`,
    [DMT, parseId(schemeId, "scheme")],
  );
  // MySQL can return the CASE expression as a string with bigNumberStrings enabled.
  return row?.serviceStatus === 1 || row?.serviceStatus === "1";
}

export async function resolvePublishedTransferPricing(
  connection,
  schemeId,
  request,
  { lock = false, reportInactive = false } = {},
) {
  const [[row]] = await connection.execute(
    `SELECT CAST(v.id AS CHAR) AS id, CAST(v.scheme_id AS CHAR) AS schemeId,
    v.version_number AS versionNumber, CAST(svc.id AS CHAR) AS serviceId, live.status AS serviceStatus
    FROM schemes s JOIN scheme_versions v ON v.scheme_id = s.id AND v.status = 'published'
    JOIN scheme_services l ON l.scheme_version_id = v.id
    JOIN services svc ON svc.id = l.service_id AND svc.status = 1 AND svc.code = ?
    JOIN scheme_service_availability live ON live.scheme_id=s.id AND live.service_id=svc.id
    WHERE s.id = CAST(? AS UNSIGNED) AND s.status = 1
    ORDER BY v.version_number DESC LIMIT 1${lock ? " FOR SHARE" : ""}`,
    [DMT, parseId(schemeId, "scheme")],
  );
  if (row?.serviceStatus !== 1) {
    if (reportInactive && row?.serviceStatus === 0)
      throw new ApiError(
        409,
        "DMT is inactive for this scheme",
        [],
        "DMT_SCHEME_INACTIVE",
      );
    throw unavailable();
  }
  const operators = await pricingModel.listOperators(row.id, row.serviceId, {
    connection,
    lock,
  });
  const result = calculateTransferPricing(row, operators, request);
  return {
    ...result,
    serviceId: row.serviceId,
    operatorId: operators.find(
      (operator) => operator.code === result.operatorCode,
    ).id,
  };
}
