import { PAYIN_OPERATOR_CODES } from "../schemes/serviceCatalogue.js";
import {
  getPayinGateway,
  gatewayReady,
  payinPolicyEnv,
} from "../payments/payinGateways.js";
import {
  readGatewayCheckoutPolicy,
  assertMappedMethods,
} from "../payments/shared/checkoutPolicy.js";
import { parseActivePricing } from "./schemePricing.validator.js";
import ApiError from "../../utils/ApiError.js";
import model from "./schemeManagement.model.js";
import {
  pricingPreparationAllowed,
  silver1ActivationReady,
} from "./serviceIntegration.js";

// Caller owns the transaction. Recheck every affected published scheme before
// changing global service mappings. Gateway activation requires a separate
// explicit availability action and confirmed provider configuration.
export async function transitionPayinOperators(
  connection,
  code,
  { apply = false, activateSilver1 = false, candidate = null } = {},
) {
  const profile = getPayinGateway(code);
  if (!profile) throw new ApiError(400, "Unsupported pay-in gateway");
  const [[service]] = await connection.execute(
    "SELECT CAST(id AS CHAR) AS id, status FROM services WHERE code = ? FOR UPDATE",
    [profile.service],
  );
  if (!service || Number(service.status) !== 1)
    throw new ApiError(409, "Master service is missing or inactive");
  const [[gateway]] = await connection.execute(
    "SELECT enabled, endpoint_suffix FROM payment_gateway_configs WHERE gateway_code = ? FOR UPDATE",
    [code],
  );
  if (!gateway || gateway.endpoint_suffix !== profile.endpoint)
    throw new ApiError(409, "Gateway registration mismatch");
  const [mappings] = await connection.execute(
    "SELECT CAST(m.id AS CHAR) AS id, CAST(o.id AS CHAR) AS operatorId, o.code, o.status AS operatorStatus, m.status FROM service_operators m JOIN operators o ON o.id = m.operator_id WHERE m.service_id = ? FOR UPDATE",
    [service.id],
  );
  const selected = PAYIN_OPERATOR_CODES.map((operatorCode) =>
    mappings.find((row) => row.code === operatorCode),
  );
  if (selected.some((row) => !row || Number(row.operatorStatus) !== 1)) {
    throw new ApiError(
      409,
      "All five master operators and service mappings must exist; run preparation first",
    );
  }
  const [versions] = await connection.execute(
    "SELECT CAST(s.id AS CHAR) AS schemeId, s.name AS schemeName, CAST(v.id AS CHAR) AS versionId FROM schemes s JOIN scheme_versions v ON v.scheme_id = s.id AND v.status = 'published' AND v.published_at IS NOT NULL AND v.published_by IS NOT NULL JOIN scheme_services ss ON ss.scheme_version_id = v.id AND ss.service_id = ? LEFT JOIN scheme_service_availability live ON live.scheme_id=s.id AND live.service_id=ss.service_id WHERE s.status = 1 AND (ss.status = 1 OR (live.revision > 0 AND live.status = 1)" + (candidate ? " OR (s.id = ? AND v.id = ?)" : "") + ") ORDER BY s.id FOR UPDATE",
    [service.id, ...(candidate ? [candidate.schemeId, candidate.versionId] : [])],
  );
  const blockers = [];
  if (candidate && !versions.some((row) => row.schemeId === String(candidate.schemeId) && row.versionId === String(candidate.versionId)))
    blockers.push("The requested scheme has no eligible published pricing for this service");
  if (!versions.length)
    blockers.push(
      "No active scheme has this service enabled in a published version",
    );
  if (new Set(versions.map((row) => row.schemeId)).size !== versions.length)
    blockers.push("Multiple published versions detected for a scheme");
  const report = [];
  for (const version of versions) {
    const [prices] = await connection.execute(
      "SELECT CAST(operator_id AS CHAR) AS operatorId, charge, cashback, commission, instant_charge AS instantCharge, coins_multiplier AS coinsMultiplier FROM scheme_operator_pricing WHERE scheme_version_id = ? AND service_id = ? FOR UPDATE",
      [version.versionId, service.id],
    );
    for (const operator of selected) {
      const row = prices.find(
        (price) => price.operatorId === operator.operatorId,
      );
      let valid = false;
      try {
        if (row) {
          const { operatorId, ...rules } = row;
          // Old commission data has no effect on checkout calculations.
          const pricing = parseActivePricing({ ...rules, commission: { type: "disabled" } });
          valid = pricing.cashback.type === "disabled";
        }
      } catch {
        /* invalid or missing pricing */
      }
      report.push({
        scheme: version.schemeName,
        version: version.versionId,
        operator: operator.code,
        publishedPricing: valid ? "valid" : "missing/invalid",
        mapping: Number(operator.status) === 1 ? "active" : "staged",
      });
      if (!valid)
        blockers.push(
          version.schemeName +
            " / " +
            operator.code +
            ": publish valid pricing",
        );
    }
  }
  // Staged mappings do not activate checkout or permit wallet credit.
  const activating =
    activateSilver1 &&
    code === "SILVER_PG_1" &&
    silver1ActivationReady(gateway.enabled);
  const preparation =
    !activating && pricingPreparationAllowed(code, gateway.enabled);
  if (!preparation) {
    if ((!activating && Number(gateway.enabled) !== 1) || !gatewayReady(code))
      blockers.push(
        "Gateway runtime is not ready; verify its existing provider configuration",
      );
    try {
      const policy = readGatewayCheckoutPolicy(
        code,
        process.env,
        payinPolicyEnv(code),
      );
      if (policy.uniformOperatorCodes)
        throw new Error("Uniform pricing is not allowed for this transition");
      assertMappedMethods(
        selected.map((row) => ({ operator: { code: row.code } })),
        policy,
      );
    } catch {
      blockers.push(
        "Confirmed provider mode map must cover exactly UPI, VISA, RUPAY, MASTERCARD and CORPORATE; do not guess provider values",
      );
    }
  }
  const plan = mappings.map((row) => ({
    operator: row.code,
    current: Number(row.status),
    target: PAYIN_OPERATOR_CODES.includes(row.code) ? 1 : 0,
  }));
  const changed = plan.some((row) => row.current !== row.target);
  if (!blockers.length && apply && changed) {
    // Scope every update to this service. Never update the global operator status
    // or delete a mapping, a scheme price, or any historical payment.
    for (const row of mappings) {
      const index = PAYIN_OPERATOR_CODES.indexOf(row.code);
      if (index === -1) {
        await connection.execute(
          "UPDATE service_operators SET status = 0 WHERE service_id = ? AND id = ?",
          [service.id, row.id],
        );
      } else {
        await connection.execute(
          "UPDATE service_operators SET status = 1, display_order = ? WHERE service_id = ? AND id = ?",
          [index + 1, service.id, row.id],
        );
      }
    }
  }
  if (activating && apply && !blockers.length) {
    const [result] = await connection.execute(
      "UPDATE payment_gateway_configs SET enabled = 1 WHERE gateway_code = ? AND endpoint_suffix = ? AND enabled = 0",
      [code, profile.endpoint],
    );
    if (result.affectedRows !== 1)
      throw new ApiError(
        409,
        "Gateway configuration changed during activation",
      );
  }
  return {
    gatewayCode: code,
    preparation,
    blockers,
    report,
    plan,
    versions,
    activated: Boolean(activating && apply && !blockers.length),
    changed: Boolean(apply && !blockers.length && changed),
  };
}

// The standard catalogue is independent of provider runtime configuration.
export function standardPayinGroups(rows) {
  const groups = [];
  for (const code of [
    "SILVER_PG_1",
    "SILVER_PG_2",
    "SILVER_PG_3",
    "SILVER_PG_5",
    "PREMIUM_PG_3",
  ]) {
    const profile = getPayinGateway(code);
    const all = rows.filter((row) => row.serviceCode === profile.service);
    const standard = PAYIN_OPERATOR_CODES.map((operatorCode) =>
      all.find((row) => row.operatorCode === operatorCode),
    );
    if (standard.some((row) => !row)) continue;
    groups.push({
      code,
      serviceId: standard[0].serviceId,
      standard,
      pending:
        standard.some((row) => Number(row.approved) !== 1) ||
        all.some(
          (row) =>
            Number(row.approved) === 1 &&
            !PAYIN_OPERATOR_CODES.includes(row.operatorCode),
        ),
    });
  }
  return groups;
}

// Preserve a single audit path for publication and explicit activation.
export async function recordOperatorTransition(connection, result, serviceId, actor) {
  if (!result.changed && !result.activated) return;
  for (const version of result.versions) {
    await model.appendAudit(connection, {
      schemeId: version.schemeId,
      versionId: version.versionId,
      actor,
      action: "SERVICE_OPERATOR_APPROVED",
      before: { serviceId, mappings: result.plan.map((row) => ({ operator: row.operator, status: row.current })) },
      after: {
        serviceId,
        mappings: result.plan.map((row) => ({ operator: row.operator, status: row.target })),
        preparationOnly: result.preparation,
        gatewayActivated: result.activated,
      },
    });
  }
}
