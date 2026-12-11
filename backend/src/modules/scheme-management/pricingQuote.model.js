import { effectiveServiceStatusSql } from "./serviceAvailability.js";
import pool from "../../config/db.js";

const ID = "CAST(CAST(? AS CHAR) AS UNSIGNED)";

async function findPublishedPricing(connection, schemeId, serviceId, operatorId, { lock = false } = {}) {
  const [rows] = await connection.execute(`
    SELECT CAST(version.id AS CHAR) AS versionId, version.version_number AS versionNumber,
      service.code AS serviceCode, op.code AS operatorCode,
      ${effectiveServiceStatusSql("service", "link", "availability")} AS configured,
      (service.status = 1 AND mapping.status = 1 AND op.status = 1) AS approved,
      pricing.charge, pricing.cashback, pricing.commission,
      pricing.instant_charge AS instantCharge, pricing.coins_multiplier AS coinsMultiplier
    FROM scheme_versions AS version
    LEFT JOIN scheme_services AS link ON link.scheme_version_id = version.id AND link.service_id = ${ID}
    LEFT JOIN services AS service ON service.id = link.service_id
    LEFT JOIN scheme_service_availability AS availability ON availability.scheme_id=version.scheme_id
      AND availability.service_id=link.service_id
    LEFT JOIN service_operators AS mapping ON mapping.service_id = link.service_id AND mapping.operator_id = ${ID}
    LEFT JOIN operators AS op ON op.id = mapping.operator_id
    LEFT JOIN scheme_operator_pricing AS pricing ON pricing.scheme_version_id = version.id
      AND pricing.service_id = link.service_id AND pricing.operator_id = mapping.operator_id
    WHERE version.scheme_id = ${ID} AND version.status = 'published'
      AND version.published_at IS NOT NULL AND version.published_by IS NOT NULL
    LIMIT 2${lock ? " FOR SHARE" : ""}
  `, [serviceId, operatorId, schemeId]);
  return rows.length === 1 ? rows[0] : null;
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

async function isQuoteServiceAvailable(connection, id) {
  const [[available]] = await connection.execute(`SELECT 1 FROM pricing_quotes q
    JOIN scheme_services link ON link.scheme_version_id=q.scheme_version_id AND link.service_id=q.service_id
    JOIN services service ON service.id=link.service_id
    LEFT JOIN scheme_service_availability live ON live.scheme_id=q.scheme_id AND live.service_id=q.service_id
    WHERE q.id=? AND (${effectiveServiceStatusSql("service", "link", "live")})=1 FOR SHARE`, [id]);
  return Boolean(available);
}

export { findPublishedPricing, insertQuote, findQuote, acceptQuote, isQuoteServiceAvailable };
