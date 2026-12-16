import { effectivePayinStatus } from "./serviceAvailability.js";
import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import ApiError from "../../utils/ApiError.js";
import model from "./schemeManagement.model.js";
import pricingModel, {
  CONFIGURATION_OPERATOR_PREFIX,
} from "./schemePricing.model.js";
import { parsePricing, parseActivePricing } from "./schemePricing.validator.js";
import {
  requireDefaultScheme,
  resolveCustomerScheme,
} from "./schemeResolution.js";
import {
  parseId,
  parsePagination,
  parseSchemeListQuery,
  parseServiceOptions,
  parseCreate,
  parseUpdate,
  parseConfiguration,
  validateEmptyAction,
  parseAssignment,
} from "./schemeManagement.validator.js";
import { parseAddMoneyConfiguration } from "./addMoneyConfiguration.validator.js";
import { createAddMoneyConfigurationRepository } from "./addMoneyConfiguration.repository.js";
import { createAddMoneyCalculationService } from "./addMoneyCalculation.service.js";
import { paymentGatewayOperationallyAvailable } from "./paymentGatewayAvailability.js";
import {
  isConfirmedPg5Operator,
  readCheckoutPolicy,
  readGatewayCheckoutPolicy,
  assertMappedMethods,
} from "../payments/shared/checkoutPolicy.js";
import {
  hasRegisteredIntegration,
  serviceIntegration,
  verifiedGatewayCode,
} from "./serviceIntegration.js";
import {
  getPayinGateway,
  payinPolicyEnv,
  gatewayCodes,
  independentGatewayReady,
} from "../payments/payinGateways.js";
import {
  transitionPayinOperators,
  standardPayinGroups,
} from "./payinOperatorTransition.js";
import {
  assertNoMonetaryCashback,
  comparePricingVersions,
  hasMonetaryCashback,
  parseWorkspaceSave,
  revisionFor,
  validRevision,
} from "./pricingWorkspace.js";
import {
  DMT,
  dmtOperatorBasis,
  requireDmtPricing,
  validateDmtOperator,
} from "./transferPricing.js";

const addMoneyCalculator = createAddMoneyCalculationService({
  repository: createAddMoneyConfigurationRepository(),
});

async function database(work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (
      error.code === "ER_NO_SUCH_TABLE" &&
      /\.scheme_service_identities['`]/i.test(error.sqlMessage ?? error.message)
    ) {
      throw new ApiError(
        503,
        "Scheme service identity schema is not ready",
        "SCHEME_SERVICE_SCHEMA_NOT_READY",
      );
    }
    if (error.code === "ER_DUP_ENTRY")
      throw new ApiError(409, "A scheme with that code or name already exists");
    throw new ApiError(
      503,
      "Scheme management is temporarily unavailable",
      "SERVICE_UNAVAILABLE",
    );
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
  const version = await model.findVersion(
    schemeId,
    versionId,
    connection,
    lock,
  );
  if (!version) throw new ApiError(404, "Scheme version not found");
  return version;
}

function listSchemes(query) {
  const pagination = parseSchemeListQuery(query);
  return database(() => model.listSchemes(pagination));
}

function listAssignedCustomers(rawId, query) {
  const schemeId = parseId(rawId, "scheme");
  const pagination = parsePagination(query);
  return database(async () => {
    await requireScheme(schemeId);
    return model.listAssignedCustomers(schemeId, pagination);
  });
}

function listAuditEvents(rawId, query) {
  const schemeId = parseId(rawId, "scheme");
  const pagination = parsePagination(query);
  return database(async () => {
    await requireScheme(schemeId);
    return model.listAuditEvents(schemeId, pagination);
  });
}

function getScheme(rawId) {
  const id = parseId(rawId, "scheme");
  return database(() => requireScheme(id));
}

function schemeState({ code, name, description, status }) {
  return { code, name, description, status };
}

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

// Read the template under the same transaction as the new scheme.
async function copyDefaultPricing(connection, schemeId, actor) {
  const defaultId = await requireDefaultScheme(connection);
  const template = await requireScheme(defaultId, connection, true);
  const source = await model.findLatestVersion(defaultId, "published", connection);
  if (template.status !== 1 || !source)
    throw new ApiError(409, "Publish the active Default Scheme before creating another scheme.", [], "SCHEME_TEMPLATE_REQUIRED");

  const domains = await model.listPublicationDomains(connection, defaultId, source.id);
  if (domains.length !== 1 || domains.some((row) => row.addMoney))
    throw new ApiError(409, "The Default Scheme has ambiguous or legacy Add Money pricing. Resolve its publication history first.", [], "SCHEME_TEMPLATE_UNSUPPORTED");
  if (!(await model.hasLinkedServices(connection, source.id)))
    throw new ApiError(409, "Configure and publish Default Scheme services first.", [], "SCHEME_TEMPLATE_REQUIRED");

  const initialVersion = await addDraft(connection, schemeId, actor, source.id);
  const count = await model.initializeClonedAvailability(connection, schemeId, initialVersion.id, actor);
  if (!count)
    throw new ApiError(409, "The Default Scheme has no services to copy.", [], "SCHEME_TEMPLATE_REQUIRED");
  return initialVersion;
}

// Preserve historical API workflows for old records. Newly created custom
// schemes inherit their catalogue; the Default Scheme provisions future services.
async function requireManualCatalogueAccess(connection, scheme) {
  if (scheme.isDefault !== 1 && await model.createdFromTemplate(connection, scheme.id))
    throw new ApiError(409, "Services and operators come from the Default Scheme. Configure their pricing instead.", [], "SCHEME_TEMPLATE_CATALOGUE_LOCKED");
}

const creationHash = (...fields) =>
  createHash("sha256").update(JSON.stringify(fields)).digest("hex");

function createScheme(body, actor, key) {
  const input = parseCreate(body);
  if (
    key !== undefined &&
    (!/^[a-zA-Z0-9_-]{8,128}$/.test(key) || input.code !== undefined)
  ) {
    throw new ApiError(
      400,
      "Use a valid Idempotency-Key with automatic scheme codes.",
      "SCHEME_CREATION_KEY_INVALID",
    );
  }
  const fingerprint =
    key === undefined
      ? null
      : creationHash(String(actor), key, input.name, input.description);
  // LEGACY- is already reserved from caller-supplied codes. The hash scopes a retry to its administrator.
  const keyedCode =
    fingerprint &&
    `LEGACY-C${creationHash(String(actor), key).slice(0, 32).toUpperCase()}`;
  return database(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const code =
        input.code ??
        (keyedCode ||
          `LEGACY-C${randomUUID().replaceAll("-", "").toUpperCase()}`);
      try {
        return await model.transaction(async (connection) => {
          const scheme = await model.insertScheme(
            connection,
            { ...input, code },
            actor,
          );
          const after = schemeState(scheme);
          if (fingerprint) after.creationFingerprint = fingerprint;
          await model.appendAudit(connection, {
            schemeId: scheme.id,
            actor,
            action: "SCHEME_CREATED",
            after,
          });
          const initialVersion = await copyDefaultPricing(connection, scheme.id, actor);
          return { ...scheme, initialVersion };
        });
      } catch (error) {
        const unique =
          error.code === "ER_DUP_ENTRY" &&
          /(?:^|[.'\x60])uq_schemes_(name|code)['\x60]$/i.exec(
            error.sqlMessage ?? error.message,
          )?.[1];
        if (!unique) throw error;
        if (keyedCode) {
          // A duplicate INSERT waited for the winning transaction. Read its committed audit after rollback.
          const existing = await model.findSchemeCreation(code);
          if (existing) {
            const { creationFingerprint, ...scheme } = existing;
            if (
              creationFingerprint !== fingerprint ||
              String(scheme.createdBy) !== String(actor)
            ) {
              throw new ApiError(
                409,
                "This creation request is already associated with a different scheme or form.",
                "SCHEME_CREATION_KEY_CONFLICT",
              );
            }
            const initialVersion = await model.findInitialVersion(scheme.id);
            if (!initialVersion)
              throw new ApiError(
                503,
                "The scheme exists but its initial version could not be verified.",
                "SERVICE_UNAVAILABLE",
              );
            return { ...scheme, initialVersion };
          }
        }
        if (unique === "name" && !input.code) {
          const message = "A scheme with this name already exists.";
          throw new ApiError(
            409,
            message,
            [{ field: "name", message }],
            "SCHEME_NAME_EXISTS",
          );
        }
        if (input.code || keyedCode) throw error;
      }
    }
    throw new ApiError(
      503,
      "A unique scheme code could not be allocated. Try again.",
      "SERVICE_UNAVAILABLE",
    );
  });
}

function updateScheme(rawId, body, actor) {
  const id = parseId(rawId, "scheme");
  const input = parseUpdate(body);
  return write(async (connection) => {
    const current = await requireScheme(id, connection, true);
    const next = { ...schemeState(current), ...input };
    if (current.name === next.name && current.description === next.description)
      return current;
    const updated = await model.updateScheme(connection, id, next, actor);
    await model.appendAudit(connection, {
      schemeId: id,
      actor,
      action: "SCHEME_METADATA_UPDATED",
      before: schemeState(current),
      after: schemeState(updated),
    });
    return updated;
  });
}

function setSchemeStatus(rawId, actor, body, status) {
  const id = parseId(rawId, "scheme");
  validateEmptyAction(body);
  return write(async (connection) => {
    const defaultId = await requireDefaultScheme(connection, {
      exclusive: true,
    });
    const current = await requireScheme(id, connection, true);
    if (status === 0 && id === defaultId)
      throw new ApiError(
        409,
        "Replace the default scheme before deactivating it",
      );
    if (current.status === status) return current;
    if (status === 1 && await model.createdFromTemplate(connection, id) &&
        !(await model.findLatestVersion(id, "published", connection)))
      throw new ApiError(409, "Publish this scheme's pricing before activating it.", [], "SCHEME_PRICING_REQUIRED");
    const updated = await model.updateSchemeStatus(
      connection,
      id,
      status,
      actor,
    );
    await model.appendAudit(connection, {
      schemeId: id,
      actor,
      action: status === 1 ? "SCHEME_ACTIVATED" : "SCHEME_DEACTIVATED",
      before: { status: current.status },
      after: { status: updated.status },
    });
    return updated;
  });
}

function replaceDefault(rawId, actor, body) {
  const id = parseId(rawId, "scheme");
  validateEmptyAction(body);
  return write(async (connection) => {
    const previousId = await requireDefaultScheme(connection, {
      exclusive: true,
    });
    const candidate = await requireScheme(id, connection, true);
    if (candidate.status !== 1)
      throw new ApiError(409, "Only an active scheme can become the default");
    if (id === previousId) return candidate;
    await model.updateDefault(connection, id);
    await model.appendAudit(connection, {
      schemeId: id,
      actor,
      action: "DEFAULT_SCHEME_REPLACED",
      before: { schemeId: previousId },
      after: { schemeId: id },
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
    if (!(await model.findCustomer(customerId)))
      throw new ApiError(404, "Customer not found");
    return model.listAssignmentHistory(customerId, pagination);
  });
}

function assignCustomers(body, actor, customerId) {
  const { schemeId, customerIds } = parseAssignment(body, customerId);
  return write(async (connection) => {
    const scheme = await model.findAssignmentTarget(connection, schemeId);
    if (!scheme) throw new ApiError(404, "Scheme not found");
    if (scheme.status !== 1)
      throw new ApiError(409, "Only active schemes can be assigned");
    const customers = await model.lockCustomers(connection, customerIds);
    if (customers.length !== customerIds.length)
      throw new ApiError(404, "One or more customers were not found");
    if (customers.some(({ status }) => status !== "active")) {
      throw new ApiError(
        409,
        "All selected customers must have active accounts",
      );
    }

    const changed = customers.filter(
      (customer) => customer.schemeId !== schemeId,
    );
    if (changed.length) {
      await model.saveAssignments(connection, changed, schemeId, actor);
      await model.appendAudit(connection, {
        schemeId,
        actor,
        action:
          customerId === undefined
            ? "CUSTOMER_SCHEMES_ASSIGNED"
            : "CUSTOMER_SCHEME_ASSIGNED",
        after: { customerIds: changed.map(({ id }) => id), schemeId },
      });
    }

    if (customerId !== undefined) {
      const resolution = await resolveCustomerScheme(
        customerIds[0],
        connection,
      );
      return { ...resolution, changed: changed.length === 1 };
    }
    return {
      schemeId,
      requestedCount: customers.length,
      changedCount: changed.length,
    };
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
  const sourceVersionId =
    rawSourceVersionId === undefined
      ? null
      : parseId(rawSourceVersionId, "version");
  validateEmptyAction(body);
  return write(async (connection) => {
    const scheme = await requireScheme(schemeId, connection, true);
    await requireManualCatalogueAccess(connection, scheme);
    if (sourceVersionId)
      await requireVersion(schemeId, sourceVersionId, connection, true);
    return addDraft(connection, schemeId, actor, sourceVersionId);
  });
}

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

function publishVersion(rawId, rawVersionId, actor, body) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  const reviewed =
    body && Object.keys(body).length === 1 && validRevision(body.reviewToken);
  if (!reviewed) validateEmptyAction(body);
  return write(async (connection) => {
    await requireScheme(schemeId, connection, true);
    const version = await requireVersion(schemeId, versionId, connection, true);
    if (version.status !== "draft") {
      if (
        reviewed &&
        (await model.findPublicationReceipt(
          connection,
          schemeId,
          versionId,
          body.reviewToken,
        ))
      )
        return version;
      if (version.status === "published" && reviewed) {
        const domains = await model.listPublicationDomains(
          connection,
          schemeId,
          versionId,
        );
        const review = await readPublicationReview(
          connection,
          schemeId,
          version,
          domains,
        );
        if (!review.token || review.token !== body.reviewToken)
          throw new ApiError(
            409,
            review.blocker ?? "Review the latest published configuration.",
            "SCHEME_REVIEW_STALE",
          );
        const rows = await validatePricingPublication(
          connection,
          schemeId,
          versionId,
        );
        const operatorWarnings = await synchronizePublishedOperators(
          connection,
          rows,
          actor,
          true,
        );
        return { ...version, operatorWarnings };
      }
      throw new ApiError(409, "Only a draft scheme version can be published");
    }
    const domains = await model.listPublicationDomains(
      connection,
      schemeId,
      versionId,
    );
    const draft = domains.find((row) => row.status === "draft");
    const publishedDomains = domains.filter(
      (row) => row.status === "published",
    );
    // Add Money keeps effective-dated publications. Operator pricing retires all older
    // publications and its quote resolver requires a single current published version.
    const keptAddMoneyHistory = keepsAddMoneyHistory(draft, domains);
    if (
      !keptAddMoneyHistory &&
      (draft?.addMoney
        ? draft.operatorPricing ||
          publishedDomains.some((row) => row.operatorPricing)
        : publishedDomains.some((row) => row.addMoney))
    ) {
      throw new ApiError(
        409,
        "Add Money and operator pricing cannot share this publication history",
        "SCHEME_PUBLICATION_CONFLICT",
      );
    }
    let reviewToken;
    if (reviewed) {
      const review = await readPublicationReview(
        connection,
        schemeId,
        version,
        domains,
      );
      if (!review.token || review.token !== body.reviewToken) {
        throw new ApiError(
          409,
          review.blocker ??
            "The scheme changed. Review the latest draft before publishing.",
          "SCHEME_REVIEW_STALE",
        );
      }
      if (!draft?.addMoney && !keptAddMoneyHistory)
        return publishPricing(
          connection,
          schemeId,
          versionId,
          actor,
          review.token,
        );
      reviewToken = review.token;
    }
    if (!draft?.addMoney && !keptAddMoneyHistory)
      return publishPricing(connection, schemeId, versionId, actor);

    const overlap =
      draft?.addMoney &&
      (await model.findPublishedAddMoneyOverlap(
        connection,
        schemeId,
        versionId,
      ));
    if (overlap)
      throw new ApiError(
        409,
        `Add Money effective dates overlap for service ${overlap.serviceCode}`,
        [],
        "ADD_MONEY_EFFECTIVE_DATE_CONFLICT",
      );
    if (draft?.transferPricing)
      validateTransferPublication(
        await pricingModel.publicationRows(connection, versionId),
      );
    const published = await model.publishVersion(
      connection,
      schemeId,
      versionId,
      actor,
    );
    if (!published || published.status !== "published")
      throw new ApiError(409, "Scheme version could not be published");
    await model.appendAudit(connection, {
      schemeId,
      versionId,
      actor,
      action: "SCHEME_VERSION_PUBLISHED",
      before: { status: "draft" },
      after: {
        status: published.status,
        publishedAt: published.publishedAt,
        ...(reviewToken ? { reviewToken } : {}),
      },
    });
    return published;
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

function listServices(rawId, rawVersionId, query) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  const pagination = parsePagination(query);
  return database(async () => {
    await requireVersion(schemeId, versionId);
    return model.listServices(versionId, pagination);
  });
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function requireIdentity(schemeId, uuid, connection) {
  if (!UUID.test(uuid)) throw new ApiError(400, "Invalid service UUID");
  const identity = await model.findServiceIdentity(
    schemeId,
    uuid.toLowerCase(),
    connection,
  );
  if (!identity)
    throw new ApiError(404, "Service does not belong to this scheme");
  return identity;
}

async function getCurrentVersions(schemeId, connection) {
  const { selected: draft, published } = await model.findWorkspaceVersions(
    schemeId,
    null,
    connection,
  );
  return {
    draft:
      draft && (!published || draft.versionNumber > published.versionNumber)
        ? draft
        : null,
    published,
  };
}

function listServiceIdentities(rawId, query) {
  const schemeId = parseId(rawId, "scheme");
  const pagination = parsePagination(query);
  return database(async () => {
    const scheme = await requireScheme(schemeId);
    const { draft, published } = await getCurrentVersions(schemeId);
    const page = await model.listServiceIdentities(
      schemeId,
      draft?.id ?? null,
      published?.id ?? null,
      pagination,
    );
    return { ...page, scheme, draft, published };
  });
}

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

function listEligibleServices(rawId, query) {
  const schemeId = parseId(rawId, "scheme");
  const options = parseServiceOptions(query);
  return database(async () => {
    await requireScheme(schemeId);
    const page = await model.listEligibleServices(schemeId, options);
    if (!options.catalogue) return page;
    const codes = [
      ...new Set(
        page.items
          .map(({ serviceCode }) => verifiedGatewayCode(serviceCode))
          .filter(Boolean),
      ),
    ];
    const gateways = new Map(
      (await model.listPaymentGateways(codes)).map((gateway) => [
        gateway.code,
        gateway,
      ]),
    );
    return {
      ...page,
      items: page.items.map((item) => {
        const integration = serviceIntegration(
          item.serviceCode,
          gateways.get(verifiedGatewayCode(item.serviceCode)),
        );
        const canPrepareCatalogue =
          item.catalogueStatus === 0 &&
          integration.gatewayCode === "SILVER_PG_1" &&
          integration.pricingPreparationAllowed === true;
        const canAssign =
          !item.assignedUuid &&
          (item.catalogueStatus === 1 || canPrepareCatalogue) &&
          hasRegisteredIntegration(integration);
        return {
          ...item,
          integration,
          canAssign,
          ...(canPrepareCatalogue ? { canPrepareCatalogue: true } : {}),
        };
      }),
    };
  });
}

async function readServiceIntegration(serviceCode, connection) {
  const code = verifiedGatewayCode(serviceCode);
  const gateway =
    code &&
    (connection
      ? await model.findPaymentGateway(connection, code)
      : (await model.listPaymentGateways([code]))[0]);
  return serviceIntegration(serviceCode, gateway);
}

async function ensureWorkingDraft(connection, schemeId, actor, serviceCode) {
  const { draft, published } = await getCurrentVersions(schemeId, connection);
  return (
    draft ??
    addDraft(connection, schemeId, actor, published?.id, {
      copyAddMoney: serviceCode !== DMT,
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

function addSchemeService(rawId, body, actor) {
  const schemeId = parseId(rawId, "scheme");
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    !Object.hasOwn(body, "serviceId") ||
    Object.keys(body).length !== 1
  ) {
    throw new ApiError(400, "Select a catalogue service");
  }
  const serviceId = parseId(body.serviceId, "service");
  return write(async (connection) => {
    const scheme = await requireScheme(schemeId, connection, true);
    await requireManualCatalogueAccess(connection, scheme);
    const existing = await model.findServiceIdentity(
      schemeId,
      serviceId,
      connection,
      false,
    );
    const master = await model.findMasterService(connection, serviceId, true);
    if (existing && master?.code !== "Silver 1") return existing;
    if (!master) throw new ApiError(404, "Master service not found");
    const integration = await readServiceIntegration(master.code, connection);
    const prepareCatalogue =
      master.status === 0 &&
      integration.gatewayCode === "SILVER_PG_1" &&
      integration.pricingPreparationAllowed === true;
    if (master.status !== 1 && !prepareCatalogue)
      throw new ApiError(409, "Master service is inactive");
    if (!hasRegisteredIntegration(integration)) {
      throw new ApiError(
        409,
        "This service has no verified registered integration",
        "SERVICE_INTEGRATION_UNVERIFIED",
      );
    }
    if (prepareCatalogue)
      await model.prepareSilver1Catalogue(connection, serviceId);
    const added =
      integration.gatewayCode === "SILVER_PG_1"
        ? await pricingModel.prepareStandardPayinMappings(connection, serviceId)
        : [];
    if (existing && !added.length && !prepareCatalogue) return existing;
    const identity =
      existing ??
      (await model.ensureServiceIdentity(
        connection,
        schemeId,
        serviceId,
        actor,
      ));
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
      "SCHEME_SERVICE_ADDED",
    );
    if (added.length || prepareCatalogue)
      await model.appendAudit(connection, {
        schemeId,
        versionId: version.id,
        actor,
        action: "SERVICE_OPERATOR_LINKED",
        after: {
          serviceId,
          stagedOperators: added,
          cataloguePrepared: prepareCatalogue,
          preparationOnly: true,
        },
      });
    return identity;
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
  const visibleOperators =
    identity.serviceCode === DMT
      ? operators
          .filter(({ code }) => dmtOperatorBasis(code))
          .map((operator) => ({
            ...operator,
            pricingBasis: dmtOperatorBasis(operator.code),
          }))
      : operators;
  const revision = revisionFor(
    identity.uuid,
    version?.id ?? null,
    version?.status ?? null,
    status,
    visibleOperators,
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

function addSchemeServiceOperator(rawId, uuid, body, actor) {
  const schemeId = parseId(rawId, "scheme");
  const name =
    typeof body?.name === "string" &&
    Object.keys(body).length === 1 &&
    body.name.length <= 256
      ? body.name.normalize("NFKC").replace(/\s+/gu, " ").trim()
      : "";
  if (!name || [...name].length > 64 || /\p{C}/u.test(name)) {
    throw new ApiError(400, "Enter an operator name with 1 to 64 characters.");
  }
  return write(async (connection) => {
    const scheme = await requireScheme(schemeId, connection, true);
    await requireManualCatalogueAccess(connection, scheme);
    const identity = await requireIdentity(schemeId, uuid, connection);
    if (identity.serviceCode === "ADD_MONEY")
      throw new ApiError(409, "Add Money uses separate configuration.");
    if (identity.serviceCode === DMT)
      throw new ApiError(409, "DMT uses the four existing operators.");
    // The master service row serializes catalogue changes across schemes sharing the service.
    const master = await model.findMasterService(
      connection,
      identity.serviceId,
      true,
    );
    if (master?.status !== 1)
      throw new ApiError(409, "The master catalogue service is inactive.");
    const [existing, ambiguous] = await pricingModel.findOperatorsByName(
      connection,
      name,
    );
    if (ambiguous)
      throw new ApiError(409, "Multiple catalogue operators have this name.");
    const operator =
      existing ??
      (await pricingModel.ensureConfigurationOperator(connection, name));
    if (!operator)
      throw new ApiError(
        409,
        "This name conflicts with another catalogue operator.",
      );
    const profile = getPayinGateway(verifiedGatewayCode(identity.serviceCode));
    const confirmed = Boolean(
      profile &&
      profile.service === identity.serviceCode &&
      isConfirmedPg5Operator(operator.code, payinPolicyEnv(profile.code)),
    );
    if (
      operator.status !== 1 &&
      !operator.code.startsWith(CONFIGURATION_OPERATOR_PREFIX)
    ) {
      throw new ApiError(
        409,
        "This operator is inactive in the master catalogue.",
      );
    }
    const linked = await pricingModel.addInactiveMapping(
      connection,
      identity.serviceId,
      operator.id,
    );
    const approved = confirmed
      ? await pricingModel.approvePg5Mapping(
          connection,
          identity.serviceId,
          operator.id,
        )
      : false;
    if (approved === null)
      throw new ApiError(409, "This operator is not a payment method.");
    const added = linked || approved;
    if (added)
      await model.appendAudit(connection, {
        schemeId,
        actor,
        action: confirmed
          ? "SERVICE_OPERATOR_APPROVED"
          : "SERVICE_OPERATOR_LINKED",
        after: {
          serviceId: identity.serviceId,
          operatorId: operator.id,
          status: confirmed ? 1 : 0,
        },
      });
    return {
      uuid: identity.uuid,
      serviceId: identity.serviceId,
      operatorId: operator.id,
      operatorCode: operator.code,
      added,
      approved: confirmed,
    };
  });
}

function savePricingWorkspace(rawId, uuid, body, actor) {
  const schemeId = parseId(rawId, "scheme");
  const input = parseWorkspaceSave(body);
  return write(async (connection) => {
    const scheme = await requireScheme(schemeId, connection, true);
    const identity = await requireIdentity(schemeId, uuid, connection);
    if (identity.serviceCode === "ADD_MONEY")
      throw new ApiError(409, "Add Money uses separate configuration.");
    if (input.status !== undefined && scheme.isDefault !== 1 &&
        await model.createdFromTemplate(connection, schemeId))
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
    if (identity.serviceCode !== DMT && domains.some((row) => row.addMoney)) {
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
            { copyAddMoney: identity.serviceCode !== DMT },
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
  approved.forEach(({ pricing }) => parsePricing(pricing));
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
    if (!current) await requireManualCatalogueAccess(
      connection, await requireScheme(schemeId, connection),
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
    await requireVersion(schemeId, versionId);
    const service = await model.findLinkedService(versionId, serviceId);
    if (!service)
      throw new ApiError(404, "Service is not linked to this version");
    return pricingModel.listOperators(versionId, serviceId);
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
    if (operator.approved !== 1)
      throw new ApiError(409, "This operator mapping is inactive");
    if (operator.serviceCode === DMT)
      validateDmtOperator(operator.code, pricing);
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

async function validatePricingPublication(connection, schemeId, versionId) {
  const rows = await pricingModel.publicationRows(connection, versionId);
  validateTransferPublication(rows);
  // Pricing can be published while all services are OFF. Availability is
  // independent, and activation always rechecks the required published prices.
  if (!rows.length) {
    if (!(await model.hasLinkedServices(connection, versionId)))
      throw new ApiError(409, "This scheme has no linked services to publish.");
    const published = await model.findLatestVersion(schemeId, "published", connection);
    if (!published) {
      const configured = (await pricingModel.versionConfiguration(connection, versionId))
        .filter((row) => row.operatorId && row.charge != null);
      if (!configured.length)
        throw new ApiError(409, "Configure service pricing before publishing.");
      for (const { charge, cashback, commission, instantCharge, coinsMultiplier } of configured)
        parseActivePricing({ charge, cashback, commission, instantCharge, coinsMultiplier });
    }
  }
  const unconfigured = new Map(
    rows
      .filter((row) => row.serviceCode !== DMT)
      .map(({ serviceId, serviceName }) => [serviceId, serviceName]),
  );
  const pg1Group = standardPayinGroups(rows).find(
    (group) => group.code === "SILVER_PG_1",
  );
  // New Silver 1 catalogue may be staged while explicitly disabled at both layers.
  if (
    pg1Group &&
    (await readServiceIntegration("Silver 1", connection))
      .pricingPreparationAllowed
  )
    unconfigured.delete(pg1Group.serviceId);
  for (const row of rows) {
    if (row.approved !== 1 || row.serviceCode === DMT) continue;
    unconfigured.delete(row.serviceId);
    try {
      parsePricing({
        charge: row.charge,
        cashback: row.cashback,
        commission: row.commission,
        instantCharge: row.instantCharge,
        coinsMultiplier: row.coinsMultiplier,
      });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      throw new ApiError(
        409,
        `Configure valid operator pricing for ${row.serviceName} / ${row.operatorCode}`,
      );
    }
  }
  if (unconfigured.size) {
    throw new ApiError(
      409,
      `${unconfigured.values().next().value} has no approved operator mappings`,
    );
  }
  const standardGroups = standardPayinGroups(rows);
  for (const group of standardGroups) {
    for (const row of group.standard) {
      try {
        const pricing = parseActivePricing({
          charge: row.charge,
          cashback: row.cashback,
          commission: row.commission,
          instantCharge: row.instantCharge,
          coinsMultiplier: row.coinsMultiplier,
        });
        if (pricing.cashback.type !== "disabled")
          throw new ApiError(400, "Monetary cashback is not supported");
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        throw new ApiError(
          409,
          `Configure valid operator pricing for ${row.serviceName} / ${row.operatorCode}`,
        );
      }
    }
  }
  for (const gatewayCode of gatewayCodes) {
    // The payment repository continues to verify the active runtime methods.
    if (standardGroups.some((group) => group.code === gatewayCode)) continue;
    const profile = getPayinGateway(gatewayCode);
    const methods = rows.filter(
      (row) => row.serviceCode === profile.service && row.approved === 1,
    );
    if (!methods.length) continue;
    if (gatewayCode === "PREMIUM_PG_3" || gatewayCode === "SILVER_PG_1") {
      const integration = await readServiceIntegration(
        profile.service,
        connection,
      );
      if (integration.pricingPreparationAllowed) continue;
    }
    let policy;
    try {
      policy = readGatewayCheckoutPolicy(
        gatewayCode,
        process.env,
        payinPolicyEnv(gatewayCode),
      );
    } catch {
      throw new ApiError(
        409,
        "Confirm the " +
          profile.service +
          " payment method configuration before publication",
      );
    }
    assertMappedMethods(
      methods.map((row) => ({ operator: { code: row.operatorCode } })),
      policy,
    );
  }
  return rows;
}

function validateTransferPublication(rows) {
  const dmt = rows.filter((row) => row.serviceCode === DMT);
  if (dmt.length)
    requireDmtPricing(
      dmt.map(
        ({
          operatorCode,
          approved,
          charge,
          cashback,
          commission,
          instantCharge,
          coinsMultiplier,
        }) => ({
          code: operatorCode,
          approved: approved === 1,
          pricing: {
            charge,
            cashback,
            commission,
            instantCharge,
            coinsMultiplier,
          },
        }),
      ),
    );
}

function keepsAddMoneyHistory(draft, domains) {
  return (
    draft?.transferPricing &&
    domains.some((row) => row.addMoney) &&
    !domains.some((row) => row.operatorPricing)
  );
}

async function readPublicationReview(connection, schemeId, version, domains) {
  const draft = domains.find((row) => row.status === "draft");
  const addMoneyWithTransfers = keepsAddMoneyHistory(draft, domains);
  if (domains.some((row) => row.addMoney) && !addMoneyWithTransfers) {
    return {
      version,
      blocker:
        "This draft or published history contains Add Money. Use its separate publication workflow.",
      changes: [],
    };
  }
  if (
    !addMoneyWithTransfers &&
    domains.filter((row) => row.status === "published").length > 1
  ) {
    return {
      version,
      blocker: "The previous effective pricing version is ambiguous.",
      changes: [],
    };
  }
  const previous = await model.findLatestVersion(
    schemeId,
    "published",
    connection,
  );
  const before = await pricingModel.versionConfiguration(
    connection,
    previous?.id,
  );
  const after = await pricingModel.versionConfiguration(connection, version.id);
  const changes = comparePricingVersions(before, after);
  const context = { version, previous, changes };
  const cashbackTransitions = legacyCashbackRows(before, after);
  if (cashbackTransitions.length) {
    return {
      ...context,
      cashbackTransitions,
      blocker:
        "Monetary cashback requires an explicit transition decision before publication.",
    };
  }
  let approvedRows;
  try {
    if (addMoneyWithTransfers) {
      const overlap =
        draft.addMoney &&
        (await model.findPublishedAddMoneyOverlap(
          connection,
          schemeId,
          version.id,
        ));
      if (overlap)
        throw new ApiError(
          409,
          `Add Money effective dates overlap for service ${overlap.serviceCode}`,
        );
      approvedRows = await pricingModel.publicationRows(connection, version.id);
      validateTransferPublication(approvedRows);
    } else
      approvedRows = await validatePricingPublication(
        connection,
        schemeId,
        version.id,
      );
  } catch (error) {
    if (!(error instanceof ApiError) || error.statusCode !== 409) throw error;
    return { ...context, blocker: error.message };
  }
  const pendingGroups = await publicationTransitions(connection, approvedRows);
  if (version.status === "published" && !pendingGroups.length) {
    return {
      ...context,
      blocker: "This pricing version is already published.",
    };
  }
  const audit = await model.latestSchemeAudit(connection, schemeId);
  return {
    ...context,
    operatorTransition: pendingGroups.length > 0,
    gatewayActivation: pendingGroups.some((group) => group.activate),
    token: revisionFor(
      schemeId,
      version.id,
      previous?.id ?? null,
      before,
      after,
      approvedRows,
      audit.revision,
      pendingGroups.map(({ code, activate }) => ({ code, activate })),
    ),
  };
}

function legacyCashbackRows(before, after) {
  const affected = new Map();
  for (const [source, rows] of [
    ["published", before],
    ["draft", after],
  ]) {
    for (const {
      serviceId,
      serviceName,
      operatorId,
      operatorName,
      cashback,
    } of rows) {
      if (!hasMonetaryCashback(cashback)) continue;
      const key = `${serviceId}:${operatorId}`;
      if (!affected.has(key))
        affected.set(key, {
          serviceId,
          serviceName,
          operatorId,
          operatorName,
          versions: [],
        });
      affected.get(key).versions.push(source);
    }
  }
  return [...affected.values()];
}

function getPublicationReview(rawId, rawVersionId) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  return write(async (connection) => {
    await requireScheme(schemeId, connection, true);
    const version = await requireVersion(schemeId, versionId, connection, true);
    if (!["draft", "published"].includes(version.status))
      throw new ApiError(409, "Only current pricing can be reviewed.");
    const domains = await model.listPublicationDomains(
      connection,
      schemeId,
      versionId,
    );
    return readPublicationReview(connection, schemeId, version, domains);
  });
}

async function publicationTransitions(connection, rows) {
  const groups = standardPayinGroups(rows);
  for (const group of groups) {
    if (group.code === "SILVER_PG_1") {
      group.activate =
        (await readServiceIntegration("Silver 1", connection))
          .activationReady === true;
    }
  }
  return groups.filter((group) => group.pending || group.activate);
}

async function synchronizePublishedOperators(
  connection,
  rows,
  actor,
  reviewed = false,
) {
  const warnings = [];
  for (const group of await publicationTransitions(connection, rows)) {
    const result = await transitionPayinOperators(connection, group.code, {
      apply: true,
      activateSilver1: reviewed && group.activate === true,
    });
    if (result.blockers.length) {
      warnings.push({
        gatewayCode: group.code,
        message:
          "Prices published. Existing payment methods remain active until the provider and all affected schemes are ready.",
      });
      continue;
    }
    if (result.changed || result.activated) {
      for (const version of result.versions) {
        await model.appendAudit(connection, {
          schemeId: version.schemeId,
          versionId: version.versionId,
          actor,
          action: "SERVICE_OPERATOR_APPROVED",
          before: {
            serviceId: group.serviceId,
            mappings: result.plan.map((row) => ({
              operator: row.operator,
              status: row.current,
            })),
          },
          after: {
            serviceId: group.serviceId,
            mappings: result.plan.map((row) => ({
              operator: row.operator,
              status: row.target,
            })),
            preparationOnly: result.preparation,
            gatewayActivated: result.activated,
          },
        });
      }
    }
  }
  return warnings;
}

async function publishPricing(
  connection,
  schemeId,
  versionId,
  actor,
  reviewToken,
) {
  if (!reviewToken) {
    const previous = await model.findLatestVersion(
      schemeId,
      "published",
      connection,
    );
    const before = await pricingModel.versionConfiguration(
      connection,
      previous?.id,
    );
    const after = await pricingModel.versionConfiguration(
      connection,
      versionId,
    );
    if (legacyCashbackRows(before, after).length) {
      throw new ApiError(
        409,
        "Monetary cashback requires an explicit transition decision before publication.",
        "SCHEME_CASHBACK_TRANSITION_REQUIRED",
      );
    }
  }
  const rows = await validatePricingPublication(
    connection,
    schemeId,
    versionId,
  );
  const retiredVersionIds = await pricingModel.publishVersion(
    connection,
    schemeId,
    versionId,
    actor,
  );
  await model.appendAudit(connection, {
    schemeId,
    versionId,
    actor,
    action: "SCHEME_PRICING_PUBLISHED",
    before: { status: "draft" },
    after: {
      status: "published",
      retiredVersionIds,
      ...(reviewToken ? { reviewToken } : {}),
    },
  });
  const operatorWarnings = await synchronizePublishedOperators(
    connection,
    rows,
    actor,
    Boolean(reviewToken),
  );
  const published = await requireVersion(schemeId, versionId, connection);
  return operatorWarnings.length
    ? { ...published, operatorWarnings }
    : published;
}

export {
  addSchemeServiceOperator,
  getPublicationReview,
  savePricingWorkspace,
  listSchemes,
  getScheme,
  createScheme,
  updateScheme,
  listVersions,
  getVersion,
  createDraft,
  listServices,
  configureService,
  getAddMoneyConfiguration,
  setAddMoneyConfiguration,
  publishVersion,
  calculateAddMoney,
  setSchemeStatus,
  replaceDefault,
  getCustomerResolution,
  listAssignmentOptions,
  listAssignmentHistory,
  assignCustomers,
  listAssignedCustomers,
  listAuditEvents,
  listServiceIdentities,
  setServiceAvailability,
  listEligibleServices,
  addSchemeService,
  getSchemeService,
  prepareServiceDraft,
  listPricingOperators,
  configurePricing,
};
