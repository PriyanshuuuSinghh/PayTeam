import ApiError from "../../../utils/ApiError.js";
import schemeModel from "../../scheme-management/schemeManagement.model.js";
import pricingModel from "../../scheme-management/schemePricing.model.js";
import { database } from "../../scheme-management/schemeManagementContext.js";
import { resolveCustomerScheme } from "../../scheme-management/schemeResolution.js";
import { BBPS_SERVICE_CODE, BBPS_SERVICE_CODES, requireBbpsPricing } from "./bbpsPricing.js";

// Use the same scheme resolver for display and transaction-local validation.
export async function resolveBbpsPricingOnConnection(
  userId,
  connection,
  { lock = false, serviceCode = BBPS_SERVICE_CODE } = {},
) {
  if (!BBPS_SERVICE_CODES.includes(serviceCode)) throw new ApiError(400, "Unsupported BBPS service");
  const resolution = await resolveCustomerScheme(userId, connection, {
    activeOnly: true,
    lock,
  });
  const [[row]] = await connection.execute(
    `SELECT CAST(v.id AS CHAR) AS versionId, CAST(svc.id AS CHAR) AS serviceId,
  live.status AS serviceStatus
       FROM schemes s JOIN scheme_versions v ON v.scheme_id=s.id AND v.status='published'
       JOIN scheme_services l ON l.scheme_version_id=v.id
       JOIN services svc ON svc.id=l.service_id AND svc.code=? AND svc.status=1
       JOIN scheme_service_availability live ON live.scheme_id=s.id AND live.service_id=svc.id
       WHERE s.id=CAST(? AS UNSIGNED) AND s.status=1
       ORDER BY v.version_number DESC LIMIT 1${lock ? " FOR SHARE" : ""}`,
    [serviceCode, resolution.effectiveScheme.id],
  );
  if (Number(row?.serviceStatus) !== 1)
    throw new ApiError(
      409,
      "BBPS is inactive or not configured for this scheme",
      [],
      "BBPS_SCHEME_INACTIVE",
    );
  const operator = requireBbpsPricing(
    await pricingModel.listOperators(row.versionId, row.serviceId, {
      connection,
      lock,
    }),
  );
  return {
    schemeId: resolution.effectiveScheme.id,
    versionId: row.versionId,
    operatorId: operator.id,
    pricing: operator.pricing,
  };
}

export async function resolveBbpsPricing(userId, serviceCode = BBPS_SERVICE_CODE) {
  return database(() =>
    schemeModel.transaction(
      (connection) => resolveBbpsPricingOnConnection(userId, connection, { serviceCode }),
      { consistentSnapshot: true },
    ),
  );
}
