import ApiError from "../../utils/ApiError.js";
import model from "./schemeManagement.model.js";
import pricingModel from "./schemePricing.model.js";
import { parseId, validateEmptyAction } from "./schemeManagement.validator.js";
import { parsePricing, parseActivePricing } from "./schemePricing.validator.js";
import { readGatewayCheckoutPolicy, assertMappedMethods } from "../payments/payin/checkoutPolicy.js";
import { getPayinGateway, payinPolicyEnv, gatewayCodes } from "../payments/payin/payinGateways.js";
import { standardPayinGroups } from "./payinOperatorTransition.js";
import { comparePricingVersions, hasMonetaryCashback, revisionFor, validRevision } from "./pricingWorkspace.js";
import { BBPS_SERVICE_CODES, requireBbpsPricing } from "../payments/bbps/bbpsPricing.js";
import { DMT, requireDmtPricing } from "./transferPricing.js";
import { PAYIN_OPERATOR_CODES } from "../schemes/serviceCatalogue.js";
import { write, requireIdentity, requireScheme, requireVersion, readServiceIntegration } from "./schemeManagementContext.js";

function publishVersion(rawId, rawVersionId, actor, body) {
  const schemeId = parseId(rawId, "scheme");
  const versionId = parseId(rawVersionId, "version");
  const scoped = body && Object.hasOwn(body, "serviceUuid");
  const reviewed = body && Object.keys(body).length === (scoped ? 2 : 1) &&
    validRevision(body.reviewToken);
  if (!reviewed) validateEmptyAction(body);
  return write(async (connection) => {
    await requireScheme(schemeId, connection, true);
    const version = await requireVersion(schemeId, versionId, connection, true);
    const identity = scoped ? await requireIdentity(schemeId, body.serviceUuid, connection) : null;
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
        identity,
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
          identity?.serviceId,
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

// Commission has no effect on PayTeam pricing. Review the exact rules that
// will be published, leaving historical records intact.
const currentPricing = (row) => ({ ...row, commission: { type: "disabled" } });

async function validatePricingPublication(connection, schemeId, versionId, serviceId = null) {
  const rows = (await pricingModel.publicationRows(connection, versionId, serviceId)).map(currentPricing);
  if (serviceId && !rows.length) throw new ApiError(409, "Service missing from draft.");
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
      for (const row of configured) {
        const { charge, cashback, commission, instantCharge, coinsMultiplier } = currentPricing(row);
        try {
          parseActivePricing({ charge, cashback, commission, instantCharge, coinsMultiplier });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          throw new ApiError(409, `Configure valid pricing for ${row.serviceName} / ${row.operatorName}: ${error.message}`);
        }
      }
    }
  }
  const unconfigured = new Map(
    rows
      .filter((row) => ![DMT, ...BBPS_SERVICE_CODES].includes(row.serviceCode))
      .map(({ serviceId, serviceName }) => [serviceId, serviceName]),
  );
  const standardGroups = standardPayinGroups(rows);
  // A complete standard catalogue is validated below. Old mappings without
  // prices cannot be used for checkout and must not force new legacy pricing.
  const standardServiceIds = new Set(standardGroups.map((group) => group.serviceId));
  for (const serviceId of standardServiceIds) unconfigured.delete(serviceId);
  for (const row of rows) {
    if (row.approved !== 1 || [DMT, ...BBPS_SERVICE_CODES].includes(row.serviceCode)) continue;
    if (standardServiceIds.has(row.serviceId) &&
        !PAYIN_OPERATOR_CODES.includes(row.operatorCode) && row.charge == null) continue;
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
  for (const code of BBPS_SERVICE_CODES) {
    const bbps = rows.filter((row) => row.serviceCode === code);
    if (bbps.length) requireBbpsPricing(bbps.map((row) => ({
      code: row.operatorCode,
      approved: Number(row.approved) === 1,
      pricing: { charge: row.charge, cashback: row.cashback, commission: row.commission,
        instantCharge: row.instantCharge, coinsMultiplier: row.coinsMultiplier },
    })));
  }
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

async function readPublicationReview(connection, schemeId, version, domains, identity = null) {
  if (identity && domains.some(row => row.addMoney))
    throw new ApiError(409, "Use the separate Add Money publication workflow.");
  const selected = rows => identity ? rows.filter(row => row.serviceId === identity.serviceId) : rows;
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
  const before = selected(await pricingModel.versionConfiguration(connection, previous?.id));
  const storedAfter = selected(await pricingModel.versionConfiguration(connection, version.id));
  const after = version.status === "draft" && !addMoneyWithTransfers
    ? storedAfter.map(currentPricing)
    : storedAfter;
  const changes = comparePricingVersions(before, after);
  const context = { version, previous, changes, ...(identity ? { serviceName: identity.name } : {}) };
  if (identity && !changes.length) return { ...context, blocker: "No changes for this service." };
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
        identity?.serviceId,
      );
  } catch (error) {
    if (!(error instanceof ApiError) || error.statusCode !== 409) throw error;
    return { ...context, blocker: error.message };
  }
  const pendingGroups = publicationTransitions(approvedRows);
  if (version.status === "published") {
    return {
      ...context,
      blocker: "This pricing version is already published.",
    };
  }
  const audit = await model.latestSchemeAudit(connection, schemeId);
  return {
    ...context,
    operatorTransition: pendingGroups.length > 0,
    gatewayActivation: false,
    token: revisionFor(
      schemeId, identity?.uuid ?? null,
      version.id,
      previous?.id ?? null,
      before,
      storedAfter,
      after,
      approvedRows,
      audit.revision,
      pendingGroups.map(({ code }) => code),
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

function getPublicationReview(rawId, rawVersionId, uuid) {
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
    const identity = uuid === undefined ? null : await requireIdentity(schemeId, uuid, connection);
    return readPublicationReview(connection, schemeId, version, domains, identity);
  });
}

function publicationTransitions(rows) {
  return standardPayinGroups(rows).filter((group) => group.pending);
}

async function publishPricing(
  connection,
  schemeId,
  versionId,
  actor,
  reviewToken,
  serviceId = null,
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
  await validatePricingPublication(connection, schemeId, versionId, serviceId);
  const latest = await model.findLatestVersion(schemeId, "draft", connection);
  if (latest?.id !== versionId) throw new ApiError(409, "Reload the latest draft.");
  if (serviceId) {
    const previous = await model.findLatestVersion(schemeId, "published", connection);
    const others = async id => (await pricingModel.versionConfiguration(connection, id))
      .filter(row => row.serviceId !== serviceId);
    const pending = comparePricingVersions(await others(previous?.id), await others(versionId));
    const next = pending.length ? await model.insertDraft(connection, schemeId, actor) : null;
    await pricingModel.isolateService(connection, versionId, previous?.id, serviceId, next?.id);
    if (next) await model.appendAudit(connection, {
      schemeId, versionId: next.id, actor, action: "DRAFT_CLONED",
      after: { sourceVersionId: versionId, versionNumber: next.versionNumber, status: "draft" },
    });
  }
  const retiredVersionIds = await pricingModel.publishVersion(
    connection,
    schemeId,
    versionId,
    actor,
    serviceId,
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
      ...(serviceId ? { serviceId } : {}),
      ...(reviewToken ? { reviewToken } : {}),
    },
  });
  // Gateway mappings are shared across schemes and are not pricing edits.
  return requireVersion(schemeId, versionId, connection);
}

export { publishVersion, getPublicationReview };
