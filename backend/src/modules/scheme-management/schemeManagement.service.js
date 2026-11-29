import ApiError from "../../utils/ApiError.js";
import model from "./schemeManagement.model.js";
import { requireDefaultScheme, resolveCustomerScheme } from "./schemeResolution.js";
import { parseId, parsePagination, parseCreate, parseUpdate, parseConfiguration, validateEmptyAction, parseAssignment } from "./schemeManagement.validator.js";
import { parseAddMoneyConfiguration } from "./addMoneyConfiguration.validator.js";
import { createAddMoneyConfigurationRepository } from "./addMoneyConfiguration.repository.js";
import { createAddMoneyCalculationService } from "./addMoneyCalculation.service.js";
import { paymentGatewayOperationallyAvailable } from "./paymentGatewayAvailability.js";

const addMoneyCalculator = createAddMoneyCalculationService({ repository: createAddMoneyConfigurationRepository() });

async function database(work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error.code === "ER_DUP_ENTRY") throw new ApiError(409, "A scheme with that code or name already exists");
    throw new ApiError(503, "Scheme management is temporarily unavailable", "SERVICE_UNAVAILABLE");
  }
}

function write(work) {
  return database(() => model.transaction(work));
}

async function requireScheme(id, connection, lock) {
  const scheme = await model.findScheme(id, connection, lock);
  if (!scheme) throw new ApiError(404, "Scheme not found");
  return scheme;
}

async function requireVersion(schemeId, versionId, connection, lock) {
  const version = await model.findVersion(schemeId, versionId, connection, lock);
  if (!version) throw new ApiError(404, "Scheme version not found");
  return version;
}

function listSchemes(query) {
  const pagination = parsePagination(query);
  return database(() => model.listSchemes(pagination));
}

function getScheme(rawId) {
  const id = parseId(rawId, "scheme");
  return database(() => requireScheme(id));
}

function schemeState({ code, name, description, status }) {
  return { code, name, description, status };
}

async function addDraft(connection, schemeId, actor, sourceVersionId = null) {
  const version = await model.insertDraft(connection, schemeId, actor);
  await model.initializeServices(connection, version.id, sourceVersionId);
  await model.cloneAddMoneyConfigurations(connection, version.id, sourceVersionId, actor);
  await model.appendAudit(connection, {
    schemeId, versionId: version.id, actor, action: sourceVersionId ? "DRAFT_CLONED" : "DRAFT_CREATED",
    after: { versionNumber: version.versionNumber, status: version.status, sourceVersionId },
  });
  return version;
}

function createScheme(body, actor) {
  const input = parseCreate(body);
  return write(async (connection) => {
    const scheme = await model.insertScheme(connection, input, actor);
    await model.appendAudit(connection, { schemeId: scheme.id, actor, action: "SCHEME_CREATED", after: schemeState(scheme) });
    const initialVersion = await addDraft(connection, scheme.id, actor);
    return { ...scheme, initialVersion };
  });
}

function updateScheme(rawId, body, actor) {
  const id = parseId(rawId, "scheme");
  const input = parseUpdate(body);
  return write(async (connection) => {
    const current = await requireScheme(id, connection, true);
    const next = { ...schemeState(current), ...input };
    if (current.name === next.name && current.description === next.description) return current;
    const updated = await model.updateScheme(connection, id, next, actor);
    await model.appendAudit(connection, {
      schemeId: id, actor, action: "SCHEME_METADATA_UPDATED", before: schemeState(current), after: schemeState(updated),
    });
    return updated;
  });
}

function setSchemeStatus(rawId, actor, body, status) {
  const id = parseId(rawId, "scheme");
  validateEmptyAction(body);
  return write(async (connection) => {
    const defaultId = await requireDefaultScheme(connection, { exclusive: true });
    const current = await requireScheme(id, connection, true);
    if (status === 0 && id === defaultId) throw new ApiError(409, "Replace the default scheme before deactivating it");
    if (current.status === status) return current;
    const updated = await model.updateSchemeStatus(connection, id, status, actor);
    await model.appendAudit(connection, {
      schemeId: id, actor, action: status === 1 ? "SCHEME_ACTIVATED" : "SCHEME_DEACTIVATED",
      before: { status: current.status }, after: { status: updated.status },
    });
    return updated;
  });
}

function replaceDefault(rawId, actor, body) {
  const id = parseId(rawId, "scheme");
  validateEmptyAction(body);
  return write(async (connection) => {
    const previousId = await requireDefaultScheme(connection, { exclusive: true });
    const candidate = await requireScheme(id, connection, true);
    if (candidate.status !== 1) throw new ApiError(409, "Only an active scheme can become the default");
    if (id === previousId) return candidate;
    await model.updateDefault(connection, id);
    await model.appendAudit(connection, {
      schemeId: id, actor, action: "DEFAULT_SCHEME_REPLACED",
      before: { schemeId: previousId }, after: { schemeId: id },
    });
    return requireScheme(id, connection);
  });
}

function getCustomerResolution(rawUserId) {
  const userId = parseId(rawUserId, "customer");
  return database(() => resolveCustomerScheme(userId));
}

function listAssignmentOptions(query) {
  const pagination = parsePagination(query);
  return database(() => model.listAssignmentOptions(pagination));
}

function listAssignmentHistory(rawCustomerId, query) {
  const customerId = parseId(rawCustomerId, "customer");
  const pagination = parsePagination(query);
  return database(async () => {
    if (!(await model.findCustomer(customerId))) throw new ApiError(404, "Customer not found");
    return model.listAssignmentHistory(customerId, pagination);
  });
}

function assignCustomers(body, actor, customerId) {
  const { schemeId, customerIds } = parseAssignment(body, customerId);
  return write(async (connection) => {
    const scheme = await model.findAssignmentTarget(connection, schemeId);
    if (!scheme) throw new ApiError(404, "Scheme not found");
    if (scheme.status !== 1) throw new ApiError(409, "Only active schemes can be assigned");
    const customers = await model.lockCustomers(connection, customerIds);
    if (customers.length !== customerIds.length) throw new ApiError(404, "One or more customers were not found");
    if (customers.some(({ status }) => status !== "active")) {
      throw new ApiError(409, "All selected customers must have active accounts");
    }

    const changed = customers.filter((customer) => customer.schemeId !== schemeId);
    if (changed.length) {
      await model.saveAssignments(connection, changed, schemeId, actor);
      await model.appendAudit(connection, {
        schemeId, actor, action: customerId === undefined ? "CUSTOMER_SCHEMES_ASSIGNED" : "CUSTOMER_SCHEME_ASSIGNED",
        after: { customerIds: changed.map(({ id }) => id), schemeId },
      });
    }

    if (customerId !== undefined) {
      const resolution = await resolveCustomerScheme(customerIds[0], connection);
      return { ...resolution, changed: changed.length === 1 };
    }
    return { schemeId, requestedCount: customers.length, changedCount: changed.length };
  });
}

function listVersions(rawId, query) {
  const schemeId = parseId(rawId, "scheme");
  const pagination = parsePagination(query);
  return database(async () => {
    await requireScheme(schemeId);
    return model.listVersions(schemeId, pagination);
  });
}

function getVersion(rawId, rawVersionId) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  return database(() => requireVersion(schemeId, versionId));
}

function createDraft(rawId, actor, body, rawSourceVersionId) {
  const schemeId = parseId(rawId, "scheme");
  const sourceVersionId = rawSourceVersionId === undefined ? null : parseId(rawSourceVersionId, "version");
  validateEmptyAction(body);
  return write(async (connection) => {
    await requireScheme(schemeId, connection, true);
    if (sourceVersionId) await requireVersion(schemeId, sourceVersionId, connection, true);
    return addDraft(connection, schemeId, actor, sourceVersionId);
  });
}

function validServiceCode(value) {
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9 _-]{0,39}$/.test(value) || value.trim() !== value) {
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
    const configuration = await model.findAddMoneyConfiguration(versionId, serviceCode);
    return configuration ? publicConfiguration(configuration) : null;
  });
}

function setAddMoneyConfiguration(rawId, rawVersionId, rawServiceCode, body, actor) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  const serviceCode = validServiceCode(rawServiceCode);
  const configuration = parseAddMoneyConfiguration(body);
  return write(async (connection) => {
    const version = await requireVersion(schemeId, versionId, connection, true);
    if (version.status !== "draft") throw new ApiError(409, "Create a new draft version before changing Add Money pricing", [], "SCHEME_VERSION_IMMUTABLE");
    const master = await model.findMasterServiceByCode(connection, serviceCode);
    if (!master) throw new ApiError(404, "Master service not found");
    const linked = await model.findSchemeServiceByCode(connection, versionId, serviceCode);
    if (!linked) throw new ApiError(409, "Add Money service must be included in this scheme version first", [], "SCHEME_SERVICE_NOT_CONFIGURED");
    if (configuration.enabled && (master.status !== 1 || linked.status !== 1)) {
      throw new ApiError(409, "Enable Add Money in the catalogue and scheme version before enabling its pricing", [], "ADD_MONEY_SERVICE_DISABLED");
    }
    for (const gateway of configuration.gateways) {
      if (!(await model.findPaymentGateway(connection, gateway.code))) {
        throw new ApiError(400, `Unknown payment gateway ${gateway.code}`, [], "PAYMENT_GATEWAY_UNKNOWN");
      }
    }
    const before = await model.findAddMoneyConfiguration(versionId, serviceCode, connection);
    const after = await model.saveAddMoneyConfiguration(connection, { schemeVersionId: versionId, serviceCode, configuration, actor });
    await model.appendAudit(connection, {
      schemeId, versionId, actor, action: "ADD_MONEY_CONFIGURATION_UPDATED",
      before: before ? auditConfiguration(before) : null, after: auditConfiguration(after),
    });
    return publicConfiguration(after);
  });
}

function publishVersion(rawId, rawVersionId, actor, body) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  validateEmptyAction(body);
  return write(async (connection) => {
    await requireScheme(schemeId, connection, true);
    const version = await requireVersion(schemeId, versionId, connection, true);
    if (version.status !== "draft") throw new ApiError(409, "Only a draft scheme version can be published");
    const overlap = await model.findPublishedAddMoneyOverlap(connection, schemeId, versionId);
    if (overlap) throw new ApiError(409, `Add Money effective dates overlap for service ${overlap.serviceCode}`, [], "ADD_MONEY_EFFECTIVE_DATE_CONFLICT");
    const published = await model.publishVersion(connection, schemeId, versionId, actor);
    if (!published || published.status !== "published") throw new ApiError(409, "Scheme version could not be published");
    await model.appendAudit(connection, {
      schemeId, versionId, actor, action: "SCHEME_VERSION_PUBLISHED",
      before: { status: "draft" }, after: { status: published.status, publishedAt: published.publishedAt },
    });
    return published;
  });
}

function calculateAddMoney(rawCustomerId, body) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some((key) => !["serviceCode", "requestedAmount", "context"].includes(key)) ||
      !Object.hasOwn(body, "serviceCode") || !Object.hasOwn(body, "requestedAmount")) {
    throw new ApiError(400, "Service code and requested amount are required");
  }
  const customerId = parseId(rawCustomerId, "customer");
  return addMoneyCalculator.calculate({ customerId, serviceCode: body.serviceCode,
    requestedAmount: body.requestedAmount, context: body.context ?? {} });
}

function auditConfiguration(config) {
  return {
    configurationId: config.id, revision: config.revision, serviceCode: config.serviceCode,
    enabled: Boolean(config.enabled), effectiveFrom: config.effectiveFrom, effectiveTo: config.effectiveTo,
    currency: config.currency, roundingMode: config.roundingMode, gatewaySelection: config.gatewaySelection,
    gateways: config.gateways.map(({ code, eligible, priority }) => ({ code, eligible: Boolean(eligible), priority: Number(priority) })),
    rules: config.rules.map(({ code, name, gatewayCode, sequence, kind, chargeCategory, calculationType, value, calculationBase, baseRuleId, effect }) =>
      ({ code, name, gatewayCode, sequence: Number(sequence), kind, chargeCategory, calculationType, value, calculationBase, baseRuleId, effect })),
  };
}

function publicConfiguration(config) {
  const codeById = new Map(config.rules.map((rule) => [String(rule.id), rule.code]));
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
      code: gateway.code, eligible: Boolean(gateway.eligible), priority: Number(gateway.priority),
      classification: gateway.classification,
      operationallyAvailable: paymentGatewayOperationallyAvailable(gateway),
    })),
    rules: config.rules.map((rule) => ({
      code: rule.code, name: rule.name, gatewayCode: rule.gatewayCode, sequence: Number(rule.sequence), kind: rule.kind, chargeCategory: rule.chargeCategory,
      calculationType: rule.calculationType, value: rule.value, calculationBase: rule.calculationBase,
      baseRuleCode: rule.baseRuleId == null ? null : codeById.get(String(rule.baseRuleId)), effect: rule.effect,
    })),
  };
}

function listServices(rawId, rawVersionId, query) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  const pagination = parsePagination(query);
  return database(async () => {
    await requireVersion(schemeId, versionId);
    return model.listServices(versionId, pagination);
  });
}

function configureService(rawId, rawVersionId, rawServiceId, body, actor) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  const serviceId = parseId(rawServiceId, "service");
  const status = parseConfiguration(body);
  return write(async (connection) => {
    const version = await requireVersion(schemeId, versionId, connection, true);
    if (version.status !== "draft") throw new ApiError(409, "Only draft service configuration can change");
    const master = await model.findMasterService(connection, serviceId);
    if (!master) throw new ApiError(404, "Master service not found");
    if (status === 1 && master.status !== 1) throw new ApiError(409, "Master service is inactive");
    const current = await model.findLinkedService(connection, versionId, serviceId);
    if (current?.status === status) return current;
    const updated = await model.saveLinkedService(connection, versionId, serviceId, status, Boolean(current));
    await model.appendAudit(connection, {
      schemeId, versionId, actor, action: "DRAFT_SERVICE_CONFIGURED",
      before: current ? { serviceId, status: current.status } : null,
      after: { serviceId, status: updated.status },
    });
    return updated;
  });
}

export {
  listSchemes, getScheme, createScheme, updateScheme, listVersions, getVersion, createDraft, listServices, configureService,
  getAddMoneyConfiguration, setAddMoneyConfiguration, publishVersion, calculateAddMoney,
  setSchemeStatus, replaceDefault, getCustomerResolution,
  listAssignmentOptions, listAssignmentHistory, assignCustomers,
};
