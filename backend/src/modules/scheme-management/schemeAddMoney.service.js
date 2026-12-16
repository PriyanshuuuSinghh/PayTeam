import ApiError from "../../utils/ApiError.js";
import model from "./schemeManagement.model.js";
import { parseId } from "./schemeManagement.validator.js";
import { parseAddMoneyConfiguration } from "./addMoneyConfiguration.validator.js";
import { createAddMoneyConfigurationRepository } from "./addMoneyConfiguration.repository.js";
import { createAddMoneyCalculationService } from "./addMoneyCalculation.service.js";
import { paymentGatewayOperationallyAvailable } from "./paymentGatewayAvailability.js";
import { database, write, requireVersion } from "./schemeManagementContext.js";

const addMoneyCalculator = createAddMoneyCalculationService({
  repository: createAddMoneyConfigurationRepository(),
});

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

function setAddMoneyConfiguration(
  rawId,
  rawVersionId,
  rawServiceCode,
  body,
  actor,
) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  const serviceCode = validServiceCode(rawServiceCode);
  const configuration = parseAddMoneyConfiguration(body);
  return write(async (connection) => {
    const version = await requireVersion(schemeId, versionId, connection, true);
    if (version.status !== "draft")
      throw new ApiError(
        409,
        "Create a new draft version before changing Add Money pricing",
        [],
        "SCHEME_VERSION_IMMUTABLE",
      );
    const master = await model.findMasterServiceByCode(connection, serviceCode);
    if (!master) throw new ApiError(404, "Master service not found");
    const linked = await model.findSchemeServiceByCode(
      connection,
      versionId,
      serviceCode,
    );
    if (!linked)
      throw new ApiError(
        409,
        "Add Money service must be included in this scheme version first",
        [],
        "SCHEME_SERVICE_NOT_CONFIGURED",
      );
    if (configuration.enabled && (master.status !== 1 || linked.status !== 1)) {
      throw new ApiError(
        409,
        "Enable Add Money in the catalogue and scheme version before enabling its pricing",
        [],
        "ADD_MONEY_SERVICE_DISABLED",
      );
    }
    for (const gateway of configuration.gateways) {
      if (!(await model.findPaymentGateway(connection, gateway.code))) {
        throw new ApiError(
          400,
          `Unknown payment gateway ${gateway.code}`,
          [],
          "PAYMENT_GATEWAY_UNKNOWN",
        );
      }
    }
    const before = await model.findAddMoneyConfiguration(
      versionId,
      serviceCode,
      connection,
    );
    const after = await model.saveAddMoneyConfiguration(connection, {
      schemeVersionId: versionId,
      serviceCode,
      configuration,
      actor,
    });
    await model.appendAudit(connection, {
      schemeId,
      versionId,
      actor,
      action: "ADD_MONEY_CONFIGURATION_UPDATED",
      before: before ? auditConfiguration(before) : null,
      after: auditConfiguration(after),
    });
    return publicConfiguration(after);
  });
}

function calculateAddMoney(rawCustomerId, body) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some(
      (key) => !["serviceCode", "requestedAmount", "context"].includes(key),
    ) ||
    !Object.hasOwn(body, "serviceCode") ||
    !Object.hasOwn(body, "requestedAmount")
  ) {
    throw new ApiError(400, "Service code and requested amount are required");
  }
  const customerId = parseId(rawCustomerId, "customer");
  return addMoneyCalculator.calculate({
    customerId,
    serviceCode: body.serviceCode,
    requestedAmount: body.requestedAmount,
    context: body.context ?? {},
  });
}

function auditConfiguration(config) {
  return {
    configurationId: config.id,
    revision: config.revision,
    serviceCode: config.serviceCode,
    enabled: Boolean(config.enabled),
    effectiveFrom: config.effectiveFrom,
    effectiveTo: config.effectiveTo,
    currency: config.currency,
    roundingMode: config.roundingMode,
    gatewaySelection: config.gatewaySelection,
    gateways: config.gateways.map(({ code, eligible, priority }) => ({
      code,
      eligible: Boolean(eligible),
      priority: Number(priority),
    })),
    rules: config.rules.map(
      ({
        code,
        name,
        gatewayCode,
        sequence,
        kind,
        chargeCategory,
        calculationType,
        value,
        calculationBase,
        baseRuleId,
        effect,
      }) => ({
        code,
        name,
        gatewayCode,
        sequence: Number(sequence),
        kind,
        chargeCategory,
        calculationType,
        value,
        calculationBase,
        baseRuleId,
        effect,
      }),
    ),
  };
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

export { getAddMoneyConfiguration, setAddMoneyConfiguration, calculateAddMoney };
