import pool from "../../config/db.js";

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
const APPROVED = "(service.status = 1 AND mapping.status = 1 AND op.status = 1)";

async function listOperators(versionId, serviceId, { connection = pool, catalogueOnly = false } = {}) {
  const from = catalogueOnly ? `
    FROM services AS service
    JOIN service_operators AS mapping ON mapping.service_id = service.id
    JOIN operators AS op ON op.id = mapping.operator_id
    LEFT JOIN scheme_operator_pricing AS pricing ON pricing.scheme_version_id = ${ID}
      AND pricing.service_id = service.id AND pricing.operator_id = op.id
    WHERE service.id = ${ID}
  ` : `${JOIN_OPERATORS}
    WHERE link.scheme_version_id = ${ID} AND link.service_id = ${ID} AND op.id IS NOT NULL`;
  const [rows] = await connection.execute(`
    SELECT CAST(op.id AS CHAR) AS id, op.code, op.name, ${APPROVED} AS approved,
           pricing.charge, pricing.cashback
    ${from}
    ORDER BY mapping.display_order, mapping.id
  `, [versionId, serviceId]);
  return rows.map(({ charge, cashback, ...row }) => ({
    ...row, approved: row.approved === 1, pricing: charge === null ? null : { charge, cashback },
  }));
}

async function findOperator(connection, versionId, serviceId, operatorId) {
  const [[row]] = await connection.execute(`
    SELECT ${APPROVED} AS approved, pricing.charge, pricing.cashback
    ${JOIN_OPERATORS}
    WHERE link.scheme_version_id = ${ID} AND link.service_id = ${ID} AND op.id = ${ID}
    FOR SHARE
  `, [versionId, serviceId, operatorId]);
  return row ?? null;
}

async function savePricing(connection, versionId, serviceId, operatorId, pricing, exists) {
  const keys = [versionId, serviceId, operatorId];
  const rules = [JSON.stringify(pricing.charge), JSON.stringify(pricing.cashback)];
  if (exists) {
    await connection.execute(`UPDATE scheme_operator_pricing SET charge = ?, cashback = ?
      WHERE scheme_version_id = ${ID} AND service_id = ${ID} AND operator_id = ${ID}`, [...rules, ...keys]);
  } else {
    await connection.execute(`INSERT INTO scheme_operator_pricing (scheme_version_id, service_id, operator_id, charge, cashback)
      VALUES (${ID}, ${ID}, ${ID}, ?, ?)`, [...keys, ...rules]);
  }
}

async function clonePricing(connection, sourceVersionId, targetVersionId) {
  await connection.execute(`
    INSERT INTO scheme_operator_pricing (scheme_version_id, service_id, operator_id, charge, cashback)
    SELECT ${ID}, service_id, operator_id, charge, cashback
    FROM scheme_operator_pricing WHERE scheme_version_id = ${ID}
  `, [targetVersionId, sourceVersionId]);
}

async function publicationRows(connection, versionId) {
  const [rows] = await connection.execute(`
    SELECT CAST(link.service_id AS CHAR) AS serviceId, service.name AS serviceName,
      op.code AS operatorCode, ${APPROVED} AS approved, pricing.charge, pricing.cashback
    ${JOIN_OPERATORS}
    WHERE link.scheme_version_id = ${ID} AND link.status = 1
    ORDER BY service.display_order, link.service_id, mapping.display_order, mapping.id
    FOR SHARE
  `, [versionId]);
  return rows;
}

async function publishVersion(connection, schemeId, versionId, actor) {
  const [previous] = await connection.execute(`
    SELECT CAST(id AS CHAR) AS id FROM scheme_versions WHERE scheme_id = ${ID} AND status = 'published' FOR UPDATE
  `, [schemeId]);
  await connection.execute(`
    UPDATE scheme_versions SET status = 'retired' WHERE scheme_id = ${ID} AND status = 'published'
  `, [schemeId]);
  await connection.execute(`
    UPDATE scheme_versions SET status = 'published', published_by = ${ID}, published_at = CURRENT_TIMESTAMP
    WHERE id = ${ID}
  `, [actor, versionId]);
  return previous.map(({ id }) => id);
}

export default { listOperators, findOperator, savePricing, clonePricing, publicationRows, publishVersion };
