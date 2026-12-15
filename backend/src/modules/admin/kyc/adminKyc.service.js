
import adminKycModel, { findDirectorySelfies } from "./adminKyc.model.js";
import ApiError from "../../../utils/ApiError.js";
import {
  getKolkataDayWindow,
  parseMetricRecordWindow,
} from "../../../utils/metricRecordWindow.js";
import getCloudinary from "../../../config/cloudinary.js";

const DEFAULT_STATUSES = ["submitted", "under_review"];
const [SUBMITTED, IN_REVIEW] = DEFAULT_STATUSES;
const ALLOWED_STATUSES = [...DEFAULT_STATUSES, "approved", "rejected"];
const REVIEWED_TODAY = "reviewed-today";
const CARD_VIEWS = new Map([
  ["awaiting-review", DEFAULT_STATUSES],
  ["new-submissions", [SUBMITTED]],
  ["in-review", [IN_REVIEW]],
  [REVIEWED_TODAY, DEFAULT_STATUSES],
]);

function getKycQueueSummary() {
  return adminKycModel.getKycQueueSummary(DEFAULT_STATUSES);
}

function getKycReviewSummary() {
  return adminKycModel.getKycReviewSummary(
    DEFAULT_STATUSES,
    getKolkataDayWindow(),
  );
}

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;

const DOCUMENT_URL_TTL_SECONDS = 5 * 60;

const REVIEWABLE_STATUSES = ["submitted", "under_review"];
const MAX_REJECTION_REASON_LENGTH = 500;

const MEDIA_FORMATS = {
  "image/jpeg": { resourceType: "image", format: "jpg" },
  "image/png": { resourceType: "image", format: "png" },
  "image/webp": { resourceType: "image", format: "webp" },
  "video/mp4": { resourceType: "video", format: "mp4" },
  "video/quicktime": { resourceType: "video", format: "mov" },
  "video/webm": { resourceType: "video", format: "webm" },
};

function parsePositiveId(value, fieldName) {
  const parsed = Number(value);

  if (
    (typeof value !== "number" &&
      (typeof value !== "string" || !/^\d+$/.test(value))) ||
    !Number.isSafeInteger(parsed) ||
    parsed < 1
  ) {
    throw new ApiError(400, `Invalid ${fieldName}`, [], "VALIDATION_ERROR");
  }

  return parsed;
}

// HTTP query values must be decimal strings; internal callers may use integers.
function isIntegerInput(value) {
  return typeof value === "number"
    ? Number.isSafeInteger(value)
    : typeof value === "string" && /^\d+$/.test(value);
}

async function getKycApplications({ status, view, page, limit, from, to, step, userId } = {}) {
  let statuses = userId !== undefined ? ["draft", "pending", ...ALLOWED_STATUSES] : DEFAULT_STATUSES;
  let filters;
  if (userId !== undefined) {
    if (!isIntegerInput(userId)) {
      throw new ApiError(400, "Invalid user ID", [], "VALIDATION_ERROR");
    }
    const parsedUserId = parsePositiveId(userId, "user ID");
    filters = { userId: parsedUserId };
  }

  if (view !== undefined) {
    if (!CARD_VIEWS.has(view)) {
      throw new ApiError(
        400,
        "Invalid KYC view filter",
        [],
        "VALIDATION_ERROR",
      );
    }
    if ([status, from, to, step, userId].some((value) => value !== undefined)) {
      throw new ApiError(
        400,
        "KYC view cannot be combined with status or cohort filters",
        [],
        "VALIDATION_ERROR",
      );
    }
    statuses = CARD_VIEWS.get(view);
    if (view === REVIEWED_TODAY)
      filters = { decisionWindow: getKolkataDayWindow() };
  }

  // The review queue's Pending filter represents cases already submitted for review.
  if (status !== undefined && status !== "" && status !== "pending") {
    if (!ALLOWED_STATUSES.includes(status)) {
      throw new ApiError(
        400,
        "Invalid KYC status filter",
        [],
        "VALIDATION_ERROR",
      );
    }

    statuses = [status];
  }

  const parsedPage = page === undefined ? DEFAULT_PAGE : Number(page);
  const parsedLimit = limit === undefined ? DEFAULT_LIMIT : Number(limit);

  if (
    (page !== undefined && !isIntegerInput(page)) ||
    !Number.isSafeInteger(parsedPage) || parsedPage < 1
  ) {
    throw new ApiError(
      400,
      "Page must be a positive integer",
      [],
      "VALIDATION_ERROR",
    );
  }

  if (
    (limit !== undefined && !isIntegerInput(limit)) ||
    !Number.isSafeInteger(parsedLimit) ||
    parsedLimit < 1 ||
    parsedLimit > MAX_LIMIT
  ) {
    throw new ApiError(
      400,
      `Limit must be between 1 and ${MAX_LIMIT}`,
      [],
      "VALIDATION_ERROR",
    );
  }

  const offset = (parsedPage - 1) * parsedLimit;
  if (!Number.isSafeInteger(offset)) {
    throw new ApiError(400, "Page offset is too large", [], "VALIDATION_ERROR");
  }
  if (from !== undefined || to !== undefined || step !== undefined) {
    const window = parseMetricRecordWindow(from, to);
    if (
      step !== undefined &&
      (typeof step !== "string" || !/^[1-7]$/.test(step))
    ) {
      throw new ApiError(
        400,
        "Invalid KYC step filter",
        [],
        "VALIDATION_ERROR",
      );
    }
    filters = { ...(filters || {}), window, step: Number(step) || undefined };
    if (!status) statuses = ["draft", "pending", ...ALLOWED_STATUSES];
  }

  const [applications, total] = await Promise.all([
    adminKycModel.findKycApplications({
      statuses,
      limit: parsedLimit,
      offset,
      ...(filters ? { filters } : {}),
    }),
    adminKycModel.countKycApplications(statuses, filters),
  ]);

  const totalPages = Math.ceil(total / parsedLimit);

  return {
    applications,
    pagination: {
      page: parsedPage,
      limit: parsedLimit,
      total,
      totalPages,
      hasNextPage: parsedPage < totalPages,
      hasPreviousPage: parsedPage > 1,
    },
    filters: {
      ...(view !== undefined ? { view } : {}),
      ...(view === REVIEWED_TODAY
        ? { decisionWindow: filters.decisionWindow }
        : { statuses }),
    },
  };
}

/**
 * Fetch complete safe details of one KYC application.
 */
async function getKycApplicationDetails(caseId) {
  const parsedCaseId = parsePositiveId(caseId, "KYC case ID");

  const application = await adminKycModel.findKycCaseById(parsedCaseId);

  if (!application) {
    throw new ApiError(404, "KYC application not found", [], "NOT_FOUND");
  }

  const [steps, verifications, bankAccount, media, agreements] =
    await Promise.all([
      adminKycModel.findKycStepsByCaseId(parsedCaseId),
      adminKycModel.findVerificationsByCaseId(parsedCaseId),
      adminKycModel.findBankDetailsByCaseId(parsedCaseId),
      adminKycModel.findMediaDetailsByCaseId(parsedCaseId),
      adminKycModel.findAgreementsByCaseId(parsedCaseId),
    ]);

  return {
    application,
    steps,
    verifications,
    bankAccount,
    media,
    agreements,
  };
}

/**
 * Generate temporary secure access to an admin KYC document.
 */
async function getUserSelfieDocumentAccess(userId) {
  const parsedUserId = parsePositiveId(userId, "user ID");
  const selfies = await adminKycModel.findActiveSelfiesByUserId(parsedUserId);

  // Do not guess which upload is the profile photo if the case has
  // multiple active selfie assets.
  if (selfies.length !== 1) return null;

  return createDocumentAccess(selfies[0]);
}

async function getKycDocumentAccess(caseId, assetId) {
  const parsedCaseId = parsePositiveId(caseId, "KYC case ID");
  const parsedAssetId = parsePositiveId(assetId, "document ID");

  // Verify that the document belongs to this KYC case.
  const asset = await adminKycModel.findMediaAssetForAdmin(
    parsedCaseId,
    parsedAssetId,
  );

  if (!asset) {
    throw new ApiError(404, "KYC document not found", [], "NOT_FOUND");
  }

  return createDocumentAccess(asset);
}

// Only call this from an already-authorized admin directory request.
// IDs come from the returned page, never directly from request parameters.
export async function attachDirectorySelfies(result, lookup = findDirectorySelfies) {
  const items = result.items;
  if (!items.length) return result;
  const ids = [...new Set(items.map(user => String(user.id)))];
  let assets = [];
  try {
    assets = await lookup(ids);
  } catch {
    // A photo lookup failure must not hide the customer directory.
  }
  const byUser = new Map();
  for (const asset of assets) {
    const id = String(asset.user_id);
    if (!byUser.has(id)) byUser.set(id, []);
    byUser.get(id).push(asset);
  }
  return {
    ...result,
    items: items.map(user => {
      const matches = byUser.get(String(user.id)) || [];
      let selfieUrl = null;
      if (matches.length === 1) {
        try {
          selfieUrl = createDocumentAccess(matches[0]).documentUrl;
        } catch {
          // Fall back to initials when a private URL cannot be generated.
        }
      }
      return { ...user, selfieUrl };
    }),
  };
}

// Both document endpoints use the same private, short-lived URL generator.
function createDocumentAccess(asset) {
  if (asset.storage_provider !== "cloudinary") {
    throw new ApiError(
      400,
      "Unsupported document storage provider",
      [],
      "UNSUPPORTED_STORAGE_PROVIDER",
    );
  }

  const mediaFormat = Object.hasOwn(MEDIA_FORMATS, asset.mime_type)
    ? MEDIA_FORMATS[asset.mime_type]
    : null;

  if (!mediaFormat || !asset.storage_key) {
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
    const cloudinary = getCloudinary();

    documentUrl = cloudinary.utils.private_download_url(
      asset.storage_key,
      mediaFormat.format,
      {
        resource_type: mediaFormat.resourceType,
        type: "authenticated",
        expires_at: expiresAt,
      },
    );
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

/**
 * Both review decisions must update the case and write its audit history
 * in the same transaction. Lock the case before checking its status.
 */
async function reviewKycApplication(caseId, actorUserId, status, reason) {
  const approving = status === "approved";
  let connection;
  let transactionStarted = false;

  try {
    connection = await adminKycModel.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const application = await adminKycModel.findKycCaseForUpdate(connection, caseId);
    if (!application) {
      throw new ApiError(404, "KYC application not found", [], "NOT_FOUND");
    }

    const oldStatus = application.status;
    if (!REVIEWABLE_STATUSES.includes(oldStatus)) {
      throw new ApiError(
        409,
        `KYC application cannot be ${status} because its current status is '${oldStatus}'`,
        [],
        "INVALID_KYC_STATE",
      );
    }

    const updated = approving
      ? await adminKycModel.approveKycCase(connection, caseId)
      : await adminKycModel.rejectKycCase(connection, caseId, reason);

    if (!updated) {
      throw new ApiError(
        409,
        "KYC application status changed. Please refresh and try again.",
        [],
        "INVALID_KYC_STATE",
      );
    }

    await adminKycModel.insertStatusHistory(connection, {
      caseId,
      oldStatus,
      newStatus: status,
      actorUserId,
      reason,
    });

    await connection.commit();
    transactionStarted = false;

    return {
      caseId,
      previousStatus: oldStatus,
      status,
      message: `KYC application ${status} successfully`,
    };
  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch {
        // Preserve the original error if rollback also fails.
      }
    }
    throw error;
  } finally {
    if (connection) connection.release();
  }
}

async function approveKycApplication(caseId, actorUserId) {
  const parsedCaseId = parsePositiveId(caseId, "KYC case ID");
  const parsedActorUserId = parsePositiveId(actorUserId, "admin user ID");
  return reviewKycApplication(parsedCaseId, parsedActorUserId, "approved", null);
}

async function rejectKycApplication(caseId, actorUserId, rejectionReason) {
  const parsedCaseId = parsePositiveId(caseId, "KYC case ID");
  const parsedActorUserId = parsePositiveId(actorUserId, "admin user ID");

  // Reject invalid reasons before acquiring a database connection.
  if (typeof rejectionReason !== "string") {
    throw new ApiError(400, "Rejection reason is required", [], "VALIDATION_ERROR");
  }

  const normalizedReason = rejectionReason.trim();
  if (!normalizedReason) {
    throw new ApiError(400, "Rejection reason cannot be empty", [], "VALIDATION_ERROR");
  }
  if (normalizedReason.length > MAX_REJECTION_REASON_LENGTH) {
    throw new ApiError(
      400,
      `Rejection reason must not exceed ${MAX_REJECTION_REASON_LENGTH} characters`,
      [],
      "VALIDATION_ERROR",
    );
  }

  return reviewKycApplication(parsedCaseId, parsedActorUserId, "rejected", normalizedReason);
}

const adminKycService = {
  getKycQueueSummary,
  getKycReviewSummary,
  getKycApplications,
  getKycApplicationDetails,
  getKycDocumentAccess,
  getUserSelfieDocumentAccess,
  approveKycApplication,
  rejectKycApplication,
};

export {
  getKycApplications,
  getKycApplicationDetails,
  getKycDocumentAccess,
  getUserSelfieDocumentAccess,
  approveKycApplication,
  rejectKycApplication,
};

export default adminKycService;
