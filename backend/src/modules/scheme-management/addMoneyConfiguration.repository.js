import pool from "../../config/db.js";
import ApiError from "../../utils/ApiError.js";
import { resolveCustomerScheme } from "./schemeResolution.js";
import model from "./schemeManagement.model.js";
import { paymentGatewayOperationallyAvailable } from "./paymentGatewayAvailability.js";

function createAddMoneyConfigurationRepository(db = pool) {
  async function resolveApplicableConfiguration({
    customerId,
    serviceCode,
    at,
  }) {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [[customer]] = await connection.execute(
        `SELECT status FROM users
        WHERE id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND role_id = 2`,
        [customerId],
      );
      if (!customer)
        throw new ApiError(404, "Customer not found", [], "CUSTOMER_NOT_FOUND");
      if (customer.status !== "active")
        throw new ApiError(
          409,
          "Customer account is not eligible",
          [],
          "CUSTOMER_INACTIVE",
        );
      const resolution = await resolveCustomerScheme(customerId, connection);
      const [rows] = await connection.execute(
        `SELECT CAST(s.id AS CHAR) AS schemeId, s.code AS schemeCode, s.name AS schemeName,
          CAST(v.id AS CHAR) AS schemeVersionId, v.version_number AS schemeVersionNumber, v.status,
          service.code AS serviceCode, service.name AS serviceName, service.status AS catalogueStatus,
          c.id AS configurationId, c.revision, c.enabled, c.effective_from AS effectiveFrom, c.effective_to AS effectiveTo,
          c.currency, c.rounding_mode AS roundingMode, c.gateway_selection AS gatewaySelection
        FROM schemes s
        JOIN scheme_versions v ON v.scheme_id = s.id AND v.status = 'published'
        JOIN scheme_services ss ON ss.scheme_version_id = v.id AND ss.status = 1
        JOIN services service ON service.id = ss.service_id AND service.status = 1 AND service.code = ?
        JOIN scheme_add_money_configurations c ON c.scheme_version_id = v.id AND c.service_code = service.code
        WHERE s.id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND s.status = 1 AND c.enabled = 1
          AND c.effective_from <= ? AND (c.effective_to IS NULL OR c.effective_to > ?)
        ORDER BY c.effective_from DESC, v.version_number DESC`,
        [serviceCode, resolution.effectiveScheme.id, at, at],
      );
      if (!rows.length)
        throw new ApiError(
          503,
          "No enabled Add Money configuration applies to this customer scheme",
          [],
          "ADD_MONEY_CONFIGURATION_UNAVAILABLE",
        );
      if (rows.length > 1)
        throw new ApiError(
          503,
          "More than one Add Money configuration applies; resolve the effective version",
          [],
          "ADD_MONEY_CONFIGURATION_AMBIGUOUS",
        );
      const row = rows[0];
      const stored = await model.findAddMoneyConfiguration(
        row.schemeVersionId,
        serviceCode,
        connection,
      );
      if (!stored)
        throw new ApiError(
          503,
          "Add Money configuration is incomplete",
          [],
          "ADD_MONEY_CONFIGURATION_UNAVAILABLE",
        );
      const codeById = new Map(
        stored.rules.map((rule) => [String(rule.id), rule.code]),
      );
      const result = {
        ...row,
        enabled: row.enabled === 1,
        serviceEnabled: row.catalogueStatus === 1,
        effectiveFrom: toIso(row.effectiveFrom),
        effectiveTo: row.effectiveTo == null ? null : toIso(row.effectiveTo),
        gateways: stored.gateways.map((gateway) => ({
          code: gateway.code,
          classification: gateway.classification,
          eligible: gateway.eligible === 1,
          priority: Number(gateway.priority),
          operationallyAvailable: paymentGatewayOperationallyAvailable(gateway),
        })),
        rules: stored.rules.map((rule) => ({
          code: rule.code,
          gatewayCode: rule.gatewayCode,
          name: rule.name,
          sequence: Number(rule.sequence),
          kind: rule.kind,
          calculationType: rule.calculationType,
          value: rule.value,
          calculationBase: rule.calculationBase,
          baseRuleCode:
            rule.baseRuleId == null
              ? null
              : codeById.get(String(rule.baseRuleId)),
          effect: rule.effect,
        })),
        customerSchemeResolution: resolution,
      };
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback().catch(() => {});
      throw error;
    } finally {
      connection.release();
    }
  }

  return Object.freeze({ resolveApplicableConfiguration });
}

function toIso(value) {
  const raw = String(value);
  const normalized =
    raw.includes("T") || /[+-]\d\d:\d\d$/.test(raw)
      ? raw
      : `${raw.replace(" ", "T")}Z`;
  const date = value instanceof Date ? value : new Date(normalized);
  return date.toISOString();
}

export { createAddMoneyConfigurationRepository };
