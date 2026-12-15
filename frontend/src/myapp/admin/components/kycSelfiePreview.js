export function findKycSelfiePreviewAsset(details, caseId) {
  if (
    caseId == null ||
    String(details?.application?.case_id) !== String(caseId)
  )
    return null;
  // Media is case-scoped. There is no stored link from an individual
  // verification attempt to a selfie when several active uploads exist.
  const active = (details.media ?? []).filter(
    (asset) =>
      asset.asset_type === "selfie" &&
      (asset.status === "uploaded" || asset.status === "verified"),
  );
  return active.length === 1 ? active[0].id : null;
}

export function getKycSelfiePreviewUrl(document, caseId, assetId) {
  if (
    !document ||
    String(document.caseId) !== String(caseId) ||
    String(document.assetId) !== String(assetId) ||
    document.assetType !== "selfie" ||
    !["image/jpeg", "image/png", "image/webp"].includes(document.mimeType)
  )
    return null;
  try {
    const url = new URL(document.documentUrl);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
