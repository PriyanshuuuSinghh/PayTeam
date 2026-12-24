import {
  getAppConfig,
  getOtpConfig,
  getRedisConfig,
  validateProductionIntegrations,
} from "./config/env.js";
import { payinRoutesEnabled, assertProductionPayinConfiguration } from "./modules/payments/payin/payinGateways.js";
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

export async function checkStartup(model, db, env = process.env) {
  await model.assertSessionSchema();
  const workers = {
    settlement: payinRoutesEnabled(env),
    payout: env.NIXASOFT_DMT_PAYOUT_ENABLED === "true",
  };
  if (getAppConfig(env).environment !== "production" || (!workers.settlement && !workers.payout && env.NIXASOFT_DMT_STATUS_CHECK_ENABLED !== "true"))
    return workers;

  // Both workers validate provenance and customer evidence per transaction.
  if (workers.settlement) {
    await db.execute(
      `SELECT status, calculation_snapshot, provider_response, completed_at
       FROM payment_transactions LIMIT 0`,
    );
  }
  if (workers.payout || env.NIXASOFT_DMT_STATUS_CHECK_ENABLED === "true") {
    await db.execute(
      `SELECT d.state, d.status_check_attempts, d.next_status_check_at, d.submission_key, d.submission_started_at, d.lease_until,
              r.debit_entry_id, x.encrypted_payload, q.snapshot, c.funding_mode
       FROM payout_dispatch_outbox d
       JOIN payouts p ON p.id=d.payout_id
       JOIN payout_reservations r ON r.payout_id=p.id
       JOIN dmt_payout_dispatch_details x ON x.payout_id=p.id
       JOIN payout_quotes q ON q.id=p.quote_id
       JOIN dmt_payout_request_claims c ON c.quote_id=q.id LIMIT 0`,
    );
  }
  return workers;
}

async function start() {
  try {
    const appConfig = getAppConfig();
    assertProductionPayinConfiguration();
    const signaturePolicy = assertDigiLockerSignaturePolicy(process.env);
    getRedisConfig();
    getOtpConfig();
    validateProductionIntegrations();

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
        await import("./modules/payments/payout/transfer/dmtPayoutPolicy.js");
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
    }
    if (workers.payout || process.env.NIXASOFT_DMT_STATUS_CHECK_ENABLED === "true") {
      const { createDmtPayoutWorker } =
        await import("./modules/payments/payout/dispatch/dmtPayoutWorker.js");
      dmtPayoutWorker = createDmtPayoutWorker({ db: pool });
    }
    if (process.env.BBPS_STATUS_ENABLED === "true") {
      const { createBbpsStatusWorker } = await import("./modules/payments/bbps/bbpsStatusWorker.js");
      bbpsStatusWorker = createBbpsStatusWorker({ db: pool });
    }
    const server = app.listen(port, () => {
      settlementWorker?.start();
      dmtPayoutWorker?.start();
      bbpsStatusWorker?.start();
      console.log(
        `${appConfig.name} API listening on port ${port}; database connection verified`,
      );
    });

    server.once("close", () => {
      void settlementWorker?.stop();
      void dmtPayoutWorker?.stop();
      void bbpsStatusWorker?.stop();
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
    server.close(async (serverError) => {
      await Promise.allSettled([
        stoppedWorker,
        stoppedDmtWorker,
        stoppedBbpsWorker,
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
