import { createHash, randomUUID } from "node:crypto";
import ApiError from "../../utils/ApiError.js";
import model from "./schemeManagement.model.js";
import pricingModel, { CONFIGURATION_OPERATOR_PREFIX } from "./schemePricing.model.js";
import { requireDefaultScheme, resolveCustomerScheme } from "./schemeResolution.js";
import { parseId, parsePagination, parseSchemeListQuery, parseServiceOptions, parseCreate, parseUpdate, validateEmptyAction, parseAssignment } from "./schemeManagement.validator.js";
import { isConfirmedPg5Operator } from "../payments/shared/checkoutPolicy.js";
import { hasRegisteredIntegration, serviceIntegration, verifiedGatewayCode } from "./serviceIntegration.js";
import { getPayinGateway, payinPolicyEnv } from "../payments/payinGateways.js";
import { DMT } from "./transferPricing.js";
import { hasStandardPayinOperators } from "../schemes/serviceCatalogue.js";
import { database, write, requireScheme, requireVersion, requireIdentity, getCurrentVersions, readServiceIntegration, requireManualCatalogueAccess } from "./schemeManagementContext.js";
import { addDraft, ensureWorkingDraft, linkInactive, getSchemeService, savePricingWorkspace, prepareServiceDraft, configureService, listPricingOperators, configurePricing } from "./schemePricing.service.js";
import { setServiceAvailability } from "./schemeAvailability.service.js";
import { publishVersion, getPublicationReview } from "./schemePublication.service.js";
import { getAddMoneyConfiguration, setAddMoneyConfiguration, calculateAddMoney } from "./schemeAddMoney.service.js";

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

function listServices(rawId, rawVersionId, query) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  const pagination = parsePagination(query);
  return database(async () => {
    await requireVersion(schemeId, versionId);
    return model.listServices(versionId, pagination);
  });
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

// Preview and import share the same eligibility rules. Lock the default
// selection, template and target in that order for a consistent import.
function synchronizeServices(rawId, body, actor = null) {
  const schemeId = parseId(rawId, "scheme");
  validateEmptyAction(body);
  return write(async (connection) => {
    const defaultId = await requireDefaultScheme(connection);
    if (schemeId === defaultId) {
      await requireScheme(schemeId, connection, true);
      return { services: [], draftId: null };
    }
    const template = await requireScheme(defaultId, connection, true);
    await requireScheme(schemeId, connection, true);
    const source = await model.findLatestVersion(defaultId, "published", connection);
    if (template.status !== 1 || !source)
      throw new ApiError(409, "Publish the active Default Scheme first.", [], "SCHEME_TEMPLATE_REQUIRED");

    const { draft, published } = await getCurrentVersions(schemeId, connection);
    const sourceDomains = await model.listPublicationDomains(connection, defaultId, source.id);
    const targetDomains = await model.listPublicationDomains(
      connection, schemeId, draft?.id ?? published?.id ?? null,
    );
    if (
      sourceDomains.length !== 1 ||
      sourceDomains.some((row) => row.addMoney) ||
      targetDomains.filter((row) => row.status === "published").length > 1 ||
      targetDomains.some((row) => row.addMoney)
    )
      throw new ApiError(409, "Resolve legacy or ambiguous scheme pricing before syncing services.", [], "SCHEME_TEMPLATE_UNSUPPORTED");

    const services = await model.listMissingTemplateServices(connection, schemeId, source.id);
    if (actor === null || !services.length)
      return { services, draftId: draft?.id ?? null };

    const version = await ensureWorkingDraft(connection, schemeId, actor);
    for (const { serviceId } of services) {
      const identity = await model.ensureServiceIdentity(connection, schemeId, serviceId, actor);
      await linkInactive(connection, schemeId, identity, version, actor, "SCHEME_SERVICE_SYNCED");
      await pricingModel.clonePricing(connection, source.id, version.id, serviceId);
    }
    return { services, draftId: version.id };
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
    if (hasStandardPayinOperators(identity.serviceCode))
      throw new ApiError(409, "This gateway uses only UPI, Visa, RuPay, Mastercard and Corporate.", [], "SCHEME_OPERATOR_UNSUPPORTED");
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
  synchronizeServices,
  setServiceAvailability,
  listEligibleServices,
  addSchemeService,
  getSchemeService,
  prepareServiceDraft,
  listPricingOperators,
  configurePricing,
};
