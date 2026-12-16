import ApiError from "../../utils/ApiError.js";
import model from "./schemeManagement.model.js";
import pricingModel from "./schemePricing.model.js";
import { parsePricing } from "./schemePricing.validator.js";
import { parseId } from "./schemeManagement.validator.js";
import { effectivePayinStatus } from "./serviceAvailability.js";
import { verifiedGatewayCode } from "./serviceIntegration.js";
import { PAYIN_OPERATOR_CODES } from "../schemes/serviceCatalogue.js";
import { transitionPayinOperators, recordOperatorTransition } from "./payinOperatorTransition.js";
import { getPayinGateway, independentGatewayReady, payinPolicyEnv } from "../payments/payin/payinGateways.js";
import { readGatewayCheckoutPolicy, assertMappedMethods } from "../payments/shared/checkoutPolicy.js";
import { DMT, requireDmtPricing } from "./transferPricing.js";
import { write, requireScheme, requireIdentity, readServiceIntegration } from "./schemeManagementContext.js";

function setServiceAvailability(rawId, uuid, body, actor) {
  const schemeId = parseId(rawId, "scheme");
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 2 ||
    ![0, 1].includes(body.status) ||
    typeof body.revision !== "string" ||
    !/^(0|[1-9]\d{0,19})$/.test(body.revision) ||
    BigInt(body.revision) > 18446744073709551615n
  ) {
    throw new ApiError(
      400,
      "Provide the current status revision and requested status.",
    );
  }
  return write(async (connection) => {
    const scheme = await requireScheme(schemeId, connection, true);
    const identity = await requireIdentity(schemeId, uuid, connection);
    const payin = Boolean(verifiedGatewayCode(identity.serviceCode));
    if (!payin && identity.serviceCode !== DMT) {
      throw new ApiError(
        409,
        "This service has no supported availability control.",
      );
    }
    const current = await model.findLiveAvailability(
      connection,
      schemeId,
      identity.serviceId,
      true,
    );
    if (!current && !payin)
      throw new ApiError(
        503,
        "Service availability is not initialized.",
        [],
        "SCHEME_AVAILABILITY_NOT_READY",
      );
    if (String(current?.revision ?? "0") !== body.revision) {
      throw new ApiError(
        409,
        "The service status changed. Reload and try again.",
        [],
        "SCHEME_STATUS_STALE",
      );
    }
    // DMT deactivation stays independent of published pricing. Pay-in reads
    // the current publication to resolve the initial legacy status.
    const published =
      payin || body.status === 1
        ? (await model.findWorkspaceVersions(schemeId, null, connection))
            .published
        : null;
    const linked = published
      ? await model.findLinkedService(
          published.id,
          identity.serviceId,
          connection,
        )
      : null;
    const previousStatus = payin
      ? effectivePayinStatus(linked, current)
      : Number(current.status);
    if (previousStatus === body.status) {
      throw new ApiError(
        409,
        "The service status changed. Reload and try again.",
        [],
        "SCHEME_STATUS_STALE",
      );
    }
    if (body.status === 1) {
      if (scheme.status !== 1)
        throw new ApiError(
          409,
          "Activate the scheme first.",
          [],
          "SCHEME_INACTIVE",
        );
      if (!published || !linked) {
        throw new ApiError(
          409,
          "Publish service pricing before enabling it.",
          [],
          "SCHEME_PRICING_REQUIRED",
        );
      }
      if (payin && identity.catalogueStatus === 1) {
        await prepareLiveMappings(connection, schemeId, identity, published.id, actor);
      }
      await validateServiceEnable(
        connection,
        published.id,
        identity.serviceId,
        identity.serviceCode,
        identity.catalogueStatus,
        { live: true },
      );
    }
    if (!current)
      await model.initializePayinAvailability(
        connection,
        schemeId,
        identity.serviceId,
        previousStatus,
        actor,
      );
    if (
      !(await model.setLiveAvailability(
        connection,
        schemeId,
        identity.serviceId,
        body.status,
        body.revision,
        actor,
      ))
    ) {
      throw new ApiError(
        409,
        "The service status changed. Reload and try again.",
        [],
        "SCHEME_STATUS_STALE",
      );
    }
    await model.appendAudit(connection, {
      schemeId,
      actor,
      action: "LIVE_SERVICE_STATUS_CHANGED",
      before: { serviceId: identity.serviceId, status: previousStatus },
      after: { serviceId: identity.serviceId, status: body.status },
    });
    return {
      uuid: identity.uuid,
      status: body.status,
      revision: (BigInt(body.revision) + 1n).toString(),
    };
  });
}

async function prepareLiveMappings(connection, schemeId, identity, versionId, actor) {
  const integration = await readServiceIntegration(identity.serviceCode, connection);
  const code = integration.gatewayCode;
  const activateSilver1 = integration.activationReady === true;
  if (!activateSilver1 && (!["SILVER_PG_1", "SILVER_PG_2"].includes(code) || !independentGatewayReady(code))) return;
  const operators = await pricingModel.listOperators(versionId, identity.serviceId, { connection, catalogueOnly: true });
  const pending = PAYIN_OPERATOR_CODES.some((code) => !operators.some((operator) => operator.code === code && operator.approved)) ||
    operators.some((operator) => operator.approved && !PAYIN_OPERATOR_CODES.includes(operator.code));
  if (!activateSilver1 && !pending) return;
  const result = await transitionPayinOperators(connection, code, {
    apply: true,
    activateSilver1,
    candidate: { schemeId, versionId },
  });
  if (result.blockers.length) throw new ApiError(409, result.blockers.slice(0, 3).join("; "), [], "SCHEME_OPERATOR_MAPPING_PENDING");
  await recordOperatorTransition(connection, result, identity.serviceId, actor);
}

async function validateServiceEnable(
  connection,
  versionId,
  serviceId,
  code,
  catalogueStatus,
  { live = false } = {},
) {
  if (catalogueStatus !== 1)
    throw new ApiError(409, "Master service is inactive");
  if (code === DMT) {
    requireDmtPricing(
      await pricingModel.listOperators(versionId, serviceId, {
        connection,
        catalogueOnly: true,
      }),
    );
    return;
  }
  const integration = await readServiceIntegration(code, connection);
  if (
    integration.status !== "configured" &&
    (live || !integration.pricingPreparationAllowed)
  ) {
    throw new ApiError(
      409,
      "The service gateway configuration is unavailable",
      [],
      "SERVICE_INTEGRATION_UNAVAILABLE",
    );
  }
  const operators = await pricingModel.listOperators(versionId, serviceId, {
    connection,
    catalogueOnly: true,
  });
  const independent =
    ["SILVER_PG_1", "SILVER_PG_2"].includes(integration.gatewayCode) &&
    independentGatewayReady(integration.gatewayCode);
  const requiredCodes =
    (integration.gatewayCode === "SILVER_PG_1" &&
      integration.pricingPreparationAllowed) ||
    independent
      ? ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"]
      : operators.filter((operator) => operator.approved && operator.code !== "PG5_CHECKOUT")
          .map((operator) => operator.code);
  const approved = requiredCodes.map((code) => operators.find((operator) => operator.code === code));
  const missing = requiredCodes.filter((_, index) => !approved[index]?.pricing);
  if (!requiredCodes.length || missing.length) {
    throw new ApiError(
      409,
      missing.length
        ? `Configure ${live ? "published " : ""}pricing for ${code}: ${missing.join(", ")}.`
        : `${code} has no approved operator mappings.`,
      [],
      "SCHEME_PRICING_REQUIRED",
    );
  }
  if (live && independent && approved.some((operator) => !operator.approved)) {
    throw new ApiError(409, "Payment operator mappings are not ready.", [], "SCHEME_OPERATOR_MAPPING_PENDING");
  }
  const profile = getPayinGateway(verifiedGatewayCode(code));
  if (
    profile &&
    profile.service === code &&
    !integration.pricingPreparationAllowed
  ) {
    assertMappedMethods(
      approved.map((operator) => ({ operator: { code: operator.code } })),
      readGatewayCheckoutPolicy(
        profile.code,
        process.env,
        payinPolicyEnv(profile.code),
      ),
    );
  }
  approved.forEach(({ pricing }) => parsePricing({ ...pricing, commission: { type: "disabled" } }));
}

export { setServiceAvailability, validateServiceEnable };
