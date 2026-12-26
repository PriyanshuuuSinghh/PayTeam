import { findActiveSelfiesByUserId } from "./profileSelfie.model.js";
import { createDocumentAccess } from "./privateDocumentAccess.js";

// A verified selfie outranks an uploaded one, but never guess between
// equally trusted uploads. This selection is display-only, not KYC approval.
export function selectProfileSelfie(assets) {
  const selfies = assets.filter(asset => asset.asset_type === "selfie");
  const verified = selfies.filter(asset => asset.status === "verified");
  if (verified.length) return verified.length === 1 ? verified[0] : null;
  const uploaded = selfies.filter(asset => asset.status === "uploaded");
  return uploaded.length === 1 ? uploaded[0] : null;
}

export async function getOwnProfileSelfie(userId) {
  const selected = selectProfileSelfie(await findActiveSelfiesByUserId(userId));
  if (!selected) return null;
  const { documentUrl, expiresAt } = await createDocumentAccess(selected);
  return { documentUrl, expiresAt };
}
