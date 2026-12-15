import adminKycService from "./adminKyc.service.js";

async function getKycReviewSummaryController(_req, res, next) {
  try {
    const data = await adminKycService.getKycReviewSummary();
    return res
      .set("Cache-Control", "no-store")
      .status(200)
      .json({ success: true, data });
  } catch (error) {
    return next(error);
  }
}

async function getKycQueueSummaryController(_req, res, next) {
  try {
    const data = await adminKycService.getKycQueueSummary();
    return res
      .set("Cache-Control", "no-store")
      .status(200)
      .json({ success: true, data });
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/admin/kyc
 * Fetch KYC applications.
 */
async function getKycApplicationsController(req, res, next) {
  try {
    const { status, view, page, limit, from, to, step, userId } = req.query;

    const result = await adminKycService.getKycApplications({
      status,
      view,
      page,
      limit,
      from,
      to,
      step,
      userId,
    });

    return res.set("Cache-Control", "no-store").status(200).json({
      success: true,
      message: "KYC applications fetched successfully",
      data: result,
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/admin/kyc/:caseId
 * Fetch complete details of one KYC application.
 */
async function getKycApplicationDetailsController(req, res, next) {
  try {
    const { caseId } = req.params;

    const result = await adminKycService.getKycApplicationDetails(caseId);

    return res.set("Cache-Control", "no-store").status(200).json({
      success: true,
      message: "KYC application details fetched successfully",
      data: result,
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/admin/kyc/users/:userId/selfie
 * Resolve the customer's single active selfie.
 */
async function getUserSelfieDocumentAccessController(req, res, next) {
  try {
    const data = await adminKycService.getUserSelfieDocumentAccess(
      req.params.userId,
    );
    return res
      .set("Cache-Control", "no-store")
      .status(200)
      .json({
        success: true,
        data,
        message: data
          ? "Customer selfie retrieved"
          : "No unambiguous active selfie is available",
      });
  } catch (error) {
    return next(error);
  }
}

async function getKycDocumentAccessController(req, res, next) {
  try {
    const { caseId, assetId } = req.params;

    const result = await adminKycService.getKycDocumentAccess(caseId, assetId);

    return res.set("Cache-Control", "no-store").status(200).json({
      success: true,
      message: "KYC document access generated successfully",
      data: result,
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * PATCH /api/admin/kyc/:caseId/approve
 * Approve a submitted or under-review KYC application.
 */
async function approveKycApplicationController(req, res, next) {
  try {
    const result = await adminKycService.approveKycApplication(
      req.params.caseId,
      req.user.id,
    );

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * PATCH /api/admin/kyc/:caseId/reject
 * Reject a submitted or under-review KYC application.
 *
 * Expected request body:
 * {
 *   "rejectionReason": "Reason for rejecting the KYC application"
 * }
 */
async function rejectKycApplicationController(req, res, next) {
  try {
    const result = await adminKycService.rejectKycApplication(
      req.params.caseId,
      req.user.id,
      req.body?.rejectionReason,
    );

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    return next(error);
  }
}

const adminKycController = {
  getKycReviewSummaryController,
  getKycQueueSummaryController,
  getKycApplicationsController,
  getKycApplicationDetailsController,
  getKycDocumentAccessController,
  getUserSelfieDocumentAccessController,
  approveKycApplicationController,
  rejectKycApplicationController,
};

export {
  getKycApplicationsController,
  getKycApplicationDetailsController,
  getKycDocumentAccessController,
  getUserSelfieDocumentAccessController,
  approveKycApplicationController,
  rejectKycApplicationController,
};

export default adminKycController;
