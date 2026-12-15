export function schemeServicesHref(schemeId, offset) {
  const path = `/admin/schemes/${schemeId}/services`;
  return Number.isInteger(offset) && offset > 0 && offset <= 100_000
    ? `${path}?offset=${offset}`
    : path;
}
