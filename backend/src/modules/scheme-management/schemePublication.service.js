import ApiError from "../../utils/ApiError.js";
import model from "./schemeManagement.model.js";
import pricingModel from "./schemePricing.model.js";
import { parseId, validateEmptyAction } from "./schemeManagement.validator.js";
import { parsePricing, parseActivePricing } from "./schemePricing.validator.js";
import { readGatewayCheckoutPolicy, assertMappedMethods } from "../payments/shared/checkoutPolicy.js";
import { getPayinGateway, payinPolicyEnv, gatewayCodes } from "../payments/payinGateways.js";
import { transitionPayinOperators, standardPayinGroups } from "./payinOperatorTransition.js";
import { comparePricingVersions, hasMonetaryCashback, revisionFor, validRevision } from "./pricingWorkspace.js";
import { DMT, requireDmtPricing } from "./transferPricing.js";
import { write, requireScheme, requireVersion, readServiceIntegration } from "./schemeManagementContext.js";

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

export { publishVersion, getPublicationReview };
