import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import authModel from "../auth/auth.model.js";
import ApiError from "../../utils/ApiError.js";
import logKycReadFailure from "../../utils/logKycReadFailure.js";
import basicDetailsRoutes from "./basic-details/basicDetails.routes.js";
import statusRoutes from "./status/status.routes.js";
import agreementRoutes from "./agreement/agreement.routes.js";
import submissionRoutes from "./submission/submission.routes.js";
import { getLiveKycConfig } from "./liveKycConfig.js";

const router = Router();
const config = getLiveKycConfig();
router.use(basicDetailsRoutes);
router.use(statusRoutes);
// Disabled integrations must never load or call their providers.
function unavailable(req, res, next) {
  return next(
    new ApiError(
      503,
      "KYC verification is temporarily unavailable",
      [],
      "KYC_INTEGRATION_UNAVAILABLE",
    ),
  );
}

if (config) {
  // Callback remains outside bearer authentication; single-use state binds the session.
  async function requireCustomerConsent(req, res, next) {
    try {
      if (await authModel.isAdmin(req.user.id))
        return next(
          new ApiError(403, "Customer account required", [], "FORBIDDEN"),
        );
      if (
        req.method !== "GET" &&
        req.originalUrl.split("?")[0] !== "/api/kyc/media/restart" &&
        req.get("X-KYC-Consent-Version") !== config.version
      ) {
        return next(
          new ApiError(
            400,
            "Review and accept the current KYC disclosure before proceeding",
            [],
            "CONSENT_REQUIRED",
          ),
        );
      }
      return next();
    } catch (error) {
      logKycReadFailure("kyc.customer_authorization", error);
      return next(
        new ApiError(
          503,
          "KYC authorization unavailable",
          [],
          "SERVICE_UNAVAILABLE",
        ),
      );
    }
  }
  // Each live customer route uses this guard once; the provider callback is separate.
  const guard = [requireAuth, requireCustomerConsent];
  if (config.aadhaar) {
    // Import Aadhaar first so its handler is registered before the callback is exposed.
    router.use(
      (
        await import("./document-verification/aadhaar/aadhaar.routes.js")
      ).createAadhaarRoutes(guard),
    );
    router.use(
      (await import("./document-verification/digilocker/digilocker.routes.js"))
        .default,
    );
  }
  if (config.pan)
    router.use(
      (
        await import("./document-verification/pan/pan.routes.js")
      ).createPanRoutes(guard),
    );
  if (config.bank)
    router.use(
      (
        await import("./bank-details/bankDetails.routes.js")
      ).createBankDetailsRoutes(guard),
    );
  if (config.media)
    router.use(
      (await import("./media/media.routes.js")).createMediaRoutes(guard),
    );
}

// Explicit errors for unavailable customer operations; no public callback or
// mock route is registered when live Aadhaar verification is disabled.
if (!config?.aadhaar) {
  router.post("/digilocker/aadhaar/initiate", requireAuth, unavailable);
  router.get("/digilocker/aadhaar/status", requireAuth, unavailable);
}
if (!config?.pan) router.post("/pan/verify", requireAuth, unavailable);
if (!config?.bank) {
  router.post("/bank-details/verify", requireAuth, unavailable);
  router.post("/bank-details/confirm", requireAuth, unavailable);
  router.get("/bank-details", requireAuth, unavailable);
}
if (!config?.media) {
  router.post("/media/upload", requireAuth, unavailable);
  router.get("/media/status", requireAuth, unavailable);
  router.post("/media/restart", requireAuth, unavailable);
}
router.use(agreementRoutes);
router.use(submissionRoutes);
export { router };
export default router;
