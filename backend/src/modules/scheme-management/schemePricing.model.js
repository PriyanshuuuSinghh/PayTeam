import { effectiveServiceStatusSql } from "./serviceAvailability.js";
import pool from "../../config/db.js";
import ApiError from "../../utils/ApiError.js";
import { PAYIN_OPERATOR_CODES } from "../schemes/serviceCatalogue.js";

const ID = "CAST(CAST(? AS CHAR) AS UNSIGNED)";
const JOIN_OPERATORS = `
  FROM scheme_services AS link
  JOIN services AS service ON service.id = link.service_id
  LEFT JOIN service_operators AS mapping ON mapping.service_id = link.service_id
  LEFT JOIN operators AS op ON op.id = mapping.operator_id
  LEFT JOIN scheme_operator_pricing AS pricing
    ON pricing.scheme_version_id = link.scheme_version_id
    AND pricing.service_id = link.service_id AND pricing.operator_id = mapping.operator_id
`;
const APPROVED =
  "(service.status = 1 AND mapping.status = 1 AND op.status = 1)";
// CFG_ codes belong to configuration-only payment method records created from this workspace.
const CONFIGURATION_OPERATOR_PREFIX = "CFG_";
const CONFIGURABLE = `(service.status = 1 AND (op.status = 1 OR
  (mapping.status = 0 AND LEFT(op.code, ${CONFIGURATION_OPERATOR_PREFIX.length}) = '${CONFIGURATION_OPERATOR_PREFIX}')))`;

async function listOperators(
  versionId,
  serviceId,
  { connection = pool, catalogueOnly = false, lock = false } = {},
) {
  const from = catalogueOnly
    ? `
    FROM services AS service
    JOIN service_operators AS mapping ON mapping.service_id = service.id
    JOIN operators AS op ON op.id = mapping.operator_id
    LEFT JOIN scheme_operator_pricing AS pricing ON pricing.scheme_version_id = ${ID}
      AND pricing.service_id = service.id AND pricing.operator_id = op.id
    WHERE service.id = ${ID}
  `
    : `${JOIN_OPERATORS}
    WHERE link.scheme_version_id = ${ID} AND link.service_id = ${ID} AND op.id IS NOT NULL`;
  const [rows] = await connection.execute(
    `
    SELECT CAST(op.id AS CHAR) AS id, op.code, op.name, ${APPROVED} AS approved,
           ${CONFIGURABLE} AS configurable,
           pricing.charge, pricing.cashback, pricing.commission,
           pricing.instant_charge AS instantCharge, pricing.coins_multiplier AS coinsMultiplier
    ${from}
    ORDER BY ${catalogueOnly ? "approved DESC," : ""} mapping.display_order, mapping.id
    ${lock ? "FOR SHARE" : ""}
  `,
    [versionId, serviceId],
  );
  return rows.map(
    ({
      charge,
      cashback,
      commission,
      instantCharge,
      coinsMultiplier,
      configurable,
      ...row
    }) => ({
      ...row,
      approved: Number(row.approved) === 1,
      ...(catalogueOnly ? { configurable: configurable === 1 } : {}),
      pricing:
        charge === null
          ? null
          : {
              charge,
              cashback,
              commission: commission ?? { type: "disabled" },
              instantCharge,
              coinsMultiplier: coinsMultiplier ?? "0.0000",
            },
    }),
  );
}

async function findOperatorsByName(connection, name) {
  const [rows] = await connection.execute(
    `SELECT CAST(id AS CHAR) AS id, code, status FROM operators
    WHERE TRIM(REGEXP_REPLACE(name, '[[:space:]]+', ' ')) = ? LIMIT 2`,
    [name],
  );
  return rows;
}

async function ensureConfigurationOperator(connection, name) {
  // Derive the unique code using the same collation as operators.name so concurrent variants
  // in different services resolve to the same catalogue identity.
  const [[{ code }]] = await connection.execute(
    `SELECT CONCAT(?, LEFT(SHA2(
    WEIGHT_STRING(CAST(? AS CHAR CHARACTER SET utf8mb4) COLLATE utf8mb4_0900_ai_ci), 256), 28)) AS code`,
    [CONFIGURATION_OPERATOR_PREFIX, name],
  );
  await connection.execute(
    `INSERT INTO operators (code, name, operator_type, status)
    VALUES (?, ?, 'PAYMENT_METHOD', 0) ON DUPLICATE KEY UPDATE id = id`,
    [code, name],
  );
  const [[operator]] = await connection.execute(
    `SELECT CAST(id AS CHAR) AS id, code, status FROM operators
    WHERE code = ? AND name = ? FOR UPDATE`,
    [code, name],
  );
  return operator;
}

async function addInactiveMapping(connection, serviceId, operatorId) {
  const [[existing]] = await connection.execute(
    `SELECT id FROM service_operators
    WHERE service_id = ${ID} AND operator_id = ${ID} FOR UPDATE`,
    [serviceId, operatorId],
  );
  if (existing) return false;
  await connection.execute(
    `INSERT INTO service_operators (service_id, operator_id, status)
    VALUES (${ID}, ${ID}, 0)`,
    [serviceId, operatorId],
  );
  return true;
}

// Caller holds the master service row lock. Stage only known standard methods;
// neither existing prices nor active mappings are changed.
async function prepareStandardPayinMappings(connection, serviceId) {
  const types = {
    UPI: "TRANSFER_CHANNEL",
    VISA: "CARD_NETWORK",
    RUPAY: "CARD_NETWORK",
    MASTERCARD: "CARD_NETWORK",
    CORPORATE: "PAYMENT_METHOD",
  };
  const [rows] = await connection.execute(
    "SELECT CAST(id AS CHAR) AS id, code, status, operator_type AS operatorType FROM operators WHERE code IN (?, ?, ?, ?, ?) ORDER BY id FOR UPDATE",
    PAYIN_OPERATOR_CODES,
  );
  const byCode = new Map(rows.map((row) => [row.code, row]));
  if (!byCode.has("CORPORATE")) {
    const [conflicts] = await connection.execute(
      "SELECT code FROM operators WHERE name = ? FOR UPDATE",
      ["Corporate"],
    );
    if (conflicts.length)
      throw new ApiError(
        409,
        "Corporate master operator requires developer review",
      );
    const [inserted] = await connection.execute(
      "INSERT INTO operators (code, name, operator_type, status) VALUES (?, ?, ?, 1)",
      ["CORPORATE", "Corporate", types.CORPORATE],
    );
    byCode.set("CORPORATE", {
      id: String(inserted.insertId),
      status: 1,
      operatorType: types.CORPORATE,
    });
  }
  if (
    PAYIN_OPERATOR_CODES.some(
      (code) =>
        Number(byCode.get(code)?.status) !== 1 ||
        byCode.get(code)?.operatorType !== types[code],
    )
  ) {
    throw new ApiError(
      409,
      "Standard payment operator configuration requires developer review",
    );
  }
  const added = [];
  for (const code of PAYIN_OPERATOR_CODES) {
    if (await addInactiveMapping(connection, serviceId, byCode.get(code).id))
      added.push(code);
  }
  return added;
}

// Called only for Silver 5 operators explicitly mapped to a confirmed provider method.
async function approvePg5Mapping(connection, serviceId, operatorId) {
  const [[operator]] = await connection.execute(
    `SELECT operator_type, status FROM operators WHERE id = ${ID} FOR UPDATE`,
    [operatorId],
  );
  if (
    !operator ||
    !["PAYMENT_METHOD", "CARD_NETWORK", "TRANSFER_CHANNEL"].includes(
      operator.operator_type,
    )
  )
    return null;
  if (operator.status !== 1)
    await connection.execute(
      `UPDATE operators SET status = 1 WHERE id = ${ID}`,
      [operatorId],
    );
  const [updated] = await connection.execute(
    `UPDATE service_operators SET status = 1
    WHERE service_id = ${ID} AND operator_id = ${ID} AND status = 0`,
    [serviceId, operatorId],
  );
  return updated.affectedRows === 1 || operator.status !== 1;
}

async function findOperator(connection, versionId, serviceId, operatorId) {
  const [[row]] = await connection.execute(
    `
    SELECT service.code AS serviceCode, op.code, ${APPROVED} AS approved, pricing.charge, pricing.cashback, pricing.commission,
      pricing.instant_charge AS instantCharge, pricing.coins_multiplier AS coinsMultiplier
    ${JOIN_OPERATORS}
    WHERE link.scheme_version_id = ${ID} AND link.service_id = ${ID} AND op.id = ${ID}
    FOR SHARE
  `,
    [versionId, serviceId, operatorId],
  );
  return row ?? null;
}

async function savePricing(
  connection,
  versionId,
  serviceId,
  operatorId,
  pricing,
  exists,
) {
  const keys = [versionId, serviceId, operatorId];
  const rules = [
    JSON.stringify(pricing.charge),
    JSON.stringify(pricing.cashback),
    JSON.stringify(pricing.commission),
    pricing.instantCharge === null
      ? null
      : JSON.stringify(pricing.instantCharge),
    pricing.coinsMultiplier,
  ];
  if (exists) {
    await connection.execute(
      `UPDATE scheme_operator_pricing SET charge = ?, cashback = ?, commission = ?, instant_charge = ?, coins_multiplier = ?
      WHERE scheme_version_id = ${ID} AND service_id = ${ID} AND operator_id = ${ID}`,
      [...rules, ...keys],
    );
  } else {
    await connection.execute(
      `INSERT INTO scheme_operator_pricing
      (scheme_version_id, service_id, operator_id, charge, cashback, commission, instant_charge, coins_multiplier)
      VALUES (${ID}, ${ID}, ${ID}, ?, ?, ?, ?, ?)`,
      [...keys, ...rules],
    );
  }
}

async function clonePricing(connection, sourceVersionId, targetVersionId, serviceId = null) {
  await connection.execute(
    `
    INSERT INTO scheme_operator_pricing
      (scheme_version_id, service_id, operator_id, charge, cashback, commission, instant_charge, coins_multiplier)
    SELECT ${ID}, p.service_id, p.operator_id, p.charge, p.cashback, JSON_OBJECT('type', 'disabled'), p.instant_charge, p.coins_multiplier
    FROM scheme_operator_pricing p JOIN services svc ON svc.id = p.service_id
    WHERE p.scheme_version_id = ${ID} AND svc.code <> 'ACCOUNT_VERIFY'
      ${serviceId === null ? "" : `AND p.service_id = ${ID}`}
  `,
    serviceId === null
      ? [targetVersionId, sourceVersionId]
      : [targetVersionId, sourceVersionId, serviceId],
  );
}

async function publicationRows(connection, versionId) {
  const [rows] = await connection.execute(
    `
    SELECT CAST(link.service_id AS CHAR) AS serviceId, service.name AS serviceName, service.code AS serviceCode,
      op.code AS operatorCode, ${APPROVED} AS approved, pricing.charge, pricing.cashback,
      pricing.commission, pricing.instant_charge AS instantCharge, pricing.coins_multiplier AS coinsMultiplier
    ${JOIN_OPERATORS}
    JOIN scheme_versions version ON version.id=link.scheme_version_id
    LEFT JOIN scheme_service_availability live ON live.scheme_id=version.scheme_id AND live.service_id=link.service_id
    WHERE link.scheme_version_id = ${ID} AND (link.status = 1 OR (${effectiveServiceStatusSql("service", "link", "live")}) = 1) AND service.code <> 'ACCOUNT_VERIFY'
    ORDER BY service.display_order, link.service_id, mapping.display_order, mapping.id
    FOR SHARE
  `,
    [versionId],
  );
  return rows;
}

async function versionConfiguration(connection, versionId) {
  if (!versionId) return [];
  const [rows] = await connection.execute(
    `SELECT CAST(link.service_id AS CHAR) AS serviceId, service.name AS serviceName, link.status,
      CAST(price.operator_id AS CHAR) AS operatorId, op.name AS operatorName, price.charge, price.cashback,
      price.commission, price.instant_charge AS instantCharge, price.coins_multiplier AS coinsMultiplier
    FROM scheme_services AS link JOIN services AS service ON service.id = link.service_id
    LEFT JOIN scheme_operator_pricing AS price ON price.scheme_version_id = link.scheme_version_id AND price.service_id = link.service_id
    LEFT JOIN operators AS op ON op.id = price.operator_id
    WHERE link.scheme_version_id = ${ID} ORDER BY link.service_id, price.operator_id`,
    [versionId],
  );
  return rows.map((row) => ({
    ...row,
    commission: row.commission ?? { type: "disabled" },
    instantCharge: row.instantCharge ?? null,
    coinsMultiplier: row.coinsMultiplier ?? "0.0000",
  }));
}

async function publishVersion(connection, schemeId, versionId, actor) {
  // Retire the obsolete field only in the draft being published.
  // Published/retired pricing and payment snapshots are never rewritten.
  const [[draft]] = await connection.execute(
    `SELECT id FROM scheme_versions
     WHERE scheme_id = ${ID} AND id = ${ID} AND status = 'draft' FOR UPDATE`,
    [schemeId, versionId],
  );
  if (!draft) throw new ApiError(409, "Only draft pricing can be published");
  await connection.execute(
    `UPDATE scheme_operator_pricing
     SET commission = JSON_OBJECT('type', 'disabled')
     WHERE scheme_version_id = ${ID}
       AND NOT (commission <=> JSON_OBJECT('type', 'disabled'))`,
    [versionId],
  );
  const [previous] = await connection.execute(
    `
    SELECT CAST(id AS CHAR) AS id FROM scheme_versions WHERE scheme_id = ${ID} AND status = 'published' FOR UPDATE
  `,
    [schemeId],
  );
  await connection.execute(
    `
    UPDATE scheme_versions SET status = 'retired' WHERE scheme_id = ${ID} AND status = 'published'
  `,
    [schemeId],
  );
  await connection.execute(
    `
    UPDATE scheme_versions SET status = 'published', published_by = ${ID}, published_at = CURRENT_TIMESTAMP
    WHERE id = ${ID}
  `,
    [actor, versionId],
  );
  return previous.map(({ id }) => id);
}

export { CONFIGURATION_OPERATOR_PREFIX };
export default {
  listOperators,
  findOperatorsByName,
  ensureConfigurationOperator,
  addInactiveMapping,
  prepareStandardPayinMappings,
  approvePg5Mapping,
  findOperator,
  savePricing,
  clonePricing,
  publicationRows,
  versionConfiguration,
  publishVersion,
};
