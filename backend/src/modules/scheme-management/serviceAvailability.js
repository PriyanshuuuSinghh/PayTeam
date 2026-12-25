// Revision zero is the migration-035 seed, not an admin override.
// Preserve published gateway status until the first explicit live toggle.
export function payinServicePermission(publishedLink, availability) {
  return String(availability?.revision ?? "0") === "0"
    ? Number(publishedLink?.status === 1 || publishedLink?.status === "1")
    : Number(availability.status === 1 || availability.status === "1");
}

// Aliases are internal query constants, not request input.
export function effectiveServiceStatusSql(service, link, live) {
  return `CASE WHEN ${service}.code = 'DMT' THEN COALESCE(${live}.status,${link}.status)
    WHEN ${service}.code IN ('BBPS','BBPS_2') THEN COALESCE(${live}.status,0)
    WHEN ${service}.code <> 'ADD_MONEY' AND ${live}.revision > 0 AND ${link}.service_id IS NOT NULL
    THEN ${live}.status ELSE ${link}.status END`;
}
