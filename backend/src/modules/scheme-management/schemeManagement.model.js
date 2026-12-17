import { randomUUID } from "node:crypto";
import pool from "../../config/db.js";
import { directServices, payinProfiles } from "./serviceRegistry.js";

const ID = "CAST(CAST(? AS CHAR) AS UNSIGNED)";
const SCHEME_FIELDS = `
    CAST(id AS CHAR) AS id, code, name, description, status,
  EXISTS(SELECT 1 FROM scheme_default WHERE singleton_id = 1 AND scheme_id = schemes.id) AS isDefault,
    CAST(created_by AS CHAR) AS createdBy, CAST(updated_by AS CHAR) AS updatedBy,
    created_at AS createdAt, updated_at AS updatedAt
  `;
const VERSION_FIELDS = `
  CAST(id AS CHAR) AS id, CAST(scheme_id AS CHAR) AS schemeId, version_number AS versionNumber, status,
  CAST(created_by AS CHAR) AS createdBy, CAST(published_by AS CHAR) AS publishedBy,
  published_at AS publishedAt, created_at AS createdAt, updated_at AS updatedAt
`;
const SERVICE_FIELDS = `
  CAST(link.id AS CHAR) AS id, CAST(link.service_id AS CHAR) AS serviceId,
  service.code, service.name, service.status AS catalogueStatus, link.status,
  link.created_at AS createdAt, link.updated_at AS updatedAt
`;
const SERVICE_FROM = `
  FROM scheme_services AS link JOIN services AS service ON service.id = link.service_id
  WHERE link.scheme_version_id = ${ID}
`;

async function first(connection, sql, params) {
  const [[row]] = await connection.execute(sql, params);
  return row ?? null;
}

async function list(fields, from, params, order, { limit, offset }) {
  const { total } = await first(
    pool,
    `SELECT COUNT(*) AS total ${from}`,
    params,
  );
  const [items] = await pool.execute(
    `SELECT ${fields} ${from} ORDER BY ${order} LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  return { items, pagination: { limit, offset, total: Number(total) } };
}

function listSchemes({ search, status, ...pagination }) {
  const conditions = [];
  const params = [];
  if (search) {
    conditions.push(
      "(LOCATE(?, schemes.name) > 0 OR CAST(schemes.id AS CHAR) = ?)",
    );
    params.push(search, search);
  }
  if (status !== "all") {
    conditions.push("schemes.status = ?");
    params.push(status === "active" ? 1 : 0);
  }
  const where = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
  return list(
    SCHEME_FIELDS,
    `FROM schemes${where}`,
    params,
    "schemes.id ASC",
    pagination,
  );
}

function listAssignmentOptions(pagination) {
  return list(
    SCHEME_FIELDS,
    `FROM schemes WHERE status = 1 AND (EXISTS (SELECT 1 FROM scheme_versions v WHERE v.scheme_id=schemes.id AND v.status='published')
      OR NOT EXISTS (SELECT 1 FROM scheme_versions v JOIN scheme_audit_events a ON a.scheme_version_id=v.id AND a.scheme_id=v.scheme_id
        WHERE v.scheme_id=schemes.id AND v.version_number=1 AND a.action='DRAFT_CLONED'))`,
    [],
    "schemes.id ASC",
    pagination,
  );
}

function findAssignmentTarget(connection, schemeId) {
  return first(
    connection,
    `SELECT status FROM schemes WHERE id = ${ID} FOR SHARE`,
    [schemeId],
  );
}

function findCustomer(id) {
  return first(
    pool,
    `SELECT 1 AS found FROM users WHERE id = ${ID} AND role_id = 2`,
    [id],
  );
}

async function lockCustomers(connection, customerIds) {
  const [rows] = await connection.execute(
    `
    SELECT CAST(u.id AS CHAR) AS id, CAST(u.scheme_id AS CHAR) AS schemeId, u.status
    FROM users AS u WHERE u.id IN (${customerIds.map(() => ID).join(", ")}) AND u.role_id = 2
    ORDER BY u.id FOR UPDATE
  `,
    customerIds,
  );
  return rows;
}

async function saveAssignments(connection, customers, schemeId, actor) {
  const ids = customers.map(({ id }) => id);
  const [result] = await connection.execute(
    `
    UPDATE users SET scheme_id = ${ID} WHERE id IN (${ids.map(() => ID).join(", ")})
  `,
    [schemeId, ...ids],
  );
  if (result.affectedRows !== ids.length)
    throw new Error("Scheme assignment row count changed");
  await connection.execute(
    `
    INSERT INTO scheme_assignment_history (customer_id, previous_scheme_id, new_scheme_id, administrator_id)
    VALUES ${ids.map(() => `(${ID}, ${ID}, ${ID}, ${ID})`).join(", ")}
  `,
    customers.flatMap((customer) => [
      customer.id,
      customer.schemeId,
      schemeId,
      actor,
    ]),
  );
}

async function listAssignmentHistory(customerId, pagination) {
  const page = await list(
    `
    CAST(id AS CHAR) AS id, CAST(previous_scheme_id AS CHAR) AS previousSchemeId,
    CAST(new_scheme_id AS CHAR) AS newSchemeId, CAST(administrator_id AS CHAR) AS administratorId,
    UNIX_TIMESTAMP(created_at) AS createdAt
  `,
    `FROM scheme_assignment_history WHERE customer_id = ${ID}`,
    [customerId],
    "scheme_assignment_history.id DESC",
    pagination,
  );
  return {
    ...page,
    items: page.items.map((item) => ({
      ...item,
      createdAt: new Date(Number(item.createdAt) * 1000).toISOString(),
    })),
  };
}

function listVersions(schemeId, pagination) {
  return list(
    VERSION_FIELDS,
    `FROM scheme_versions WHERE scheme_id = ${ID}`,
    [schemeId],
    "version_number DESC",
    pagination,
  );
}

function listServices(versionId, pagination) {
  return list(
    `${SERVICE_FIELDS},
    (SELECT COUNT(*) FROM service_operators AS mapping JOIN operators AS op ON op.id = mapping.operator_id
      WHERE mapping.service_id = link.service_id AND mapping.status = 1 AND op.status = 1) AS operatorCount,
    (SELECT COUNT(*) FROM scheme_operator_pricing AS pricing JOIN service_operators AS mapping
      ON mapping.service_id = pricing.service_id AND mapping.operator_id = pricing.operator_id
      JOIN operators AS op ON op.id = pricing.operator_id
      WHERE pricing.scheme_version_id = link.scheme_version_id AND pricing.service_id = link.service_id
        AND mapping.status = 1 AND op.status = 1) AS configuredOperatorCount`,
    SERVICE_FROM,
    [versionId],
    "service.display_order ASC, link.service_id ASC",
    pagination,
  );
}

function listAssignedCustomers(schemeId, pagination) {
  return list(
    `
    CAST(u.id AS CHAR) AS id, u.name, u.email, u.mobile, u.status,
    CASE WHEN assigned.status = 1 THEN assigned.name ELSE fallback.name END AS effectiveSchemeName,
    CASE WHEN assigned.status = 1 THEN 'assigned' ELSE 'default' END AS resolutionSource
  `,
    `FROM users AS u
    JOIN schemes AS assigned ON assigned.id = u.scheme_id
    JOIN scheme_default AS defaults ON defaults.singleton_id = 1
    JOIN schemes AS fallback ON fallback.id = defaults.scheme_id
    WHERE u.role_id = 2 AND u.scheme_id = ${ID}`,
    [schemeId],
    "u.id ASC",
    pagination,
  );
}

function listAuditEvents(schemeId, pagination) {
  return list(
    `
    CAST(audit_event.id AS CHAR) AS id, CAST(audit_event.scheme_id AS CHAR) AS schemeId,
    CAST(audit_event.scheme_version_id AS CHAR) AS versionId,
    CAST(audit_event.administrator_id AS CHAR) AS administratorId, administrator.name AS administratorName,
    audit_event.action, audit_event.previous_state AS previousState, audit_event.new_state AS newState,
    UNIX_TIMESTAMP(audit_event.created_at) AS createdAt
  `,
    `FROM scheme_audit_events AS audit_event
    JOIN users AS administrator ON administrator.id = audit_event.administrator_id
    WHERE audit_event.scheme_id = ${ID}`,
    [schemeId],
    "audit_event.id DESC",
    pagination,
  );
}

async function findAddMoneyConfiguration(
  schemeVersionId,
  serviceCode,
  connection = pool,
) {
  const row = await first(
    connection,
    `SELECT CAST(id AS CHAR) AS id, CAST(scheme_version_id AS CHAR) AS schemeVersionId,
      service_code AS serviceCode, revision, enabled, effective_from AS effectiveFrom, effective_to AS effectiveTo,
      currency, rounding_mode AS roundingMode, gateway_selection AS gatewaySelection
    FROM scheme_add_money_configurations WHERE scheme_version_id = ${ID} AND service_code = ?`,
    [schemeVersionId, serviceCode],
  );
  if (!row) return null;
  const [rules] = await connection.execute(
    `SELECT CAST(id AS CHAR) AS id, rule_code AS code,
      gateway_code AS gatewayCode, display_name AS name, sequence_no AS sequence, rule_kind AS kind,
      charge_category AS chargeCategory, calculation_type AS calculationType,
      CAST(calculation_value AS CHAR) AS value, calculation_base AS calculationBase,
      CAST(base_rule_id AS CHAR) AS baseRuleId, financial_effect AS effect
    FROM scheme_add_money_rules WHERE configuration_id = ${ID} ORDER BY sequence_no`,
    [row.id],
  );
  const [gateways] = await connection.execute(
    `SELECT e.gateway_code AS code, e.eligible,
      e.priority, g.classification, g.enabled AS providerEnabled,
      g.callback_auth_confirmed AS callbackAuthConfirmed, g.endpoint_suffix AS endpoint
    FROM scheme_gateway_eligibility e JOIN payment_gateway_configs g ON g.gateway_code = e.gateway_code
    WHERE e.scheme_version_id = ${ID} AND e.service_code = ? ORDER BY e.priority, e.gateway_code`,
    [schemeVersionId, serviceCode],
  );
  return { ...row, rules, gateways };
}

async function saveAddMoneyConfiguration(
  connection,
  { schemeVersionId, serviceCode, configuration, actor },
) {
  const effectiveFrom = new Date(configuration.effectiveFrom);
  const effectiveTo =
    configuration.effectiveTo === null
      ? null
      : new Date(configuration.effectiveTo);
  const current = await first(
    connection,
    `SELECT CAST(id AS CHAR) AS id, revision, CAST(created_by AS CHAR) AS createdBy
    FROM scheme_add_money_configurations WHERE scheme_version_id = ${ID} AND service_code = ? FOR UPDATE`,
    [schemeVersionId, serviceCode],
  );
  let configurationId;
  if (current) {
    await connection.execute(
      `UPDATE scheme_add_money_configurations SET revision = revision + 1, enabled = ?,
        effective_from = ?, effective_to = ?, currency = ?, rounding_mode = ?, gateway_selection = ?, updated_by = ${ID}
      WHERE id = ${ID}`,
      [
        Number(configuration.enabled),
        effectiveFrom,
        effectiveTo,
        configuration.currency,
        configuration.roundingMode,
        configuration.gatewaySelection,
        actor,
        current.id,
      ],
    );
    configurationId = current.id;
  } else {
    await connection.execute(
      `INSERT INTO scheme_add_money_configurations
        (scheme_version_id, service_code, revision, enabled, effective_from, effective_to, currency,
         rounding_mode, gateway_selection, created_by, updated_by)
      VALUES (${ID}, ?, 1, ?, ?, ?, ?, ?, ?, ${ID}, ${ID})`,
      [
        schemeVersionId,
        serviceCode,
        Number(configuration.enabled),
        effectiveFrom,
        effectiveTo,
        configuration.currency,
        configuration.roundingMode,
        configuration.gatewaySelection,
        actor,
        actor,
      ],
    );
    const inserted = await first(
      connection,
      "SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id",
    );
    configurationId = inserted.id;
  }

  await connection.execute(
    `DELETE FROM scheme_gateway_eligibility WHERE scheme_version_id = ${ID} AND service_code = ?`,
    [schemeVersionId, serviceCode],
  );
  for (const gateway of configuration.gateways) {
    await connection.execute(
      `INSERT INTO scheme_gateway_eligibility
        (scheme_version_id, service_code, gateway_code, eligible, priority) VALUES (${ID}, ?, ?, ?, ?)`,
      [
        schemeVersionId,
        serviceCode,
        gateway.code,
        Number(gateway.eligible),
        gateway.priority,
      ],
    );
  }

  await connection.execute(
    `DELETE FROM scheme_add_money_rules WHERE configuration_id = ${ID} ORDER BY sequence_no DESC`,
    [configurationId],
  );
  const ruleIds = new Map();
  for (const rule of configuration.rules) {
    const baseRuleId = rule.baseRuleCode
      ? ruleIds.get(rule.baseRuleCode)
      : null;
    if (rule.baseRuleCode && !baseRuleId)
      throw new Error("Add Money rule base must reference an earlier rule");
    await connection.execute(
      `INSERT INTO scheme_add_money_rules
        (configuration_id, gateway_code, rule_code, display_name, sequence_no, rule_kind, charge_category, calculation_type,
         calculation_value, calculation_base, base_rule_id, financial_effect)
      VALUES (${ID}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${ID}, ?)`,
      [
        configurationId,
        rule.gatewayCode,
        rule.code,
        rule.name,
        rule.sequence,
        rule.kind,
        rule.chargeCategory,
        rule.calculationType,
        rule.value,
        rule.calculationBase,
        baseRuleId,
        rule.effect,
      ],
    );
    const inserted = await first(
      connection,
      "SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id",
    );
    ruleIds.set(rule.code, inserted.id);
  }
  return findAddMoneyConfiguration(schemeVersionId, serviceCode, connection);
}

async function findPublishedAddMoneyOverlap(connection, schemeId, versionId) {
  return first(
    connection,
    `SELECT candidate.service_code AS serviceCode
    FROM scheme_add_money_configurations AS candidate
    JOIN scheme_versions AS candidate_version ON candidate_version.id = candidate.scheme_version_id
    JOIN scheme_add_money_configurations AS existing ON existing.service_code = candidate.service_code
    JOIN scheme_versions AS existing_version ON existing_version.id = existing.scheme_version_id
    WHERE candidate.scheme_version_id = ${ID} AND candidate.enabled = 1
      AND existing_version.scheme_id = ${ID} AND existing_version.status = 'published'
      AND existing.scheme_version_id <> candidate.scheme_version_id AND existing.enabled = 1
      AND candidate.effective_from < COALESCE(existing.effective_to, '9999-12-31 23:59:59.999')
      AND existing.effective_from < COALESCE(candidate.effective_to, '9999-12-31 23:59:59.999')
    LIMIT 1 FOR UPDATE`,
    [versionId, schemeId],
  );
}

async function publishVersion(connection, schemeId, versionId, actor) {
  await connection.execute(
    `UPDATE scheme_versions SET status = 'published', published_by = ${ID}, published_at = CURRENT_TIMESTAMP
    WHERE scheme_id = ${ID} AND id = ${ID} AND status = 'draft'`,
    [actor, schemeId, versionId],
  );
  return findVersion(schemeId, versionId, connection);
}

function listPublicationDomains(connection, schemeId, versionId) {
  return connection
    .execute(
      `
    SELECT v.status,
      EXISTS(SELECT 1 FROM scheme_add_money_configurations AS c WHERE c.scheme_version_id = v.id) AS addMoney,
      EXISTS(SELECT 1 FROM scheme_services l JOIN services svc ON svc.id = l.service_id
        WHERE l.scheme_version_id = v.id AND svc.code IN ('DMT','BBPS')) AS transferPricing,
      (EXISTS(SELECT 1 FROM scheme_operator_pricing AS p JOIN services AS svc ON svc.id = p.service_id
        WHERE p.scheme_version_id = v.id AND svc.code NOT IN ('DMT','ACCOUNT_VERIFY','BBPS')) OR
        EXISTS(SELECT 1 FROM scheme_audit_events AS a WHERE a.scheme_version_id = v.id
          AND a.action = 'SCHEME_PRICING_PUBLISHED')) AS operatorPricing
    FROM scheme_versions AS v
    WHERE v.scheme_id = ${ID} AND (v.id = ${ID} OR v.status = 'published')
  `,
      [schemeId, versionId],
    )
    .then(([rows]) => rows);
}

async function cloneAddMoneyConfigurations(
  connection,
  targetVersionId,
  sourceVersionId,
  actor,
) {
  if (!sourceVersionId) return;
  const [configurations] = await connection.execute(
    `SELECT service_code AS serviceCode
    FROM scheme_add_money_configurations WHERE scheme_version_id = ${ID} ORDER BY service_code`,
    [sourceVersionId],
  );
  for (const { serviceCode } of configurations) {
    const source = await findAddMoneyConfiguration(
      sourceVersionId,
      serviceCode,
      connection,
    );
    const codeById = new Map(
      source.rules.map((rule) => [String(rule.id), rule.code]),
    );
    const configuration = {
      enabled: source.enabled === 1,
      effectiveFrom: source.effectiveFrom,
      effectiveTo: source.effectiveTo,
      currency: source.currency,
      roundingMode: source.roundingMode,
      gatewaySelection: source.gatewaySelection,
      gateways: source.gateways.map((gateway) => ({
        code: gateway.code,
        eligible: gateway.eligible === 1,
        priority: Number(gateway.priority),
      })),
      rules: source.rules.map((rule) => ({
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
          rule.baseRuleId == null
            ? null
            : codeById.get(String(rule.baseRuleId)),
        effect: rule.effect,
      })),
    };
    await saveAddMoneyConfiguration(connection, {
      schemeVersionId: targetVersionId,
      serviceCode,
      configuration,
      actor,
    });
  }
}

function findScheme(id, connection = pool, lock = false) {
  return first(
    connection,
    `SELECT ${SCHEME_FIELDS} FROM schemes WHERE id = ${ID}${lock ? " FOR UPDATE" : ""}`,
    [id],
  );
}

function findSchemeCreation(code, connection = pool) {
  return first(
    connection,
    `SELECT ${SCHEME_FIELDS},
    (SELECT event.new_state ->> '$.creationFingerprint' FROM scheme_audit_events AS event
      WHERE event.scheme_id = schemes.id AND event.action = 'SCHEME_CREATED' ORDER BY event.id LIMIT 1) AS creationFingerprint
    FROM schemes WHERE code = ?`,
    [code],
  );
}

// The initial immutable audit event distinguishes the new template workflow
// from older records created before template cloning was introduced.
function createdFromTemplate(connection, schemeId) {
  return first(
    connection,
    `SELECT 1 AS found FROM scheme_versions v
     JOIN scheme_audit_events a ON a.scheme_id=v.scheme_id AND a.scheme_version_id=v.id
     WHERE v.scheme_id=${ID} AND v.version_number=1 AND a.action='DRAFT_CLONED'
     LIMIT 1`,
    [schemeId],
  ).then(Boolean);
}

function findInitialVersion(schemeId, connection = pool) {
  return first(
    connection,
    `SELECT ${VERSION_FIELDS} FROM scheme_versions
    WHERE scheme_id = ${ID} AND version_number = 1`,
    [schemeId],
  );
}

function findVersion(schemeId, versionId, connection = pool, lock = false) {
  return first(
    connection,
    `SELECT ${VERSION_FIELDS} FROM scheme_versions
    WHERE scheme_id = ${ID} AND id = ${ID}${lock ? " FOR UPDATE" : ""}`,
    [schemeId, versionId],
  );
}

async function insertScheme(connection, { code, name, description }, actor) {
  await connection.execute(
    `INSERT INTO schemes (code, name, description, status, created_by, updated_by)
    VALUES (?, ?, ?, 1, ${ID}, ${ID})`,
    [code, name, description, actor, actor],
  );
  const { id } = await first(
    connection,
    "SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id",
  );
  return findScheme(id, connection);
}

async function updateScheme(connection, id, { name, description }, actor) {
  await connection.execute(
    `UPDATE schemes SET name = ?, description = ?, updated_by = ${ID} WHERE id = ${ID}`,
    [name, description, actor, id],
  );
  return findScheme(id, connection);
}

async function updateSchemeStatus(connection, id, status, actor) {
  await connection.execute(
    `UPDATE schemes SET status = ?, updated_by = ${ID} WHERE id = ${ID}`,
    [status, actor, id],
  );
  return findScheme(id, connection);
}

async function updateDefault(connection, schemeId) {
  await connection.execute(
    `UPDATE scheme_default SET scheme_id = ${ID} WHERE singleton_id = 1`,
    [schemeId],
  );
}

// The caller holds the parent scheme row lock before allocating a number.
async function insertDraft(connection, schemeId, actor) {
  const { lastNumber } = await first(
    connection,
    `SELECT COALESCE(MAX(version_number), 0) AS lastNumber
    FROM scheme_versions WHERE scheme_id = ${ID}`,
    [schemeId],
  );
  await connection.execute(
    `INSERT INTO scheme_versions (scheme_id, version_number, created_by)
    VALUES (${ID}, ?, ${ID})`,
    [schemeId, Number(lastNumber) + 1, actor],
  );
  const { id } = await first(
    connection,
    "SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id",
  );
  return findVersion(schemeId, id, connection);
}

const workspaceStatus = (
  link,
  service,
) => `CASE WHEN ${service}.code = 'DMT' AND ${link}.status = 1
  AND (SELECT COUNT(*) FROM scheme_operator_pricing price
    JOIN service_operators mapping ON mapping.service_id = price.service_id AND mapping.operator_id = price.operator_id AND mapping.status = 1
    JOIN operators op ON op.id = price.operator_id AND op.status = 1
    WHERE price.scheme_version_id = ${link}.scheme_version_id AND price.service_id = ${link}.service_id
    AND op.code IN ('DMT_ACCOUNT_VERIFY','DMT_PAYOUT_1','DMT_PAYOUT_2','DMT_PAYOUT_3')) <> 4
  THEN 0 ELSE ${link}.status END`;

async function initializeServices(connection, versionId, sourceVersionId) {
  if (sourceVersionId) {
    await connection.execute(
      `INSERT INTO scheme_services (scheme_version_id, service_id, status)
      SELECT ${ID}, l.service_id, ${workspaceStatus("l", "service")} FROM scheme_services l
      JOIN services service ON service.id = l.service_id
      WHERE l.scheme_version_id = ${ID} AND service.code <> 'ACCOUNT_VERIFY'`,
      [versionId, sourceVersionId],
    );
  }
}

const IDENTITY_FIELDS = `identity_row.uuid, CAST(identity_row.service_id AS CHAR) AS serviceId,
  service.code AS serviceCode, service.name, service.status AS catalogueStatus`;
const IDENTITY_FROM = `FROM scheme_service_identities AS identity_row
  JOIN services AS service ON service.id = identity_row.service_id`;

// Use the executable gateway registry for current Scheme Manager lists. Historical
// version and audit reads deliberately retain all stored records.
function registeredServiceFilter() {
  const profiles = payinProfiles;
  const clauses = profiles.map(
    () =>
      "(service.code = ? AND EXISTS (SELECT 1 FROM payment_gateway_configs AS gateway WHERE gateway.gateway_code = ? AND gateway.endpoint_suffix = ?))",
  );
  return {
    sql: `(service.code IN (${directServices.map(() => "?").join(",")}) OR ${clauses.join(" OR ")})`,
    params: [...directServices, ...profiles.flatMap((profile) => [
      profile.service,
      profile.code,
      profile.endpoint,
    ])],
  };
}

// Only import registered catalogue services with published baseline prices.
// Existing identities and historical links are never overwritten.
async function listMissingTemplateServices(connection, schemeId, sourceVersionId) {
  const registered = registeredServiceFilter();
  const [rows] = await connection.execute(
    `SELECT CAST(service.id AS CHAR) AS serviceId, service.code AS serviceCode,
      service.name
    FROM scheme_services template_link
    JOIN services service ON service.id=template_link.service_id
    WHERE template_link.scheme_version_id=${ID} AND service.status=1
      AND ${registered.sql}
      AND EXISTS (
        SELECT 1 FROM scheme_operator_pricing price
        WHERE price.scheme_version_id=template_link.scheme_version_id
          AND price.service_id=template_link.service_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM scheme_service_identities existing
        WHERE existing.scheme_id=${ID} AND existing.service_id=template_link.service_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM scheme_services existing
        JOIN scheme_versions version ON version.id=existing.scheme_version_id
        WHERE version.scheme_id=${ID} AND existing.service_id=template_link.service_id
      )
    ORDER BY service.display_order, service.id`,
    [sourceVersionId, ...registered.params, schemeId, schemeId],
  );
  return rows;
}

function listServiceIdentities(schemeId, draftId, publishedId, pagination) {
  const registered = registeredServiceFilter();
  return list(
    `${IDENTITY_FIELDS}, CASE WHEN service.code IN ('DMT','BBPS') OR live.revision > 0 THEN COALESCE(live.status, 0) ELSE COALESCE(published.status, 0) END AS liveStatus, CASE WHEN service.code IN ('DMT','BBPS') THEN CAST(live.revision AS CHAR) ELSE COALESCE(CAST(live.revision AS CHAR), '0') END AS statusRevision,
    ${workspaceStatus("draft", "service")} AS draftStatus, ${workspaceStatus("published", "service")} AS publishedStatus`,
    `${IDENTITY_FROM}
    LEFT JOIN scheme_service_availability AS live ON live.scheme_id=identity_row.scheme_id AND live.service_id=identity_row.service_id
    LEFT JOIN scheme_services AS draft ON draft.scheme_version_id = ${ID} AND draft.service_id = identity_row.service_id
    LEFT JOIN scheme_services AS published ON published.scheme_version_id = ${ID} AND published.service_id = identity_row.service_id
    WHERE identity_row.scheme_id = ${ID} AND ${registered.sql}`,
    [draftId, publishedId, schemeId, ...registered.params],
    "service.display_order, service.id",
    pagination,
  );
}

function listEligibleServices(schemeId, { catalogue, search, ...pagination }) {
  const registered = registeredServiceFilter();
  const filters = [
    registered.sql,
    ...(catalogue ? [] : ["service.status = 1", "identity_row.uuid IS NULL"]),
  ];
  const params = [schemeId, ...registered.params];
  if (search) {
    filters.push(
      "(LOCATE(?, service.name) > 0 OR LOCATE(?, CONVERT(service.code USING utf8mb4) COLLATE utf8mb4_0900_ai_ci) > 0)",
    );
    params.push(search, search);
  }
  return list(
    `CAST(service.id AS CHAR) AS id, service.name${
      catalogue
        ? ", service.code AS serviceCode, service.status AS catalogueStatus, identity_row.uuid AS assignedUuid"
        : ""
    }`,
    `FROM services AS service LEFT JOIN scheme_service_identities AS identity_row
      ON identity_row.scheme_id = ${ID} AND identity_row.service_id = service.id
    ${filters.length ? "WHERE " + filters.join(" AND ") : ""}`,
    params,
    catalogue
      ? "service.status DESC, service.display_order, service.id"
      : "service.display_order, service.id",
    pagination,
  );
}

function findServiceIdentity(
  schemeId,
  value,
  connection = pool,
  byUuid = true,
) {
  const condition = byUuid
    ? "identity_row.uuid = ?"
    : `identity_row.service_id = ${ID}`;
  return first(
    connection,
    `SELECT ${IDENTITY_FIELDS} ${IDENTITY_FROM}
    WHERE identity_row.scheme_id = ${ID} AND service.code <> 'ACCOUNT_VERIFY' AND ${condition}`,
    [schemeId, value],
  );
}

// The caller holds the scheme lock, shared by all version and relationship writes.
async function ensureServiceIdentity(connection, schemeId, serviceId, actor) {
  const existing = await findServiceIdentity(
    schemeId,
    serviceId,
    connection,
    false,
  );
  if (existing) return existing;
  const uuid = randomUUID();
  await connection.execute(
    `INSERT INTO scheme_service_identities (uuid, scheme_id, service_id, created_by)
    VALUES (?, ${ID}, ${ID}, ${ID})`,
    [uuid, schemeId, serviceId, actor],
  );
  await connection.execute(
    `INSERT INTO scheme_service_availability (scheme_id, service_id, status, revision, updated_by)
    SELECT ${ID}, ${ID}, is_default, is_default, ${ID}
    FROM (SELECT EXISTS(SELECT 1 FROM scheme_default WHERE scheme_id=${ID}) AS is_default) defaults_row`,
    [schemeId, serviceId, actor, schemeId],
  );
  return findServiceIdentity(schemeId, uuid, connection);
}

// Copy the template permission once. Later edits are independent.
async function initializeClonedAvailability(connection, schemeId, versionId, actor, defaultId) {
  const registered = registeredServiceFilter();
  const [rows] = await connection.execute(
    `SELECT CAST(link.service_id AS CHAR) AS serviceId,
       CASE WHEN service.status = 0 OR NOT ${registered.sql} THEN 0
         WHEN service.code IN ('DMT','BBPS') OR live.revision > 0 THEN COALESCE(live.status, 0)
         ELSE link.status END AS permission
     FROM scheme_services link JOIN services service ON service.id=link.service_id
     LEFT JOIN scheme_service_availability live ON live.scheme_id=${ID} AND live.service_id=link.service_id
     WHERE link.scheme_version_id = ${ID} ORDER BY link.service_id`,
    [...registered.params, defaultId, versionId],
  );
  for (const { serviceId, permission } of rows) {
    await ensureServiceIdentity(connection, schemeId, serviceId, actor);
    if (!(await setLiveAvailability(connection, schemeId, serviceId, permission, "0", actor)))
      throw new Error("Unable to initialize cloned service availability");
  }
  return rows.length;
}

function findLiveAvailability(connection, schemeId, serviceId, lock = false) {
  return first(
    connection,
    `SELECT status, revision FROM scheme_service_availability
    WHERE scheme_id=${ID} AND service_id=${ID}${lock ? " FOR UPDATE" : ""}`,
    [schemeId, serviceId],
  );
}

async function initializePayinAvailability(
  connection,
  schemeId,
  serviceId,
  status,
  actor,
) {
  // Caller holds the scheme lock. Missing records can occur for identities
  // created by an older branch after migration 035 was applied.
  await connection.execute(
    `INSERT INTO scheme_service_availability (scheme_id, service_id, status, updated_by)
    VALUES (${ID}, ${ID}, ?, ${ID})`,
    [schemeId, serviceId, status, actor],
  );
}

async function setLiveAvailability(
  connection,
  schemeId,
  serviceId,
  status,
  revision,
  actor,
) {
  const [result] = await connection.execute(
    `UPDATE scheme_service_availability
    SET status=?, revision=revision+1, updated_by=${ID}, updated_at=UTC_TIMESTAMP(3)
    WHERE scheme_id=${ID} AND service_id=${ID} AND revision=?`,
    [status, actor, schemeId, serviceId, revision],
  );
  return result.affectedRows === 1;
}

function findLatestVersion(schemeId, status, connection = pool) {
  return first(
    connection,
    `SELECT ${VERSION_FIELDS} FROM scheme_versions
    WHERE scheme_id = ${ID} AND status = ? ORDER BY version_number DESC LIMIT 1`,
    [schemeId, status],
  );
}

async function findWorkspaceVersions(schemeId, requestedId, connection = pool) {
  const selected = requestedId ? `id = ${ID}` : "status = 'draft'";
  const [rows] = await connection.execute(
    `
    (SELECT ${VERSION_FIELDS} FROM scheme_versions
     WHERE scheme_id = ${ID} AND ${selected} ORDER BY version_number DESC LIMIT 1)
    UNION ALL
    (SELECT ${VERSION_FIELDS} FROM scheme_versions
     WHERE scheme_id = ${ID} AND status = 'published' ORDER BY version_number DESC LIMIT 1)
  `,
    requestedId ? [schemeId, requestedId, schemeId] : [schemeId, schemeId],
  );
  return {
    selected:
      rows.find((row) =>
        requestedId ? row.id === requestedId : row.status === "draft",
      ) ?? null,
    published: rows
      .filter((row) => row.status === "published")
      .reduce(
        (latest, row) =>
          !latest || row.versionNumber > latest.versionNumber ? row : latest,
        null,
      ),
  };
}

async function listLinkedServiceStatuses(
  versionIds,
  serviceId,
  connection = pool,
) {
  const ids = [...new Set(versionIds.filter(Boolean))];
  if (!ids.length) return [];
  const [rows] = await connection.execute(
    `
    SELECT CAST(l.scheme_version_id AS CHAR) AS versionId, ${workspaceStatus("l", "service")} AS status FROM scheme_services l
    JOIN services service ON service.id = l.service_id
    WHERE l.scheme_version_id IN (${ids.map(() => ID).join(", ")}) AND l.service_id = ${ID}
  `,
    [...ids, serviceId],
  );
  return rows;
}

function findPublicationReceipt(connection, schemeId, versionId, token) {
  return first(
    connection,
    `SELECT 1 FROM scheme_audit_events WHERE scheme_id = ${ID} AND scheme_version_id = ${ID}
    AND action IN ('SCHEME_PRICING_PUBLISHED','SCHEME_VERSION_PUBLISHED') AND new_state ->> '$.reviewToken' = ? LIMIT 1`,
    [schemeId, versionId, token],
  );
}

function latestSchemeAudit(connection, schemeId) {
  return first(
    connection,
    `SELECT CAST(MAX(id) AS CHAR) AS revision FROM scheme_audit_events WHERE scheme_id = ${ID}`,
    [schemeId],
  );
}

function findMasterService(connection, serviceId, exclusive = false) {
  return first(
    connection,
    `SELECT code, status, catalogue_revision AS catalogueRevision FROM services WHERE id = ${ID} FOR ${exclusive ? "UPDATE" : "SHARE"}`,
    [serviceId],
  );
}

async function prepareSilver1Catalogue(connection, serviceId) {
  // Caller has locked the service and verified the disabled provider registration.
  const [result] = await connection.execute(
    `UPDATE services SET status = 1 WHERE id = ${ID} AND code = 'Silver 1' AND status = 0 AND catalogue_revision = 0`,
    [serviceId],
  );
  if (result.affectedRows !== 1)
    throw new Error("Silver 1 catalogue changed during preparation");
}

function findMasterServiceByCode(connection, serviceCode) {
  return first(
    connection,
    "SELECT CAST(id AS CHAR) AS id, status FROM services WHERE code = ? FOR SHARE",
    [serviceCode],
  );
}

function findPaymentGateway(connection, gatewayCode) {
  return first(
    connection,
    `SELECT gateway_code AS code, classification, endpoint_suffix AS endpoint,
      enabled, callback_auth_confirmed AS callbackAuthConfirmed
    FROM payment_gateway_configs WHERE gateway_code = ? FOR SHARE`,
    [gatewayCode],
  );
}

async function listPaymentGateways(codes) {
  if (!codes.length) return [];
  const [rows] = await pool.execute(
    `SELECT gateway_code AS code, endpoint_suffix AS endpoint, enabled,
      callback_auth_confirmed AS callbackAuthConfirmed
    FROM payment_gateway_configs WHERE gateway_code IN (${codes.map(() => "?").join(", ")})`,
    codes,
  );
  return rows;
}

function findSchemeServiceByCode(connection, versionId, serviceCode) {
  return first(
    connection,
    `SELECT link.status FROM scheme_services link
    JOIN services service ON service.id = link.service_id
    WHERE link.scheme_version_id = ${ID} AND service.code = ? FOR UPDATE`,
    [versionId, serviceCode],
  );
}

function findLinkedService(versionId, serviceId, connection = pool) {
  return first(
    connection,
    `SELECT ${SERVICE_FIELDS} ${SERVICE_FROM} AND link.service_id = ${ID}`,
    [versionId, serviceId],
  );
}

function hasLinkedServices(connection, versionId) {
  return first(
    connection,
    `SELECT 1 FROM scheme_services WHERE scheme_version_id = ${ID} LIMIT 1`,
    [versionId],
  );
}

async function saveLinkedService(
  connection,
  versionId,
  serviceId,
  status,
  exists,
) {
  if (exists) {
    await connection.execute(
      `UPDATE scheme_services SET status = ?
      WHERE scheme_version_id = ${ID} AND service_id = ${ID}`,
      [status, versionId, serviceId],
    );
  } else {
    await connection.execute(
      `INSERT INTO scheme_services (scheme_version_id, service_id, status)
      VALUES (${ID}, ${ID}, ?)`,
      [versionId, serviceId, status],
    );
  }
  return findLinkedService(versionId, serviceId, connection);
}

async function appendAudit(
  connection,
  { schemeId, versionId = null, actor, action, before = null, after },
) {
  await connection.execute(
    `INSERT INTO scheme_audit_events
      (scheme_id, scheme_version_id, administrator_id, action, previous_state, new_state)
      VALUES (${ID}, ${ID}, ${ID}, ?, ?, ?)`,
    [
      schemeId,
      versionId,
      actor,
      action,
      before === null ? null : JSON.stringify(before),
      JSON.stringify(after),
    ],
  );
}

async function transaction(work, { consistentSnapshot = false } = {}) {
  const connection = await pool.getConnection();
  try {
    if (consistentSnapshot)
      await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      connection.destroy();
    }
    throw error;
  } finally {
    connection.release();
  }
}

export default {
  findPublicationReceipt,
  latestSchemeAudit,
  listSchemes,
  listVersions,
  listServices,
  findScheme,
  findVersion,
  insertScheme,
  updateScheme,
  updateSchemeStatus,
  updateDefault,
  insertDraft,
  findSchemeCreation,
  findInitialVersion,
  createdFromTemplate,
  initializeServices,
  findMasterService,
  prepareSilver1Catalogue,
  findMasterServiceByCode,
  findPaymentGateway,
  findSchemeServiceByCode,
  findLinkedService,
  saveLinkedService,
  appendAudit,
  transaction,
  listAssignmentOptions,
  findAssignmentTarget,
  findCustomer,
  lockCustomers,
  saveAssignments,
  listAssignmentHistory,
  listAssignedCustomers,
  listAuditEvents,
  listServiceIdentities,
  listMissingTemplateServices,
  listEligibleServices,
  findServiceIdentity,
  ensureServiceIdentity,
  initializeClonedAvailability,
  findLiveAvailability,
  initializePayinAvailability,
  setLiveAvailability,
  findLatestVersion,
  hasLinkedServices,
  listPaymentGateways,
  findAddMoneyConfiguration,
  saveAddMoneyConfiguration,
  findPublishedAddMoneyOverlap,
  publishVersion,
  cloneAddMoneyConfigurations,
  listPublicationDomains,
  findWorkspaceVersions,
  listLinkedServiceStatuses,
};
