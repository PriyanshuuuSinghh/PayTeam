import { effectiveServiceStatusSql } from "./serviceAvailability.js";
import pool from "../../config/db.js";

const ID = "CAST(CAST(? AS CHAR) AS UNSIGNED)";

async function readPublishedPricing(connection, schemeId, serviceId, operatorIds, { lock = false, batch = false } = {}) {
  const operatorFilter = batch ? `IN (${operatorIds.map(() => ID).join(", ")})` : `= ${ID}`;
  const limit = batch ? operatorIds.length + 1 : 2;
  const [rows] = await connection.execute(`
    SELECT CAST(version.id AS CHAR) AS versionId, version.version_number AS versionNumber,
      service.code AS serviceCode, op.code AS operatorCode,${batch ? " CAST(mapping.operator_id AS CHAR) AS operatorId," : ""}
      ${effectiveServiceStatusSql("service", "link", "availability")} AS configured,
      (service.status = 1 AND mapping.status = 1 AND op.status = 1) AS approved,
      pricing.charge, pricing.cashback, pricing.commission,
      pricing.instant_charge AS instantCharge, pricing.coins_multiplier AS coinsMultiplier
    FROM scheme_versions AS version
    LEFT JOIN scheme_services AS link ON link.scheme_version_id = version.id AND link.service_id = ${ID}
    LEFT JOIN services AS service ON service.id = link.service_id
    LEFT JOIN scheme_service_availability AS availability ON availability.scheme_id=version.scheme_id
      AND availability.service_id=link.service_id
    LEFT JOIN service_operators AS mapping ON mapping.service_id = link.service_id AND mapping.operator_id ${operatorFilter}
    LEFT JOIN operators AS op ON op.id = mapping.operator_id
    LEFT JOIN scheme_operator_pricing AS pricing ON pricing.scheme_version_id = version.id
      AND pricing.service_id = link.service_id AND pricing.operator_id = mapping.operator_id
    WHERE version.scheme_id = ${ID} AND version.status = 'published'
      AND version.published_at IS NOT NULL AND version.published_by IS NOT NULL
    LIMIT ${limit}${lock ? " FOR SHARE" : ""}
  `, [serviceId, ...operatorIds, schemeId]);
  return rows;
}

async function findPublishedPricing(connection, schemeId, serviceId, operatorId, options) {
  const rows = await readPublishedPricing(connection, schemeId, serviceId, [operatorId], options);
  return rows.length === 1 ? rows[0] : null;
}

// Preserve the single-published-version contract and reject missing/duplicate
// operators rather than silently building a partial pricing matrix.
async function findPublishedPricingBatch(connection, schemeId, serviceId, operatorIds, { lock = false } = {}) {
  const ids = new Set(operatorIds);
  if (!ids.size || ids.size !== operatorIds.length || ids.size > 100) return null;
  const rows = await readPublishedPricing(connection, schemeId, serviceId, operatorIds, { lock, batch: true });
  if (rows.length !== ids.size || new Set(rows.map(row => row.versionId)).size !== 1) return null;
  const result = new Map();
  for (const row of rows) {
    if (!ids.has(row.operatorId) || result.has(row.operatorId)) return null;
    result.set(row.operatorId, row);
  }
  return result;
}

async function insertQuote(connection, id, customerId, snapshot) {
  await connection.execute(`
    INSERT INTO pricing_quotes (id, customer_id, scheme_id, scheme_version_id, service_id, operator_id, snapshot, created_at, expires_at)
    VALUES (?, ${ID}, ${ID}, ${ID}, ${ID}, ${ID}, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3) + INTERVAL 5 MINUTE)
  `, [id, customerId, snapshot.scheme.id, snapshot.version.id, snapshot.service.id, snapshot.operator.id, JSON.stringify(snapshot)]);
}

async function findQuote(id, customerId, connection = pool, lock = false) {
  const [[row]] = await connection.execute(`
    SELECT quote.id, quote.snapshot, quote.created_at AS createdAt, quote.expires_at AS expiresAt,
       acceptance.accepted_at AS acceptedAt, quote.expires_at <= UTC_TIMESTAMP(3) AS expired
    FROM pricing_quotes AS quote
    LEFT JOIN pricing_quote_acceptances AS acceptance ON acceptance.quote_id = quote.id
    WHERE quote.id = ? AND quote.customer_id = ${ID}${lock ? " FOR UPDATE" : ""}
  `, [id, customerId]);
  if (!row) return null;
  const { expired, ...quote } = row;
  return { ...quote, status: quote.acceptedAt ? "accepted" : expired ? "expired" : "open" };
}

async function acceptQuote(connection, quoteId) {
  const [result] = await connection.execute(`
    INSERT INTO pricing_quote_acceptances (quote_id, accepted_at)
    SELECT quote.id, UTC_TIMESTAMP(3) FROM pricing_quotes quote
    JOIN scheme_services link ON link.scheme_version_id=quote.scheme_version_id AND link.service_id=quote.service_id
    JOIN services service ON service.id=link.service_id
    LEFT JOIN scheme_service_availability live ON live.scheme_id=quote.scheme_id AND live.service_id=quote.service_id
    WHERE quote.id = ? AND quote.expires_at > UTC_TIMESTAMP(3) AND (${effectiveServiceStatusSql("service", "link", "live")})=1
  `, [quoteId]);
  return result.affectedRows === 1;
}

export { findPublishedPricing, findPublishedPricingBatch, insertQuote, findQuote, acceptQuote };
