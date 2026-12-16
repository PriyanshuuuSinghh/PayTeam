import ApiError from "../../utils/ApiError.js";
import model from "./schemeManagement.model.js";
import { parseId } from "./schemeManagement.validator.js";
import { paymentGatewayOperationallyAvailable } from "./paymentGatewayAvailability.js";
import { database, requireVersion } from "./schemeManagementContext.js";

function validServiceCode(value) {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z][A-Za-z0-9 _-]{0,39}$/.test(value) ||
    value.trim() !== value
  ) {
    throw new ApiError(400, "Invalid service code");
  }
  return value;
}

function getAddMoneyConfiguration(rawId, rawVersionId, rawServiceCode) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  const serviceCode = validServiceCode(rawServiceCode);
  return database(async () => {
    await requireVersion(schemeId, versionId);
    const configuration = await model.findAddMoneyConfiguration(
      versionId,
      serviceCode,
    );
    return configuration ? publicConfiguration(configuration) : null;
  });
}

function publicConfiguration(config) {
  const codeById = new Map(
    config.rules.map((rule) => [String(rule.id), rule.code]),
  );
  return {
    id: config.id,
    schemeVersionId: config.schemeVersionId,
    serviceCode: config.serviceCode,
    revision: Number(config.revision),
    enabled: Boolean(config.enabled),
    effectiveFrom: config.effectiveFrom,
    effectiveTo: config.effectiveTo,
    currency: config.currency,
    roundingMode: config.roundingMode,
    gatewaySelection: config.gatewaySelection,
    gateways: config.gateways.map((gateway) => ({
      code: gateway.code,
      eligible: Boolean(gateway.eligible),
      priority: Number(gateway.priority),
      classification: gateway.classification,
      operationallyAvailable: paymentGatewayOperationallyAvailable(gateway),
    })),
    rules: config.rules.map((rule) => ({
      code: rule.code,
      name: rule.name,
      gatewayCode: rule.gatewayCode,
      sequence: Number(rule.sequence),
      kind: rule.kind,
      chargeCategory: rule.chargeCategory,
      calculationType: rule.calculationType,
      value: rule.value,
      calculationBase: rule.calculationBase,
      baseRuleCode:
        rule.baseRuleId == null ? null : codeById.get(String(rule.baseRuleId)),
      effect: rule.effect,
    })),
  };
}

export { getAddMoneyConfiguration };
