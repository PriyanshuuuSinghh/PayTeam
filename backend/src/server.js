import {
  getAppConfig,
  getOtpConfig,
  getRedisConfig,
  validateProductionIntegrations,
} from "./config/env.js";
import { payinRoutesEnabled, assertProductionPayinConfiguration } from "./modules/payments/payin/payinGateways.js";
import { developmentVerificationFeeWaiver } from "./modules/payments/payout/dmtVerificationBilling.js";
import { fileURLToPath } from "url";

import { getAuthConfig } from "./config/auth.js";
import { assertDigiLockerSignaturePolicy } from "./modules/kyc/document-verification/digilocker/digilocker.signatureConfig.js";
import { assertIdentityEncryptionConfiguration } from "./modules/kyc/document-verification/shared/identityData.crypto.js";
import { assertProviderSessionEncryptionConfiguration } from "./modules/kyc/document-verification/shared/providerSession.crypto.js";
import { assertBankAccountEncryptionConfiguration } from "./modules/kyc/bank-details/bankAccountEncryption.js";

let pool;
let redisConnection;
let settlementWorker;
let dmtPayoutWorker;
let bbpsStatusWorker;
let developmentPayoutTimer;
let developmentPayoutWork;

export async function checkStartup(model, db, env = process.env) {
  await model.assertSessionSchema();
  const workers = {
    settlement: payinRoutesEnabled(env),
    payout: env.NIXASOFT_DMT_PAYOUT_ENABLED === "true",
  };
  if (getAppConfig(env).environment !== "production" || (!workers.settlement && !workers.payout))
    return workers;

  // Imported jobs have no trusted origin marker. Never start an automatic
  // sweep against development evidence or a pre-existing actionable backlog.
  await model.assertNoDevelopmentUnverifiedRecords();
  if (workers.settlement) {
    const [jobs] = await db.execute(
      `SELECT 1 FROM payment_transactions
       WHERE status IN ('PENDING','INITIATED')
          OR (status='SUCCESS' AND JSON_UNQUOTE(JSON_EXTRACT(provider_response,
             '$.settlementStatus'))='AWAITING_RELEASE') LIMIT 1`,
    );
    if (jobs.length) throw new Error("Review existing payment jobs before enabling settlement");
  }
  if (workers.payout) {
    const [jobs] = await db.execute(
      `SELECT 1 FROM payout_dispatch_outbox
       WHERE state IN ('READY','LEASED','SUBMITTING') LIMIT 1`,
    );
    if (jobs.length) throw new Error("Review existing payout jobs before enabling dispatch");
  }
  return workers;
}

async function start() {
  try {
    const appConfig = getAppConfig();
    assertProductionPayinConfiguration();
    developmentVerificationFeeWaiver();
    const signaturePolicy = assertDigiLockerSignaturePolicy(process.env);
    getRedisConfig();
    getOtpConfig();
    validateProductionIntegrations();
    const { developmentPayoutSettings } =
      await import("./modules/payments/payout/dmtDevelopmentPayout.js");
    developmentPayoutSettings(process.env);

    // Import connection modules only after env.js has loaded backend/.env and
    // non-secret configuration validation has completed. Their top-level
    // initialization can otherwise fail before start() handles the error.
    const database = await import("./config/db.js");
    pool = database.default;
    const redis = await import("./config/redis.js");
    redisConnection = redis.default;

    database.getDatabaseConfig();

    assertIdentityEncryptionConfiguration(process.env);
    assertProviderSessionEncryptionConfiguration();
    assertBankAccountEncryptionConfiguration();

    // Validate auth configuration early
    getAuthConfig();

    // Load routes only after dotenv has populated the environment. DigiLocker selects
    // its real or mock provider and registers the mock-only route during module load.
    const { default: app } = await import("./app.js");

    // Verify DB connection before starting server
    await database.verifyDatabaseConnection();
    const { default: digilockerModel } =
      await import("./modules/kyc/document-verification/digilocker/digilocker.model.js");
    const workers = await checkStartup(digilockerModel, pool);
    const port = appConfig.port;

    const { default: digilockerProvider } =
      await import("./modules/kyc/document-verification/digilocker/digilocker.provider.js");
    const { getLiveKycConfig } = await import("./modules/kyc/liveKycConfig.js");
    const aadhaarMode = getLiveKycConfig()?.aadhaarTrustMode || "disabled";
    console.info(
      `${appConfig.name} DigiLocker provider: ${digilockerProvider.mode}; Aadhaar trust mode: ${aadhaarMode}; PAN XML signature policy: ${signaturePolicy.mode}`,
    );
    if (aadhaarMode === "idto_provider")
      console.warn(
        "Aadhaar relies on the authorized IDTO response. Independent XML signature verification is not performed.",
      );
    if (signaturePolicy.developmentOnly) {
      console.warn(
        "PAN XML verification results will be marked development-only and cryptographically unverified",
      );
    }

    if (workers.settlement) {
      const { createPayinWorker } =
        await import("./modules/payments/payin/payin.service.js");
      settlementWorker = createPayinWorker(pool);
    }
    if (workers.payout) {
      const { configuredDmtPayoutPolicy } =
        await import("./modules/payments/payout/dmtPayoutPolicy.js");
      const allowedModes =
        process.env.DMT_PAYOUT_ALLOWED_MODES?.split(",")
          .map((value) => value.trim())
          .filter(Boolean) || [];
      if (
        !allowedModes.length ||
        allowedModes.some(
          (mode) => !configuredDmtPayoutPolicy(process.env, mode),
        )
      ) {
        throw new Error(
          "DMT payout policy and allowed modes must be configured before enabling payout",
        );
      }
      const { createDmtPayoutWorker } =
        await import("./modules/payments/payout/dmtPayoutWorker.js");
      dmtPayoutWorker = createDmtPayoutWorker({ db: pool });
      if (developmentPayoutSettings(process.env)) {
        const { createDevelopmentPayoutService } =
          await import("./modules/payments/payout/dmtDevelopmentPayout.js");
        const { configuredDmtPayoutProvider } =
          await import("./modules/payments/payout/dmtPayoutExecution.js");
        const devPayout = createDevelopmentPayoutService({
          db: pool,
          provider: configuredDmtPayoutProvider(),
          policyForMode: (mode) => configuredDmtPayoutPolicy(process.env, mode),
        });
        const sweep = () => {
          if (!developmentPayoutWork)
            developmentPayoutWork = devPayout
              .sweep()
              .catch((error) =>
                console.error(
                  "DMT development payout recovery failed",
                  error?.code || "RECOVERY_ERROR",
                ),
              )
              .finally(() => {
                developmentPayoutWork = null;
              });
        };
        developmentPayoutTimer = {
          start() {
            sweep();
            const timer = setInterval(sweep, 30000);
            timer.unref?.();
            this.timer = timer;
          },
          async stop() {
            clearInterval(this.timer);
            await developmentPayoutWork;
          },
        };
      }
    }
    if (process.env.BBPS_STATUS_ENABLED === "true") {
      const { createBbpsStatusWorker } =
        await import("./modules/payments/credit-card-bill-2/bbpsStatusWorker.js");
      bbpsStatusWorker = createBbpsStatusWorker({ db: pool });
    }
    const server = app.listen(port, () => {
      settlementWorker?.start();
      dmtPayoutWorker?.start();
      bbpsStatusWorker?.start();
      developmentPayoutTimer?.start();
      console.log(
        `${appConfig.name} API listening on port ${port}; database connection verified`,
      );
    });

    server.once("close", () => {
      void settlementWorker?.stop();
      void dmtPayoutWorker?.stop();
      void bbpsStatusWorker?.stop();
      void developmentPayoutTimer?.stop();
    });
    return server;
  } catch (error) {
    console.error(
      `${process.env.APP_NAME || "PayTeam"} startup failed:`,
      error.message,
    );
    // Ensure pool is closed if it was created
    await pool?.end().catch(() => {});
    process.exitCode = 1;
    return null;
  }
}

function installGracefulShutdown(server) {
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(
      `${process.env.APP_NAME || "PayTeam"} received ${signal}; shutting down`,
    );
    const stoppedWorker = settlementWorker?.stop();
    const stoppedDmtWorker = dmtPayoutWorker?.stop();
    const stoppedBbpsWorker = bbpsStatusWorker?.stop();
    const stoppedDevPayoutWorker = developmentPayoutTimer?.stop();
    server.close(async (serverError) => {
      await Promise.allSettled([
        stoppedWorker,
        stoppedDmtWorker,
        stoppedBbpsWorker,
        stoppedDevPayoutWorker,
      ]);
      const results = await Promise.allSettled([
        pool?.end(),
        redisConnection?.closeRedisConnection(),
      ]);
      if (
        serverError ||
        results.some((result) => result.status === "rejected")
      ) {
        process.exitCode = 1;
      }
    });
  };

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

// Start server only when this file is executed directly (not imported)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  start().then((server) => {
    if (server) installGracefulShutdown(server);
  });
}

export { start, installGracefulShutdown };
export default { start, installGracefulShutdown };
