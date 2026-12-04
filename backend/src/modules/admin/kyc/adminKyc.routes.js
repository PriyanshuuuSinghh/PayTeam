
import { Router } from "express";
import adminKycController from "./adminKyc.controller.js";

import {
  requireAuth,
  requireAdmin,
  requireActiveAdmin,
} from "../../../middlewares/auth.middleware.js";

const router = Router();

// Fetch all KYC applications
router.get(
  "/",
  requireAuth,
  requireAdmin,
  adminKycController.getKycApplicationsController,
);

router.get(
  "/review-summary",
  requireActiveAdmin,
  adminKycController.getKycReviewSummaryController,
);

router.get(
  "/queue-summary",
  requireActiveAdmin,
  adminKycController.getKycQueueSummaryController,
);

// Resolve a customer's active KYC selfie through the secure document flow.
router.get(
  "/users/:userId/selfie",
  requireAuth,
  requireAdmin,
  adminKycController.getUserSelfieDocumentAccessController,
);

// Fetch details of one KYC application
router.get(
  "/:caseId",
  requireAuth,
  requireAdmin,
  adminKycController.getKycApplicationDetailsController,
);

// Generate temporary secure access to a KYC document
router.get(
  "/:caseId/documents/:assetId",
  requireAuth,
  requireAdmin,
  adminKycController.getKycDocumentAccessController,
);

// Approve a submitted or under-review KYC application
router.patch(
  "/:caseId/approve",
  requireAuth,
  requireAdmin,
  adminKycController.approveKycApplicationController,
);

// Reject a submitted or under-review KYC application
router.patch(
  "/:caseId/reject",
  requireAuth,
  requireAdmin,
  adminKycController.rejectKycApplicationController,
);

export { router };
export default router;
