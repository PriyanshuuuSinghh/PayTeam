import { isDeepStrictEqual } from "node:util";
import ApiError from "../../utils/ApiError.js";
import model from "./schemeManagement.model.js";
import pricingModel from "./schemePricing.model.js";
import { parsePricing, parseActivePricing } from "./schemePricing.validator.js";
import { parseId, parseConfiguration, validateEmptyAction } from "./schemeManagement.validator.js";
import { assertNoMonetaryCashback, parseWorkspaceSave, revisionFor } from "./pricingWorkspace.js";
import { BBPS_SERVICE_CODES, BBPS_OPERATOR_CODE, validateBbpsPricing } from "../payments/bbps/bbpsPricing.js";
import { DMT, dmtOperatorBasis, validateDmtOperator } from "./transferPricing.js";
import { UUID, database, write, requireScheme, requireVersion, requireIdentity, getCurrentVersions, readServiceIntegration, requireManualCatalogueAccess } from "./schemeManagementContext.js";
import { validateServiceEnable } from "./schemeAvailability.service.js";
import { PAYIN_OPERATOR_CODES, hasStandardPayinOperators } from "../schemes/serviceCatalogue.js";

async function addDraft(
  connection,
  schemeId,
  actor,
  sourceVersionId = null,
  { copyAddMoney = true } = {},
) {
  const version = await model.insertDraft(connection, schemeId, actor);
  await model.initializeServices(connection, version.id, sourceVersionId);
  if (sourceVersionId)
    await pricingModel.clonePricing(connection, sourceVersionId, version.id);
  if (copyAddMoney)
    await model.cloneAddMoneyConfigurations(
      connection,
      version.id,
      sourceVersionId,
      actor,
    );
  await model.appendAudit(connection, {
    schemeId,
    versionId: version.id,
    actor,
    action: sourceVersionId ? "DRAFT_CLONED" : "DRAFT_CREATED",
    after: {
      versionNumber: version.versionNumber,
      status: version.status,
      sourceVersionId,
    },
  });
  return version;
}

async function ensureWorkingDraft(connection, schemeId, actor, serviceCode) {
  const { draft, published } = await getCurrentVersions(schemeId, connection);
  return (
    draft ??
    addDraft(connection, schemeId, actor, published?.id, {
      copyAddMoney: ![DMT, ...BBPS_SERVICE_CODES].includes(serviceCode),
    })
  );
}

async function linkInactive(
  connection,
  schemeId,
  identity,
  version,
  actor,
  action,
) {
  const linked = await model.findLinkedService(
    version.id,
    identity.serviceId,
    connection,
  );
  if (linked) return;
  await model.saveLinkedService(
    connection,
    version.id,
    identity.serviceId,
    0,
    false,
  );
  await model.appendAudit(connection, {
    schemeId,
    versionId: version.id,
    actor,
    action,
    after: { serviceId: identity.serviceId, uuid: identity.uuid, status: 0 },
  });
}

async function pricingWorkspace(
  connection,
  scheme,
  identity,
  versionId = null,
) {
  const { selected, published } = await model.findWorkspaceVersions(
    scheme.id,
    versionId,
    connection,
  );
  if (versionId && !selected)
    throw new ApiError(404, "Scheme version not found");
  const version =
    versionId ||
    (selected &&
      (!published || selected.versionNumber > published.versionNumber))
      ? selected
      : published;
  const [links, operators, integration, audit] = await Promise.all([
    model.listLinkedServiceStatuses(
      [version?.id, published?.id],
      identity.serviceId,
      connection,
    ),
    pricingModel.listOperators(version?.id ?? null, identity.serviceId, {
      connection,
      catalogueOnly: true,
    }),
    readServiceIntegration(identity.serviceCode, connection),
    model.latestSchemeAudit(connection, scheme.id),
  ]);
  const statusFor = (id) =>
    links.find((link) => link.versionId === id)?.status ?? null;
  const status = statusFor(version?.id);
  const standardPayin = hasStandardPayinOperators(identity.serviceCode);
  const standardOperators = standardPayin
    ? PAYIN_OPERATOR_CODES.flatMap((code) =>
        operators.filter((operator) => operator.code === code),
      )
    : [];
  const pendingOperatorCodes = standardPayin
    ? PAYIN_OPERATOR_CODES.filter((code) =>
        !standardOperators.some((operator) => operator.code === code && operator.approved),
      )
    : [];
  const pendingOperatorTransition = standardPayin && (
    pendingOperatorCodes.length > 0 ||
    operators.some((operator) => operator.approved && !PAYIN_OPERATOR_CODES.includes(operator.code))
  );
  const visibleOperators =
    identity.serviceCode === DMT
      ? operators
          .filter(({ code }) => dmtOperatorBasis(code))
          .map((operator) => ({
            ...operator,
            pricingBasis: dmtOperatorBasis(operator.code),
          }))
      : BBPS_SERVICE_CODES.includes(identity.serviceCode)
        ? operators.filter(({ code }) => code === BBPS_OPERATOR_CODE)
        : standardPayin && !versionId
          ? standardOperators
          : operators;
  const revision = revisionFor(
    identity.uuid,
    version?.id ?? null,
    version?.status ?? null,
    status,
    operators,
    audit.revision,
  );
  return {
    scheme,
    ...identity,
    integration,
    version,
    status,
    publishedStatus: statusFor(published?.id),
    operators: visibleOperators,
    standardPayin,
    pendingOperatorCodes,
    pendingOperatorTransition,
    revision,
  };
}

function getSchemeService(rawId, uuid, rawVersionId) {
  const schemeId = parseId(rawId, "scheme");
  const versionId =
    rawVersionId === undefined ? null : parseId(rawVersionId, "version");
  return database(() =>
    model.transaction(
      async (connection) =>
        pricingWorkspace(
          connection,
          await requireScheme(schemeId, connection),
          await requireIdentity(schemeId, uuid, connection),
          versionId,
        ),
      { consistentSnapshot: true },
    ),
  );
}

function savePricingWorkspace(rawId, uuid, body, actor) {
  const schemeId = parseId(rawId, "scheme");
  const input = parseWorkspaceSave(body);
  return write(async (connection) => {
    const scheme = await requireScheme(schemeId, connection, true);
    const identity = await requireIdentity(schemeId, uuid, connection);
    if (identity.serviceCode === "ADD_MONEY")
      throw new ApiError(409, "Add Money uses separate configuration.");
    if (input.status !== undefined && Number(scheme.isDefault) !== 1)
      throw new ApiError(409, "Use the service availability toggle instead of changing publication status.", [], "SCHEME_USE_LIVE_AVAILABILITY");
    const current = await pricingWorkspace(connection, scheme, identity);
    const operators = new Map(
      current.operators
        .filter((operator) => operator.configurable)
        .map((operator) => [operator.id, operator]),
    );
    for (const id of input.rows.keys()) {
      if (!operators.has(id))
        throw new ApiError(
          409,
          "An operator is no longer configurable.",
          "SCHEME_WORKSPACE_STALE",
        );
      assertNoMonetaryCashback(
        input.rows.get(id),
        operators.get(id).pricing?.cashback,
      );
      if (identity.serviceCode === DMT)
        validateDmtOperator(operators.get(id).code, input.rows.get(id));
      if (BBPS_SERVICE_CODES.includes(identity.serviceCode))
        validateBbpsPricing(input.rows.get(id));
    }
    const changes = [...input.rows].filter(
      ([id, pricing]) => !isDeepStrictEqual(operators.get(id).pricing, pricing),
    );
    const statusChanged =
      input.status !== undefined && input.status !== current.status;
    if (
      !changes.length &&
      !statusChanged &&
      current.version?.status === "draft"
    )
      return current;
    if (input.revision !== current.revision) {
      throw new ApiError(
        409,
        "The scheme changed. Reload the saved configuration before saving.",
        "SCHEME_WORKSPACE_STALE",
      );
    }
    if (!changes.length && !statusChanged) return current;
    const domains = await model.listPublicationDomains(
      connection,
      schemeId,
      current.version?.id ?? null,
    );
    if (![DMT, ...BBPS_SERVICE_CODES].includes(identity.serviceCode) && domains.some((row) => row.addMoney)) {
      throw new ApiError(
        409,
        "This draft or published history contains Add Money. Its configuration must stay separate.",
        "SCHEME_PUBLICATION_CONFLICT",
      );
    }
    const version =
      current.version?.status === "draft"
        ? current.version
        : await addDraft(
            connection,
            schemeId,
            actor,
            current.version?.id ?? null,
            { copyAddMoney: ![DMT, ...BBPS_SERVICE_CODES].includes(identity.serviceCode) },
          );
    await linkInactive(
      connection,
      schemeId,
      identity,
      version,
      actor,
      "DRAFT_SERVICE_CONFIGURED",
    );
    for (const [id, pricing] of changes) {
      await saveOperatorPricing(
        connection,
        schemeId,
        version.id,
        identity.serviceId,
        id,
        actor,
        operators.get(id).pricing,
        pricing,
      );
    }
    if (statusChanged) {
      if (input.status === 1)
        await validateServiceEnable(
          connection,
          version.id,
          identity.serviceId,
          identity.serviceCode,
          identity.catalogueStatus,
        );
      const before = await model.findLinkedService(
        version.id,
        identity.serviceId,
        connection,
      );
      if (before.status !== input.status) {
        await model.saveLinkedService(
          connection,
          version.id,
          identity.serviceId,
          input.status,
          true,
        );
        await model.appendAudit(connection, {
          schemeId,
          versionId: version.id,
          actor,
          action: "DRAFT_SERVICE_CONFIGURED",
          before: { serviceId: identity.serviceId, status: before.status },
          after: { serviceId: identity.serviceId, status: input.status },
        });
      }
    }
    return pricingWorkspace(connection, scheme, identity);
  });
}

function prepareServiceDraft(rawId, uuid, body, actor) {
  const schemeId = parseId(rawId, "scheme");
  validateEmptyAction(body);
  return write(async (connection) => {
    await requireScheme(schemeId, connection, true);
    const identity = await requireIdentity(schemeId, uuid, connection);
    const version = await ensureWorkingDraft(
      connection,
      schemeId,
      actor,
      identity.serviceCode,
    );
    await linkInactive(
      connection,
      schemeId,
      identity,
      version,
      actor,
      "DRAFT_SERVICE_CONFIGURED",
    );
    return version;
  });
}

function resolveServiceId(schemeId, value, connection) {
  return UUID.test(value)
    ? requireIdentity(schemeId, value, connection).then(
        ({ serviceId }) => serviceId,
      )
    : parseId(value, "service");
}

function configureService(rawId, rawVersionId, rawServiceId, body, actor) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  const status = parseConfiguration(body);
  return write(async (connection) => {
    await requireScheme(schemeId, connection, true);
    const serviceId = await resolveServiceId(
      schemeId,
      rawServiceId,
      connection,
    );
    const version = await requireVersion(schemeId, versionId, connection, true);
    if (version.status !== "draft")
      throw new ApiError(409, "Only draft service configuration can change");
    const master = await model.findMasterService(connection, serviceId);
    if (!master || master.code === "ACCOUNT_VERIFY")
      throw new ApiError(404, "Master service not found");
    if (status === 1 && master.status !== 1)
      throw new ApiError(409, "Master service is inactive");
    const current = await model.findLinkedService(
      versionId,
      serviceId,
      connection,
    );
    if (current?.status === status) return current;
    if (!current) requireManualCatalogueAccess(
      await requireScheme(schemeId, connection),
    );
    if (
      status === 1 &&
      (master.code !== "ADD_MONEY" || UUID.test(rawServiceId))
    ) {
      await validateServiceEnable(
        connection,
        versionId,
        serviceId,
        master.code,
        master.status,
      );
    }
    await model.ensureServiceIdentity(connection, schemeId, serviceId, actor);
    const updated = await model.saveLinkedService(
      connection,
      versionId,
      serviceId,
      status,
      Boolean(current),
    );
    await model.appendAudit(connection, {
      schemeId,
      versionId,
      actor,
      action: "DRAFT_SERVICE_CONFIGURED",
      before: current ? { serviceId, status: current.status } : null,
      after: { serviceId, status: updated.status },
    });
    return updated;
  });
}

function listPricingOperators(rawId, rawVersionId, rawServiceId) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  return database(async () => {
    const serviceId = await resolveServiceId(schemeId, rawServiceId);
    const version = await requireVersion(schemeId, versionId);
    const service = await model.findLinkedService(versionId, serviceId);
    if (!service)
      throw new ApiError(404, "Service is not linked to this version");
    const operators = await pricingModel.listOperators(versionId, serviceId);
    if (BBPS_SERVICE_CODES.includes(service.code))
      return operators.filter(({ code }) => code === BBPS_OPERATOR_CODE);
    return version.status === "draft" && hasStandardPayinOperators(service.code)
      ? PAYIN_OPERATOR_CODES.flatMap((code) =>
          operators.filter((operator) => operator.code === code),
        )
      : operators;
  });
}

function configurePricing(
  rawId,
  rawVersionId,
  rawServiceId,
  rawOperatorId,
  body,
  actor,
) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  const operatorId = parseId(rawOperatorId, "operator");
  if (
    !body ||
    !Object.hasOwn(body, "instantCharge") ||
    !Object.hasOwn(body, "coinsMultiplier")
  ) {
    throw new ApiError(400, "Instant charge and Coins settings are required.");
  }
  const pricing = parseActivePricing(body);
  return write(async (connection) => {
    await requireScheme(schemeId, connection, true);
    const serviceId = await resolveServiceId(
      schemeId,
      rawServiceId,
      connection,
    );
    const version = await requireVersion(schemeId, versionId, connection, true);
    if (version.status !== "draft")
      throw new ApiError(409, "Only draft pricing can change");
    const operator = await pricingModel.findOperator(
      connection,
      versionId,
      serviceId,
      operatorId,
    );
    if (!operator)
      throw new ApiError(
        404,
        "No catalogue mapping for this version, service and operator",
      );
    if (hasStandardPayinOperators(operator.serviceCode) &&
        !PAYIN_OPERATOR_CODES.includes(operator.code))
      throw new ApiError(409, "Only UPI, Visa, RuPay, Mastercard and Corporate can be configured for this gateway.", [], "SCHEME_OPERATOR_UNSUPPORTED");
    if (operator.approved !== 1)
      throw new ApiError(409, "This operator mapping is inactive");
    if (operator.serviceCode === DMT)
      validateDmtOperator(operator.code, pricing);
    if (BBPS_SERVICE_CODES.includes(operator.serviceCode)) {
      if (operator.code !== BBPS_OPERATOR_CODE)
        throw new ApiError(409, "Only Credit Card pricing is supported for BBPS", [], "SCHEME_OPERATOR_UNSUPPORTED");
      validateBbpsPricing(pricing);
    }
    const previous =
      operator.charge === null
        ? null
        : {
            charge: operator.charge,
            cashback: operator.cashback,
            commission: operator.commission ?? { type: "disabled" },
            instantCharge: operator.instantCharge,
            coinsMultiplier: operator.coinsMultiplier ?? "0.0000",
          };
    if (isDeepStrictEqual(pricing, previous)) return pricing;
    assertNoMonetaryCashback(pricing, previous?.cashback);
    await saveOperatorPricing(
      connection,
      schemeId,
      versionId,
      serviceId,
      operatorId,
      actor,
      previous,
      pricing,
    );
    return pricing;
  });
}

async function saveOperatorPricing(
  connection,
  schemeId,
  versionId,
  serviceId,
  operatorId,
  actor,
  previous,
  pricing,
) {
  await pricingModel.savePricing(
    connection,
    versionId,
    serviceId,
    operatorId,
    pricing,
    Boolean(previous),
  );
  await model.appendAudit(connection, {
    schemeId,
    versionId,
    actor,
    action: "DRAFT_OPERATOR_PRICING_CONFIGURED",
    before: previous ? { serviceId, operatorId, ...previous } : null,
    after: { serviceId, operatorId, ...pricing },
  });
}

export { addDraft, ensureWorkingDraft, linkInactive, getSchemeService, savePricingWorkspace, prepareServiceDraft, configureService, listPricingOperators, configurePricing };
