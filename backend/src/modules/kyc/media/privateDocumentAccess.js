import ApiError from "../../../utils/ApiError.js";
import { r2Storage } from "../../../config/r2.js";

const DOCUMENT_URL_TTL_SECONDS = 5 * 60;
const MEDIA_FORMATS = new Set([
  "image/jpeg", "image/png", "image/webp",
  "video/mp4", "video/quicktime", "video/webm",
]);

// Generate temporary access only after the caller has authorized the asset.
export async function createDocumentAccess(asset) {
  if (asset.storage_provider !== "r2") {
    throw new ApiError(
      400,
      "Unsupported document storage provider",
      [],
      "UNSUPPORTED_STORAGE_PROVIDER",
    );
  }

  if (!MEDIA_FORMATS.has(asset.mime_type) || !asset.storage_key) {
    throw new ApiError(
      400,
      "Unsupported or invalid document format",
      [],
      "INVALID_DOCUMENT_FORMAT",
    );
  }

  const expiresAt = Math.floor(Date.now() / 1000) + DOCUMENT_URL_TTL_SECONDS;

  let documentUrl;

  try {
    documentUrl = await r2Storage.sign(asset.storage_key, DOCUMENT_URL_TTL_SECONDS);
  } catch {
    throw new ApiError(
      503,
      "Document access is temporarily unavailable",
      [],
      "DOCUMENT_ACCESS_UNAVAILABLE",
    );
  }

  return {
    assetId: asset.id,
    caseId: asset.case_id,
    assetType: asset.asset_type,
    mimeType: asset.mime_type,
    documentUrl,
    expiresAt: new Date(expiresAt * 1000).toISOString(),
  };
}
