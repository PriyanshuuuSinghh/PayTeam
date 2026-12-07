import express from "express";
import helmet from "helmet";
import cors from "cors";

import healthRoutes from "./routes/health.routes.js";
import adminRoutes from "./modules/admin/admin.routes.js";
import { measureApiLatency } from "./modules/admin/platformHealth/requestLatency.js";
import userRoutes from "./modules/users/user.routes.js";
import authRoutes from "./modules/auth/auth.routes.js";
import kycRoutes from "./modules/kyc/kyc.routes.js";
import pricingPreviewRoutes from "./modules/scheme-management/pricingPreview.routes.js";
import { createSilverPg5Router } from "./modules/payments/shared/payin.routes.js";
import { createPg1CallbackRouter } from "./modules/payments/pg1/pg1.callback.routes.js";
import { payinRoutesEnabled } from "./modules/payments/payinGateways.js";

import { notFound, errorHandler } from "./middlewares/error.middleware.js";
import { getAppConfig } from "./config/env.js";

const { environment } = getAppConfig();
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

      if (!origin) {
        return callback(null, true);
      }

      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      // In development, allow any localhost or 127.0.0.1 port (e.g. 5173, 5174, 5175, etc.)
      if (
        environment === "development" &&
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
      ) {
        return callback(null, true);
      }

      return callback(null, false);
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key", "X-KYC-Consent-Version"],
  }),
);

app.use(express.json({ limit: "16kb" }));

app.use("/api/health", healthRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/users", userRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/kyc", kycRoutes);
if (process.env.PRICING_PREVIEWS_ENABLED === "true") {
  app.use("/api/pricing", pricingPreviewRoutes);
}
// Receipt is authenticated independently of the customer JWT. Keep accepting
// callbacks for outstanding payments even when new checkout is disabled.
app.use("/api/payments/callbacks", createPg1CallbackRouter());
// Explicit opt-in. Provider initiation has its own separate readiness checks.
if (payinRoutesEnabled()) {
  app.use("/api/payments", createSilverPg5Router());
}

app.use(notFound);
app.use(errorHandler);

export default app;
