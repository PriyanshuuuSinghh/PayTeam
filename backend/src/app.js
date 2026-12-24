import express from "express";
import { frontendHandler } from "./frontend.js";
import helmet from "helmet";
import cors from "cors";
import { isIP } from "node:net";

import healthRoutes from "./routes/health.routes.js";
import { createCustomerOperationsRouter } from "./modules/admin/operations/operations.routes.js";
import adminRoutes from "./modules/admin/admin.routes.js";
import { securityAudit } from "./modules/admin/security-logs/securityLogs.middleware.js";
import { measureApiLatency } from "./modules/admin/platformHealth/requestLatency.js";
import userRoutes from "./modules/users/user.routes.js";
import authRoutes from "./modules/auth/auth.routes.js";
import kycRoutes from "./modules/kyc/kyc.routes.js";
import pricingPreviewRoutes from "./modules/scheme-management/pricingPreview.routes.js";
import { createPayinRouter } from "./modules/payments/payin/payin.routes.js";
import { createPayoutReceiptRouter } from "./modules/payments/operations/payment.routes.js";
import { createPayinCallbackRouter } from "./modules/payments/payin/payinCallback.routes.js";
import { createBbpsCallbackRouter } from "./modules/payments/bbps/bbpsCallback.routes.js";
import { createBbpsRouter } from "./modules/payments/bbps/bbps.routes.js";
import { createDmtCallbackRouter } from "./modules/payments/payout/reconciliation/dmtCallback.routes.js";
import { createDmtCustomerRouter } from "./modules/payments/payout/dmtCustomer.routes.js";
import { createCustomerReportsRouter } from "./modules/payments/reports/customerReports.routes.js";
import { createTransactionHistoryRouter } from "./modules/payments/shared/transactionHistory.routes.js";
import { payinRoutesEnabled } from "./modules/payments/payin/payinGateways.js";

import { notFound, errorHandler } from "./middlewares/error.middleware.js";
import { getAppConfig } from "./config/env.js";

getAppConfig();
const app = express();

// Trust only explicitly configured, verified proxy addresses. Never trust every hop.
const trustedProxies = (process.env.PAYTEAM_TRUSTED_PROXIES || "")
  .split(",").map(value => value.trim()).filter(Boolean);
if (trustedProxies.some(value => !isIP(value))) throw new Error("PAYTEAM_TRUSTED_PROXIES must contain exact IP addresses");
if (trustedProxies.length) app.set("trust proxy", trustedProxies);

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

app.use(express.json({ limit: "16kb" }));
app.use(securityAudit);

app.use("/api/health", healthRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/customer/operations", createCustomerOperationsRouter());
app.use("/api/users", userRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/kyc", kycRoutes);
app.use("/api/dmt/callback", createDmtCallbackRouter());
app.use("/api/dmt", createDmtCustomerRouter());
app.use("/api/bbps", createBbpsRouter());
app.use("/api/customer/reports", createCustomerReportsRouter());
app.use("/api/payments/transactions", createTransactionHistoryRouter());
if (process.env.PRICING_PREVIEWS_ENABLED === "true") {
  app.use("/api/pricing", pricingPreviewRoutes);
}
// Callback receipt is an untrusted notification, never proof of payment.
app.use("/api/payments/callbacks", createBbpsCallbackRouter());
app.use("/api/payments/callbacks", createPayinCallbackRouter());
app.use("/api/payments", createPayoutReceiptRouter());
// Persisted customer reads are independent of checkout and provider readiness.
app.use("/api/payments", createPayinRouter({ readOnly: !payinRoutesEnabled() }));

if (process.env.SERVE_FRONTEND === "true") {
  app.use(frontendHandler());
}

app.use(notFound);
app.use(errorHandler);

export default app;
