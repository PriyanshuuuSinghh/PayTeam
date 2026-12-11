export async function findDmtAvailability(connection, schemeId, serviceCode, lock) {
  const [[row]] = await connection.execute(`SELECT CASE WHEN l.service_id IS NOT NULL THEN live.status ELSE 0 END AS serviceStatus
    FROM schemes s JOIN scheme_versions v ON v.scheme_id=s.id AND v.status='published'
    LEFT JOIN services svc ON svc.code=? AND svc.status=1
    LEFT JOIN scheme_services l ON l.scheme_version_id=v.id AND l.service_id=svc.id
    LEFT JOIN scheme_service_availability live ON live.scheme_id=s.id AND live.service_id=svc.id
    WHERE s.id=CAST(? AS UNSIGNED) AND s.status=1
    ORDER BY v.version_number DESC LIMIT 1${lock ? " FOR SHARE" : ""}`, [serviceCode, schemeId]);
  return row?.serviceStatus;
}

export async function findPublishedDmtPricing(connection, schemeId, serviceCode, lock) {
  const [[row]] = await connection.execute(`SELECT CAST(v.id AS CHAR) AS id, CAST(v.scheme_id AS CHAR) AS schemeId,
    v.version_number AS versionNumber, CAST(svc.id AS CHAR) AS serviceId, live.status AS serviceStatus
    FROM schemes s JOIN scheme_versions v ON v.scheme_id = s.id AND v.status = 'published'
    JOIN scheme_services l ON l.scheme_version_id = v.id
    JOIN services svc ON svc.id = l.service_id AND svc.status = 1 AND svc.code = ?
    JOIN scheme_service_availability live ON live.scheme_id=s.id AND live.service_id=svc.id
    WHERE s.id = CAST(? AS UNSIGNED) AND s.status = 1
    ORDER BY v.version_number DESC LIMIT 1${lock ? " FOR SHARE" : ""}`, [serviceCode, schemeId]);
  return row;
}
