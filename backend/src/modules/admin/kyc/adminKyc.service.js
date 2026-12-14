
import adminKycModel from "./adminKyc.model.js";
import ApiError from "../../../utils/ApiError.js";
import { getKolkataDayWindow, parseMetricRecordWindow } from "../../../utils/metricRecordWindow.js";
import getCloudinary from "../../../config/cloudinary.js";
import { signR2Object } from "../../../config/r2.js";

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
  return adminKycModel.getKycReviewSummary(DEFAULT_STATUSES, getKolkataDayWindow());
}

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;

const DOCUMENT_URL_TTL_SECONDS = 5 * 60;

const APPROVABLE_STATUSES = ["submitted", "under_review"];

const REJECTABLE_STATUSES = ["submitted", "under_review"];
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
    value === undefined ||
    value === null ||
    String(value).trim() === "" ||
    !Number.isSafeInteger(parsed) ||
    parsed < 1
  ) {
    throw new ApiError(
      400,
      `Invalid ${fieldName}`,
      [],
      "VALIDATION_ERROR",
    );
  }

  return parsed;
}

async function getKycApplications({ status, view, page, limit, from, to, step, userId } = {}) {
  let statuses = userId !== undefined ? ["draft", "pending", ...ALLOWED_STATUSES] : DEFAULT_STATUSES;
  let filters;
  if (userId !== undefined) {
    const parsedUserId = parsePositiveId(userId, "user ID");
    filters = { userId: parsedUserId };
  }

  if (view !== undefined) {
    if (!CARD_VIEWS.has(view)) {
      throw new ApiError(400, "Invalid KYC view filter", [], "VALIDATION_ERROR");
    }
    if ([status, from, to, step, userId].some((value) => value !== undefined)) {
      throw new ApiError(400, "KYC view cannot be combined with status or cohort filters", [], "VALIDATION_ERROR");
    }
    statuses = CARD_VIEWS.get(view);
    if (view === REVIEWED_TODAY) filters = { decisionWindow: getKolkataDayWindow() };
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

  if (!Number.isInteger(parsedPage) || parsedPage < 1) {
    throw new ApiError(
      400,
      "Page must be a positive integer",
      [],
      "VALIDATION_ERROR",
    );
  }

  if (
    !Number.isInteger(parsedLimit) ||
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
  if (from !== undefined || to !== undefined || step !== undefined) {
    const window = parseMetricRecordWindow(from, to);
    if (step !== undefined && (typeof step !== "string" || !/^[1-7]$/.test(step))) {
      throw new ApiError(400, "Invalid KYC step filter", [], "VALIDATION_ERROR");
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
      ...(view === REVIEWED_TODAY ? { decisionWindow: filters.decisionWindow } : { statuses }),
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
    throw new ApiError(
      404,
      "KYC application not found",
      [],
      "NOT_FOUND",
    );
  }

  const [
    steps,
    verifications,
    bankAccount,
    media,
    agreements,
  ] = await Promise.all([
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
  const application = await adminKycModel.findLatestKycCaseByUserId(parsedUserId);

  if (!application) return null;

  const media = await adminKycModel.findMediaDetailsByCaseId(application.case_id);
  const selfies = media.filter((asset) =>
    asset.asset_type === "selfie" &&
    ["uploaded", "verified"].includes(asset.status) &&
    ["image/jpeg", "image/png", "image/webp"].includes(asset.mime_type)
  );

  // Do not guess which upload is the profile photo if the case has
  // multiple active selfie assets.
  if (selfies.length !== 1) return null;

  return getKycDocumentAccess(application.case_id, selfies[0].id);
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
    throw new ApiError(
      404,
      "KYC document not found",
      [],
      "NOT_FOUND",
    );
  }

  if (!["cloudinary", "r2"].includes(asset.storage_provider)) {
    throw new ApiError(
      400,
      "Unsupported document storage provider",
      [],
      "UNSUPPORTED_STORAGE_PROVIDER",
    );
  }

  const mediaFormat = MEDIA_FORMATS[asset.mime_type];

  if (!mediaFormat || !asset.storage_key) {
    throw new ApiError(
      400,
      "Unsupported or invalid document format",
      [],
      "INVALID_DOCUMENT_FORMAT",
    );
  }

  const expiresAt =
    Math.floor(Date.now() / 1000) + DOCUMENT_URL_TTL_SECONDS;

  let documentUrl;

  try {
    if (asset.storage_provider === "r2") {
      documentUrl = await signR2Object(asset.storage_key, DOCUMENT_URL_TTL_SECONDS);
    } else {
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
    }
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
 * Approve a KYC application transactionally.
 *
 * The case update and status-history insert must either
 * both succeed or both roll back.
 */
async function approveKycApplication(caseId, actorUserId) {
  const parsedCaseId = parsePositiveId(caseId, "KYC case ID");
  const parsedActorUserId = parsePositiveId(
    actorUserId,
    "admin user ID",
  );

  let connection;
  let transactionStarted = false;

  try {
    connection = await adminKycModel.getConnection();

    await connection.beginTransaction();
    transactionStarted = true;

    // Lock the case to prevent concurrent review decisions.
    const application = await adminKycModel.findKycCaseForUpdate(
      connection,
      parsedCaseId,
    );

    if (!application) {
      throw new ApiError(
        404,
        "KYC application not found",
        [],
        "NOT_FOUND",
      );
    }

    if (!APPROVABLE_STATUSES.includes(application.status)) {
      throw new ApiError(
        409,
        `KYC application cannot be approved because its current status is '${application.status}'`,
        [],
        "INVALID_KYC_STATE",
      );
    }

    const oldStatus = application.status;

    const updated = await adminKycModel.approveKycCase(
      connection,
      parsedCaseId,
    );

    if (!updated) {
      throw new ApiError(
        409,
        "KYC application status changed. Please refresh and try again.",
        [],
        "INVALID_KYC_STATE",
      );
    }

    await adminKycModel.insertStatusHistory(connection, {
      caseId: parsedCaseId,
      oldStatus,
      newStatus: "approved",
      actorUserId: parsedActorUserId,
      reason: null,
    });

    await connection.commit();
    transactionStarted = false;

    return {
      caseId: parsedCaseId,
      previousStatus: oldStatus,
      status: "approved",
      message: "KYC application approved successfully",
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
    if (connection) {
      connection.release();
    }
  }
}


/**
 * Reject a KYC application transactionally.
 *
 * The rejection and status-history record must either
 * both succeed or both roll back.
 */
async function rejectKycApplication(caseId, actorUserId, rejectionReason) {
  const parsedCaseId = parsePositiveId(caseId, "KYC case ID");
  const parsedActorUserId = parsePositiveId(
    actorUserId,
    "admin user ID",
  );

  // Validate the rejection reason before opening a DB transaction.
  if (typeof rejectionReason !== "string") {
    throw new ApiError(
      400,
      "Rejection reason is required",
      [],
      "VALIDATION_ERROR",
    );
  }

  const normalizedReason = rejectionReason.trim();

  if (!normalizedReason) {
    throw new ApiError(
      400,
      "Rejection reason cannot be empty",
      [],
      "VALIDATION_ERROR",
    );
  }

  if (normalizedReason.length > MAX_REJECTION_REASON_LENGTH) {
    throw new ApiError(
      400,
      `Rejection reason must not exceed ${MAX_REJECTION_REASON_LENGTH} characters`,
      [],
      "VALIDATION_ERROR",
    );
  }

  let connection;
  let transactionStarted = false;

  try {
    connection = await adminKycModel.getConnection();

    await connection.beginTransaction();
    transactionStarted = true;

    // Lock the KYC case to prevent concurrent admin decisions.
    const application = await adminKycModel.findKycCaseForUpdate(
      connection,
      parsedCaseId,
    );

    if (!application) {
      throw new ApiError(
        404,
        "KYC application not found",
        [],
        "NOT_FOUND",
      );
    }

    if (!REJECTABLE_STATUSES.includes(application.status)) {
      throw new ApiError(
        409,
        `KYC application cannot be rejected because its current status is '${application.status}'`,
        [],
        "INVALID_KYC_STATE",
      );
    }

    const oldStatus = application.status;

    const updated = await adminKycModel.rejectKycCase(
      connection,
      parsedCaseId,
      normalizedReason,
    );

    if (!updated) {
      throw new ApiError(
        409,
        "KYC application status changed. Please refresh and try again.",
        [],
        "INVALID_KYC_STATE",
      );
    }

    // Record the rejection in the audit trail.
    await adminKycModel.insertStatusHistory(connection, {
      caseId: parsedCaseId,
      oldStatus,
      newStatus: "rejected",
      actorUserId: parsedActorUserId,
      reason: normalizedReason,
    });

    await connection.commit();
    transactionStarted = false;

    return {
      caseId: parsedCaseId,
      previousStatus: oldStatus,
      status: "rejected",
      message: "KYC application rejected successfully",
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
    if (connection) {
      connection.release();
    }
  }
}

const adminKycService = {
  getKycQueueSummary,
  getKycReviewSummary,
  getKycApplications,
  getKycApplicationDetails,
  getKycDocumentAccess,
  getUserSelfieDocumentAccess,
  approveKycApplication,
  rejectKycApplication
};

export {
  getKycApplications,
  getKycApplicationDetails,
  getKycDocumentAccess,
  getUserSelfieDocumentAccess,
  approveKycApplication,
  rejectKycApplication
};

export default adminKycService;
