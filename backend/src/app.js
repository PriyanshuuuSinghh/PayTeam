import express from "express";
import { frontendHandler } from "./frontend.js";
import helmet from "helmet";
import cors from "cors";

import healthRoutes from "./routes/health.routes.js";
import adminRoutes from "./modules/admin/admin.routes.js";
import { measureApiLatency } from "./modules/admin/platformHealth/requestLatency.js";
import userRoutes from "./modules/users/user.routes.js";
import authRoutes from "./modules/auth/auth.routes.js";
import kycRoutes from "./modules/kyc/kyc.routes.js";
import pricingPreviewRoutes from "./modules/scheme-management/pricingPreview.routes.js";
import { createPayinRouter } from "./modules/payments/shared/payin.routes.js";
import { payoutReceipt } from "./modules/payments/operations/payment.routes.js";
import { readInstantFunding } from "./modules/payments/shared/funding.routes.js";
import { requireActiveAdmin, requireAuth } from "./middlewares/auth.middleware.js";
import { createPg1CallbackRouter } from "./modules/payments/pg1/pg1.callback.routes.js";
import { createDmtCustomerRouter } from "./modules/payments/payout/dmtCustomer.routes.js";
import { createCustomerReportsRouter } from "./modules/payments/reports/customerReports.routes.js";
import { createTransactionHistoryRouter } from "./modules/payments/shared/transactionHistory.routes.js";
import { payinRoutesEnabled } from "./modules/payments/payinGateways.js";

import { notFound, errorHandler } from "./middlewares/error.middleware.js";
import { getAppConfig } from "./config/env.js";

import { stagingEnabled, stagingAccess } from "./staging.js";

getAppConfig();
// The server must use the same decision as the mounted access policy.
export const staging = stagingEnabled(process.env);
const app = express();

app.use(measureApiLatency);
app.use(helmet());

app.use(
  cors({
    origin: (origin, callback) => {
      const allowedOrigins = (process.env.CORS_ORIGINS || "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);

      return callback(null, Boolean(origin) && allowedOrigins.includes(origin));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key", "X-KYC-Consent-Version", "X-PayTeam-Browser", "X-PayTeam-Session"],
  }),
);

if (staging) app.use("/api", stagingAccess);
app.use(express.json({ limit: "16kb" }));

app.use("/api/health", healthRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/users", userRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/kyc", kycRoutes);
app.use("/api/dmt", createDmtCustomerRouter());
app.use("/api/customer/reports", createCustomerReportsRouter());
app.use("/api/payments/transactions", createTransactionHistoryRouter());
if (process.env.PRICING_PREVIEWS_ENABLED === "true") {
  app.use("/api/pricing", pricingPreviewRoutes);
}
// Explicit opt-in. Provider initiation has its own separate readiness checks.
// Callback receipt is an untrusted notification, never proof of payment.
// The configured endpoint is independent of customer JWT and new checkout.
app.use("/api/payments/callbacks", createPg1CallbackRouter());
// Explicit opt-in. Provider initiation has its own separate readiness checks.
if (staging) {
  // Staging forbids both payment route flags. Expose only persisted reads,
  // without mounting checkout, funding writes or the product operations router.
  app.get("/api/admin/payments/silver-pg5/instant-funding", requireActiveAdmin, readInstantFunding);
  app.get("/api/payments/payouts/:payoutId", requireAuth, payoutReceipt());
  app.use("/api/payments", createPayinRouter({ readOnly: true }));
} else if (payinRoutesEnabled()) {
  app.use("/api/payments", createPayinRouter());
}

if (process.env.SERVE_FRONTEND === "true") {
  app.use(frontendHandler());
}

app.use(notFound);
app.use(errorHandler);

export default app;
