import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import mysql from "mysql2/promise";

const executable = process.env.PAYOUT_TEST_MYSQLD;
const fixtureRoot = process.env.PAYOUT_TEST_FIXTURE_ROOT;
const backend = fileURLToPath(new URL("../", import.meta.url));
const payoutMigration = "020_payout_wallet_debits.sql";
const safetyMigration = "021_payout_reservations_and_dispatch.sql";
const eligibilityMigration = "022_payout_eligibility_journal.sql";
const quoteMigration = "023_payout_confirmation_quotes.sql";
const transferPricingMigration = "024_scheme_transfer_pricing.sql";
const transferServicesMigration = "025_scheme_transfer_services.sql";
const dmtOperatorMigration = "026_dmt_operator_pricing.sql";
const accountVerificationMigration = "027_dmt_account_verification.sql";
const savedRecipientMigration = "028_payer_saved_recipient_numbers.sql";
const verificationWorkflowMigration = "029_dmt_verification_workflow.sql";
const catalogueDestinationMigration = "030_dmt_catalogue_bank_destinations.sql";
const verificationAcceptanceMigration = "031_dmt_verification_acceptance.sql";
const recipientRegistrationMigration = "032_dmt_recipient_registration.sql";
const feeIndependentVerificationMigration =
  "033_dmt_fee_independent_verification.sql";
const savedBankIdentityMigration = "034_dmt_saved_bank_identity.sql";
const liveAvailabilityMigration = "035_scheme_service_live_availability.sql";
const verificationWalletChargeMigration =
  "036_dmt_verification_wallet_charge.sql";
const verificationLedgerSourceMigration =
  "037_dmt_verification_ledger_source.sql";
const dmtPayoutDispatchMigration = "038_dmt_payout_dispatch_details.sql";
const dmtDevelopmentPayoutMigration =
  "039_dmt_development_unfunded_payouts.sql";
const dmtDevelopmentBudgetMigration = "040_dmt_development_payout_budget.sql";
const dmtRequestClaimsMigration = "041_dmt_payout_request_claims.sql";
const dmtAdminReconciliationMigration =
  "042_dmt_payout_admin_reconciliation.sql";
const laterMigrations = [
  "047_bbps_credit_card_catalogue.sql",
  "048_bbps_payment_orders.sql",
  "049_bbps_wallet_ledger_source.sql",
  "050_bbps_coin_ledger_source.sql",
  "051_service_catalogue_defaults.sql",
  "052_security_logs.sql",
  "053_security_log_hardening.sql",
  "054_dmt_v3_recipients.sql",
];
const dmtBankRetriesMigration = "043_dmt_bank_verification_retries.sql";

async function fixturePayoutPolicy(db, versionId = "1") {
  const [[mapping]] =
    await db.query(`SELECT CAST(s.id AS CHAR) AS serviceId, CAST(o.id AS CHAR) AS operatorId
    FROM services s CROSS JOIN operators o WHERE s.code = 'Payout' AND o.code = 'UPI'`);
  await db.query("UPDATE services SET status = 1 WHERE code = 'Payout'");
  await db.execute(
    `INSERT INTO service_operators (service_id, operator_id, status) VALUES (?, ?, 1)
    ON DUPLICATE KEY UPDATE status = 1`,
    [mapping.serviceId, mapping.operatorId],
  );
  await db.execute(
    "INSERT INTO scheme_services (scheme_version_id, service_id, status) VALUES (?, ?, 1)",
    [versionId, mapping.serviceId],
  );
  await db.execute(
    `INSERT INTO scheme_operator_pricing (scheme_version_id, service_id, operator_id, charge, cashback)
    VALUES (?, ?, ?, '{"type":"disabled"}', '{"type":"disabled"}')`,
    [versionId, mapping.serviceId, mapping.operatorId],
  );
  await db.execute(
    "UPDATE scheme_versions SET status = 'published', published_by = 2, published_at = UTC_TIMESTAMP() WHERE id = ?",
    [versionId],
  );
  return {
    ...mapping,
    serviceCode: "Payout",
    revision: "synthetic-test-only",
    quoteTtlSeconds: 120,
    minPrincipalPaise: "1",
    maxPrincipalPaise: "999999999999999999",
    windows: [
      {
        seconds: 3600,
        maxCount: 1000,
        maxPrincipalPaise: "999999999999999999",
        statuses: ["PENDING", "UNKNOWN", "SUCCESS"],
      },
    ],
    assessEligibility: () => true,
    calculateFees: () => ({ feePaise: "0", taxPaise: "0", discountPaise: "0" }),
  };
}

async function seedWallets(db) {
  await db.query(`INSERT INTO users (id, name, email, mobile, role_id, scheme_id, password_hash) VALUES
    (11, 'Fixture Finance Admin', 'fixture-finance@example.test', '+919999900011', 1, NULL, 'fixture-auth-hash'),
    (2, 'Wallet owner', 'owner@example.test', '+919999999992', 2, 1, 'fixture-auth-hash'),
    (3, 'Other owner', 'other@example.test', '+919999999993', 2, 1, 'fixture-auth-hash'),
    (4, 'Rollback owner', 'rollback@example.test', '+919999999994', 2, 1, 'fixture-auth-hash')`);
  await db.query(
    "INSERT INTO user_wallets (user_id, mainbalance) VALUES (2, 100), (3, 5), (4, 25)",
  );
}

const ciFixture =
  process.env.GITHUB_ACTIONS === "true" &&
  process.env.PAYTEAM_PAYOUT_DISPOSABLE_MYSQL === "1";

async function startLocalMysql() {
  const dataDir = await mkdtemp(join(fixtureRoot, "payout-mysql-"));
  const initialized = spawnSync(
    executable,
    [
      "--no-defaults",
      "--initialize-insecure",
      "--innodb-buffer-pool-size=32M",
      `--datadir=${dataDir}`,
      `--log-error=${join(dataDir, "init.log")}`,
    ],
    { windowsHide: true, encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(
    initialized.status,
    0,
    initialized.error?.message || `See ${join(dataDir, "init.log")}`,
  );

  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  const daemon = spawn(
    executable,
    [
      "--no-defaults",
      `--datadir=${dataDir}`,
      `--port=${port}`,
      "--bind-address=127.0.0.1",
      "--mysqlx=OFF",
      "--innodb-buffer-pool-size=32M",
      "--default-time-zone=+00:00",
      "--sql-require-primary-key=ON",
      `--log-error=${join(dataDir, "mysql.log")}`,
    ],
    { windowsHide: true, stdio: "ignore" },
  );

  return { port, daemon, password: "" };
}

test(
  "payout persistence on disposable MySQL with checked-in migrations",
  {
    skip:
      !ciFixture && (!executable || !fixtureRoot)
        ? "set PAYOUT_TEST_MYSQLD and PAYOUT_TEST_FIXTURE_ROOT"
        : false,
    timeout: 180_000,
  },
  async (t) => {
    await import("../src/modules/auth/setupEnv.js");
    const { port, daemon, password } = ciFixture
      ? { port: 3319, password: "payteam-disposable-payout-only" }
      : await startLocalMysql();
    const options = {
      host: "127.0.0.1",
      port,
      password,
      user: "root",
      timezone: "Z",
      supportBigNumbers: true,
      bigNumberStrings: true,
    };
    let setup, db;
    t.after(async () => {
      try {
        await db?.end();
        await setup?.end();
      } finally {
        if (daemon && daemon.exitCode === null && daemon.signalCode === null)
          daemon.kill();
      }
    });
    for (let attempt = 0; !setup && attempt < 80; attempt += 1) {
      setup = await mysql.createConnection(options).catch(() => null);
      if (!setup) await delay(200);
    }
    assert.ok(setup, "Disposable payout MySQL did not start");
    const [[{ version }]] = await setup.query("SELECT VERSION() AS version");
    t.diagnostic(`Oracle MySQL ${version}`);
    await setup.query("CREATE DATABASE payteam_kyc");
    Object.assign(process.env, {
      DB_HOST: options.host,
      DB_PORT: String(port),
      DB_NAME: "payteam_kyc",
      DB_USER: options.user,
      DB_PASSWORD: password,
      DB_SSL_CA: "",
    });
    const migrated = spawnSync(process.execPath, ["database/migrate.js"], {
      cwd: backend,
      env: process.env,
      windowsHide: true,
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(
      migrated.status,
      0,
      migrated.error?.message || migrated.stderr,
    );
    db = mysql.createPool({
      ...options,
      database: "payteam_kyc",
      connectionLimit: 4,
    });
    const { createMysqlPaymentRepository } =
      await import("../src/modules/payments/mysqlPayment.repository.js");
    const { approveFixtureKyc } =
      await import("../src/modules/kyc/productionKyc.fixture.js");
    const unconfiguredRepository = createMysqlPaymentRepository(db);
    const fixtureProofs = new Map();
    await seedWallets(db);
    await t.test(
      "V3 recipient registration is concurrent and payer scoped",
      async () => {
        const { recipientRepository } =
          await import("../src/modules/payments/payout/v3/recipient.repository.js");
        const contacts = recipientRepository(db);
        const input = {
          recipientNumber: "0123456789",
          fullName: "Sample Recipient",
        };
        const [first, retry] = await Promise.all([
          contacts.register(2, input),
          contacts.register(2, input),
        ]);
        assert.deepEqual(first, retry);
        assert.equal(first.recipientNumber, input.recipientNumber);
        assert.equal(await contacts.byId(3, first.recipientId), null);
        assert.equal(await contacts.byNumber(3, input.recipientNumber), null);
        const other = await contacts.register(3, input);
        assert.notEqual(other.recipientId, first.recipientId);
        assert.deepEqual(await contacts.byId(2, first.recipientId), first);
      },
    );
    await db.query("UPDATE user_wallets SET mainbalance = 0");
    await db.query(
      "INSERT INTO scheme_versions (id, scheme_id, version_number, created_by) VALUES (1, 1, 1, 2)",
    );
    const { PAYIN_OPERATOR_CODES } =
      await import("../src/modules/schemes/serviceCatalogue.js");
    const payinServices = ["Silver 1", "Diamond 3", "Silver 5"];
    await db.query(
      "UPDATE payment_gateway_configs SET enabled=1 WHERE gateway_code IN ('SILVER_PG_1','SILVER_PG_2','SILVER_PG_5')",
    );
    await db.query("UPDATE services SET status=1 WHERE code IN (?)", [
      payinServices,
    ]);
    await db.query(
      "INSERT INTO operators (code,name,operator_type,status) VALUES ('CORPORATE','Corporate','CARD_NETWORK',1) ON DUPLICATE KEY UPDATE status=1",
    );
    await db.query(
      "INSERT INTO scheme_services (scheme_version_id,service_id,status) SELECT 1,id,1 FROM services WHERE code IN (?)",
      [payinServices],
    );
    await db.query(
      `INSERT INTO service_operators (service_id,operator_id,status)
    SELECT s.id,o.id,1 FROM services s CROSS JOIN operators o WHERE s.code IN (?) AND o.code IN (?)
    ON DUPLICATE KEY UPDATE status=1`,
      [payinServices, PAYIN_OPERATOR_CODES],
    );
    await db.query(
      `INSERT INTO scheme_operator_pricing (scheme_version_id,service_id,operator_id,charge,cashback,instant_charge)
    SELECT 1,s.id,o.id,IF(o.code='VISA','{"type":"flat","value":"4.00"}','{"type":"flat","value":"2.00"}'),
      '{"type":"disabled"}','{"type":"flat","value":"1.00"}'
    FROM services s CROSS JOIN operators o WHERE s.code IN (?) AND o.code IN (?)`,
      [payinServices, PAYIN_OPERATOR_CODES],
    );
    const payoutPolicy = await fixturePayoutPolicy(db);
    for (const id of ["3", "4"]) await approveFixtureKyc(db, id, 11);
    await t.test(
      "reviewed onboarding writes evidence accepted after an administrator approves it",
      async (context) => {
        const { loadReviewedKycFixture, productionEnv, documentFixture } =
          await import("../src/modules/kyc/productionKyc.fixture.js");
        loadReviewedKycFixture();
        const settings = {
          ...productionEnv,
          APP_ENV: "development",
          NODE_ENV: "development",
          KYC_IDENTITY_ENCRYPTION_ACTIVE_KEY_VERSION: "1",
          KYC_IDENTITY_DEV_ENCRYPTION_KEY_V1: Buffer.alloc(32, 13).toString(
            "base64",
          ),
        };
        const previous = { ...process.env };
        Object.assign(process.env, settings);
        context.after(() => {
          for (const key of Object.keys(settings)) {
            if (previous[key] === undefined) delete process.env[key];
            else process.env[key] = previous[key];
          }
        });
        const { default: pool } = await import("../src/config/db.js");
        context.mock.method(pool, "getConnection", () => db.getConnection());
        const { initKycCaseForUser } =
          await import("../src/modules/users/user.model.js");
        const { completeStep1 } =
          await import("../src/modules/kyc/basic-details/basicDetails.model.js");
        const { createDigilockerModel } =
          await import("../src/modules/kyc/document-verification/digilocker/digilocker.model.js");
        const { createDigilockerStateStore } =
          await import("../src/modules/kyc/document-verification/digilocker/digilockerStateStore.js");
        const { persistVerifiedIdentity } =
          await import("../src/modules/kyc/document-verification/aadhaar/aadhaar.model.js");
        const { createPanModel } =
          await import("../src/modules/kyc/document-verification/pan/pan.model.js");
        const bank =
          await import("../src/modules/kyc/bank-details/bankDetails.model.js");
        const { completeStep5 } =
          await import("../src/modules/kyc/media/media.model.js");
        const { acceptAgreement } =
          await import("../src/modules/kyc/agreement/agreement.service.js");
        const { submitKycApplication } =
          await import("../src/modules/kyc/submission/submission.service.js");
        const { approveKycApplication } =
          await import("../src/modules/admin/kyc/adminKyc.service.js");
        const { requireFinancialKyc } =
          await import("../src/modules/kyc/financialEligibility.js");
        const userId = "2";
        const caseId = await initKycCaseForUser(
          { userId, actorId: userId },
          db,
        );
        // Synthetic verified inputs at the OTP, IDTO, bank and media boundaries.
        await completeStep1(db, caseId);
        const digi = createDigilockerModel({ dbPool: db });
        const sessions = createDigilockerStateStore({ dbPool: db });
        const auth = sessions.prepareAuthorizationState();
        await digi.createPendingVerification(userId, "aadhaar", auth);
        await sessions.saveInitiationResponse(auth.sessionId, {
          status: "success",
          code: "1000",
        });
        const attempt = await sessions.consumeAuthorizationState(auth.state, {
          code: "test-code",
          codeVerifier: "a".repeat(43),
        });
        assert.ok(attempt);
        const verifiedName = "Wallet owner";
        await digi.completeVerification({
          ...attempt,
          verifiedName,
          aadhaarTrustMode: productionEnv.PAYTEAM_AADHAAR_TRUST_MODE,
          maskedIdentifier: "XXXXXXXX1234",
          persistIdentity: (connection, identity) =>
            persistVerifiedIdentity(connection, {
              ...identity,
              aadhaarMaskedIdentifier: "XXXXXXXX1234",
              dateOfBirth: "1990-01-01",
              address: [{ vtc: "Test", state: "Test" }],
            }),
        });
        const pan = createPanModel({ dbPool: db });
        const pending = await pan.createPendingVerification(userId, {
          aadhaarVerifiedName: verifiedName,
        });
        await pan.completeVerification({
          ...pending,
          aadhaarVerifiedName: verifiedName,
          verifiedName,
          panNumber: "ABCDE1234F",
          maskedIdentifier: "XXXXX1234F",
        });
        await bank.insertBankAccount(db, caseId, {
          accountHolderName: verifiedName,
          bankName: "Fixture Bank",
          ifscCode: "TEST0000123",
          encryptedAccountNumber: "fixture",
          accountNumberLast4: "1234",
          providerReference: "fixture-bank",
        });
        await bank.completeStep4(db, caseId);
        await completeStep5(db, caseId);
        const { code, version } = documentFixture.agreement;
        await acceptAgreement(userId, {
          accepted: true,
          agreementCode: code,
          agreementVersion: version,
        });
        await submitKycApplication(userId);
        await assert.rejects(requireFinancialKyc(db, userId), {
          code: "FINANCIAL_KYC_REQUIRED",
        });
        await approveKycApplication(String(caseId), "11");
        const queries = [];
        const checked = await requireFinancialKyc(
          {
            execute(sql, args) {
              queries.push(sql);
              return db.execute(sql, args);
            },
          },
          userId,
        );
        assert.equal(checked.kycId, String(caseId));
        assert.equal(queries.length, 1);
        assert.doesNotMatch(queries[0], /kyc_verifications|kyc_steps/);
      },
    );
    await t.test(
      "Silver PG1 initiates both settlement modes through NixaSoft once per checkout",
      async (context) => {
        process.env.BANK_ACCOUNT_ENCRYPTION_KEY = Buffer.alloc(32, 21).toString(
          "base64",
        );
        context.after(() => {
          delete process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
        });
        const { createPayinService } =
          await import("../src/modules/payments/payin/payin.service.js");
        const env = {
          APP_ENV: "production",
          NODE_ENV: "production",
          PAYTEAM_PAYIN_ROUTES_ENABLED: "true",
          NIXASOFT_SILVER_PG_1_ENABLED: "true",
          NIXASOFT_SILVER_PG_1_API_TOKEN: "synthetic-pg1-token",
          NIXASOFT_SILVER_PG_1_CHECKOUT_ALLOWED_HOSTS: "checkout.example.test",
          NIXASOFT_SILVER_PG_1_REDIRECT_URL:
            "https://merchant.example.test/user/payments/invoice",
          NIXASOFT_SILVER_PG_1_STATUS_SERVICE: "fixture-status",
          NIXASOFT_SILVER_PG_1_SETTLEMENT_CONFIRMED: "true",
          PAYTEAM_PG1_CALLBACK_PRICING: "true",
          PAYTEAM_PG1_CHECKOUT_METHODS_CONFIRMED: "true",
          PAYTEAM_PG1_CALLBACK_METHODS_CONFIRMED: "true",
          PAYTEAM_PG1_CORPORATE_SUBTYPES: "business,commercial",
          PAYTEAM_PG1_PROVIDER_MODE_MAP: "{}",
          PAYTEAM_PG1_MIN_AMOUNT: "100",
          PAYTEAM_PG1_MAX_AMOUNT: "5000",
          PAYTEAM_PG1_T1_MIN_DELAY_HOURS: "24",
        };
        const gatewayCode = "SILVER_PG_1";
        const sent = [];
        context.mock.method(globalThis, "fetch", async (url, options) => {
          const body = JSON.parse(options.body);
          const [[row]] = await db.execute(
            "SELECT status FROM payment_transactions WHERE request_id=?",
            [body.requestId],
          );
          sent.push({ url, options, body, status: row?.status });
          return Response.json({
            statuscode: "TXN",
            order_id: "fixture-order-" + sent.length,
            amount: body.amount,
            payment_link: "https://checkout.example.test/pay/" + sent.length,
          });
        });
        const service = createPayinService(db, { env });
        const userId = "2";
        const gateways = await service.listGateways({ userId });
        assert.deepEqual(
          gateways.map((item) => item.gatewayCode),
          [gatewayCode],
        );
        for (const settlementType of ["INSTANT", "T_PLUS_1"]) {
          const input = {
            userId,
            gatewayCode,
            settlementType,
            amount: "1001.00",
          };
          const quote = await service.preview(input);
          assert.equal(quote.methods.length, PAYIN_OPERATOR_CODES.length);
          const request = {
            ...input,
            pricingFingerprint: quote.pricingFingerprint,
            idempotencyKey: "fixture-pg1-" + settlementType,
          };
          const payment = await service.initiate(request);
          assert.equal(payment.status, "PENDING");
          assert.equal(
            payment.payment_url,
            "https://checkout.example.test/pay/" + sent.length,
          );
          const { url, options, body, status } = sent.at(-1);
          assert.equal(status, "INITIATED");
          assert.equal(
            url,
            "https://api.nixasoft.in/api/service/payin/nixa-silver-1",
          );
          assert.equal(options.method, "POST");
          assert.equal(
            options.headers.apiToken,
            env.NIXASOFT_SILVER_PG_1_API_TOKEN,
          );
          assert.deepEqual(body, {
            beneficiaryName: "Wallet owner",
            mobileNumber: "9999999992",
            emailId: "owner@example.test",
            amount: input.amount,
            redirectUrl: env.NIXASOFT_SILVER_PG_1_REDIRECT_URL,
            surl: env.NIXASOFT_SILVER_PG_1_REDIRECT_URL,
            furl: env.NIXASOFT_SILVER_PG_1_REDIRECT_URL,
            requestId: payment.request_id,
          });
          const [[row]] = await db.execute(
            `SELECT status,provider_order_id,payment_link,calculation_snapshot
        FROM payment_transactions WHERE user_id=? AND gateway_code=? AND request_id=?`,
            [userId, gatewayCode, payment.request_id],
          );
          assert.equal(row.status, "PENDING");
          assert.equal(row.provider_order_id, payment.providerOrderId);
          assert.equal(row.payment_link, payment.payment_url);
          assert.equal(row.calculation_snapshot.settlementType, settlementType);
          assert.equal(
            (await service.initiate(request)).request_id,
            payment.request_id,
          );
        }
        assert.equal(sent.length, 2);
        assert.notEqual(sent[0].body.requestId, sent[1].body.requestId);
      },
    );
    const repo = createMysqlPaymentRepository(db, {
      payoutPolicy,
      verifyPayoutClearingEvidence: async ({ proofReference }) =>
        fixtureProofs.get(proofReference),
    });
    await t.test(
      "audited approval authorizes both services and a later revocation blocks both",
      async () => {
        const { createPayinRepository } =
          await import("../src/modules/payments/payin/payin.repository.js");
        const { currentPayoutTerms } =
          await import("../src/modules/payments/payout/payoutTerms.js");
        const connection = await db.getConnection();
        try {
          await connection.beginTransaction();
          const payin = createPayinRepository(connection);
          assert.equal((await payin.customerFor("2")).schemeId, "1");
          const quote = () =>
            currentPayoutTerms(
              connection,
              { userId: "2", beneficiaryId: "999" },
              payoutPolicy,
            );
          await assert.rejects(quote(), { code: "NOT_FOUND" });
          await connection.execute(`INSERT INTO kyc_status_history (case_id,old_status,new_status,actor_user_id)
        SELECT id,'approved','revoked',11 FROM kyc_cases WHERE user_id=2`);
          for (const attempt of [() => payin.customerFor("2"), quote])
            await assert.rejects(attempt(), {
              code: "FINANCIAL_KYC_REQUIRED",
              errors: [{ reason: "REVIEW_REQUIRED" }],
            });
        } finally {
          await connection.rollback();
          connection.release();
        }
      },
    );
    const quotes = new Map();
    function confirmationInput(data) {
      const key = JSON.stringify([
        data.user_id,
        data.beneficiary_id,
        data.amount_paise,
        data.idempotency_key,
      ]);
      if (!quotes.has(key))
        quotes.set(
          key,
          repo.issuePayoutQuote({
            userId: data.user_id,
            beneficiaryId: data.beneficiary_id,
            principalPaise: data.amount_paise,
          }),
        );
      return quotes
        .get(key)
        .then((quote) => ({
          userId: data.user_id,
          quoteId: quote.id,
          fingerprint: quote.fingerprint,
          idempotencyKey: data.idempotency_key,
        }));
    }
    const repository = {
      ...repo,
      async persistPayout(data) {
        return repo.confirmPayoutQuote(await confirmationInput(data));
      },
    };
    const findFixturePayout = (data) =>
      repo.findIdempotentPayout({
        operation: "PAYOUT",
        userId: data.user_id,
        idempotencyKey: data.idempotency_key,
      });
    assert.deepEqual(await repository.listBeneficiaries({ userId: "2" }), []);
    assert.equal(
      await repository.findIdempotentPayout({
        userId: "2",
        operation: "PAYOUT",
        idempotencyKey: "fixture-key",
      }),
      null,
    );

    async function postLegacyCredit(
      userId,
      requestId,
      amountPaise,
      cashbackPaise = "0",
    ) {
      await db.execute(
        `INSERT INTO payment_transactions (request_id, idempotency_key, idempotency_payload_hash, user_id,
      scheme_id, scheme_version_id, gateway_code, requested_amount_paise, payable_amount_paise, wallet_credit_paise,
      cashback_paise, status, provider_order_id, charge_snapshot, calculation_snapshot)
      VALUES (?, ?, REPEAT('a', 64), ?, 1, 1, 'SILVER_PG_5', ?, ?, ?, ?, 'PENDING', ?, '{}', '{}')`,
        [
          requestId,
          requestId,
          userId,
          amountPaise,
          amountPaise,
          amountPaise,
          cashbackPaise,
          `order-${requestId}`,
        ],
      );
      const callback = {
        requestId,
        orderId: `order-${requestId}`,
        gatewayCode: "SILVER_PG_5",
        status: "SUCCESS",
        authenticationVerified: true,
        amountPaise,
        fingerprint: createHash("sha256").update(requestId).digest("hex"),
        payload: {},
      };
      assert.equal(
        (await repository.processAddMoneyCallbackAtomically(callback)).credited,
        true,
      );
      assert.equal(
        (await repository.processAddMoneyCallbackAtomically(callback))
          .duplicate,
        true,
      );
      const [[principal]] = await db.execute(
        `SELECT CAST(l.id AS CHAR) AS id FROM wallet_ledger_entries l JOIN payment_transactions p ON p.id = l.payment_id
      WHERE p.request_id = ? AND l.entry_type = 'CREDIT'`,
        [requestId],
      );
      return principal.id;
    }

    function proof(
      userId,
      ledgerEntryId,
      amountPaise,
      evidenceKey = `clearing-${ledgerEntryId}`,
    ) {
      const proofReference = `fixture:${ledgerEntryId}`;
      fixtureProofs.set(proofReference, {
        userId,
        ledgerEntryId,
        amountPaise,
        evidenceKey,
        policyVersion: "synthetic-test-v1",
      });
      return { userId, ledgerEntryId, proofReference };
    }

    for (const [userId, amount] of [
      ["2", "10000"],
      ["3", "500"],
      ["4", "2500"],
    ]) {
      const entryId = await postLegacyCredit(
        userId,
        `fixture-opening-${userId}`,
        amount,
      );
      const evidence = proof(userId, entryId, amount);
      await assert.rejects(
        unconfiguredRepository.grantPayoutEligibility(evidence),
        { code: "NOT_CONFIGURED" },
      );
      assert.equal(
        (await repository.grantPayoutEligibility(evidence)).grantedPaise,
        amount,
      );
    }
    async function beneficiary(userId) {
      const created = await repository.createBeneficiary({
        userId,
        normalized: {
          gateway: "FIXTURE",
          providerReference: `provider-beneficiary-${userId}`,
          displayName: "Fixture beneficiary",
          maskedAccountReference: "ending in 1234",
          verificationStatus: "VERIFIED",
        },
      });
      return { ...created, user_id: userId };
    }
    const ownerBeneficiary = await beneficiary("2");
    const otherBeneficiary = await beneficiary("3");
    const rollbackBeneficiary = await beneficiary("4");
    const command = (fixture, suffix, amountPaise) => ({
      user_id: fixture.user_id,
      beneficiary_id: fixture.id,
      request_id: `fixture-request-${suffix}`,
      currency: "INR",
      idempotency_key: `fixture-key-${suffix}`,
      idempotency_payload_hash: "a".repeat(64),
      amount_paise: amountPaise,
    });
    async function balance(userId) {
      const [[row]] = await db.execute(
        "SELECT CAST(mainbalance AS CHAR) AS balance FROM user_wallets WHERE user_id = ?",
        [userId],
      );
      return row.balance;
    }
    async function ledger(userId) {
      const [rows] = await db.execute(
        `SELECT entry_type, payment_id, payout_id, CAST(amount AS CHAR) AS amount,
      CAST(balance_before AS CHAR) AS balance_before, CAST(balance_after AS CHAR) AS balance_after
      FROM wallet_ledger_entries WHERE user_id = ? AND (payment_id IS NULL OR payment_id NOT IN
        (SELECT id FROM payment_transactions WHERE request_id LIKE 'fixture-opening-%')) ORDER BY id`,
        [userId],
      );
      return rows;
    }
    async function funding(payoutId) {
      const [[row]] = await db.execute(
        `SELECT r.state AS reservation, r.debit_entry_id, d.state AS dispatch, d.submission_key,
      d.submission_started_at, d.final_evidence_reference FROM payout_reservations r JOIN payout_dispatch_outbox d USING (payout_id)
      WHERE payout_id = ?`,
        [payoutId],
      );
      return row;
    }
    async function events(payoutId) {
      const [rows] = await db.execute(
        "SELECT reason FROM payout_state_events WHERE payout_id = ? ORDER BY id",
        [payoutId],
      );
      return rows.map((row) => row.reason);
    }
    async function begin(payout) {
      const { leaseToken } = await repository.claimPayoutDispatch(
        payout.request_id,
      );
      const { submissionKey } = await repository.beginPayoutSubmission(
        payout.request_id,
        leaseToken,
      );
      assert.equal(submissionKey, (await funding(payout.id)).submission_key);
      return leaseToken;
    }
    async function expireLease(payoutId) {
      await db.execute(
        "UPDATE payout_dispatch_outbox SET lease_until = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE payout_id = ?",
        [payoutId],
      );
    }
    async function newWallet(userId) {
      await db.execute(
        `INSERT INTO users (id, name, email, mobile, role_id, scheme_id, password_hash)
      VALUES (?, 'Eligibility fixture', ?, ?, 2, 1, 'fixture-auth-hash')`,
        [
          userId,
          `d1-${userId}@example.test`,
          `+9199999${userId.padStart(5, "0")}`,
        ],
      );
      await db.execute("INSERT INTO user_wallets (user_id) VALUES (?)", [
        userId,
      ]);
      await approveFixtureKyc(db, userId, 11);
      return beneficiary(userId);
    }
    async function eligibilityTotal(userId) {
      const [[row]] = await db.execute(
        "SELECT CAST(COALESCE(SUM(delta_paise), 0) AS CHAR) AS paise FROM payout_eligibility_events WHERE user_id = ?",
        [userId],
      );
      return row.paise;
    }

    for (const number of [1, 2, 5]) {
      await t.test(
        "map-free Silver " +
          number +
          " verifies instruments before wallet posting and clearing",
        async (context) => {
          const { createPayinService } =
            await import("../src/modules/payments/payin/payin.service.js");
          const { createPayinRepository } =
            await import("../src/modules/payments/payin/payin.repository.js");
          const previousKey = process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
          process.env.BANK_ACCOUNT_ENCRYPTION_KEY = Buffer.alloc(
            32,
            21,
          ).toString("base64");
          context.after(() => {
            if (previousKey === undefined)
              delete process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
            else process.env.BANK_ACCOUNT_ENCRYPTION_KEY = previousKey;
          });
          const gatewayCode = "SILVER_PG_" + number;
          const provider = "NIXASOFT_" + gatewayCode + "_";
          const prefix = "PAYTEAM_PG" + number + "_";
          const env = {
            APP_ENV: "production",
            NODE_ENV: "production",
            PAYTEAM_PAYIN_ROUTES_ENABLED: "true",
            [provider + "ENABLED"]: "true",
            [provider + "API_TOKEN"]: "synthetic-token",
            [provider + "STATUS_SERVICE"]:
              number === 2 ? "Silver-3" : "fixture-status",
            [provider + "SETTLEMENT_CONFIRMED"]: "true",
            [number === 5
              ? "NIXASOFT_CHECKOUT_ALLOWED_HOSTS"
              : provider + "CHECKOUT_ALLOWED_HOSTS"]: "checkout.example.test",
            NIXASOFT_ADD_MONEY_REDIRECT_URL:
              "https://merchant.example.test/return",
            [prefix + "CHECKOUT_METHODS_CONFIRMED"]: "true",
            [prefix + "MIN_AMOUNT"]: "100",
            [prefix + "MAX_AMOUNT"]: "5000",
            ...(number === 1
              ? {
                  PAYTEAM_PG1_CALLBACK_PRICING: "true",
                  PAYTEAM_PG1_CALLBACK_METHODS_CONFIRMED: "true",
                  PAYTEAM_PG1_CORPORATE_SUBTYPES: "business,commercial",
                }
              : { [prefix + "STATUS_METHODS_CONFIRMED"]: "true" }),
            [prefix + "PAYOUT_CLEARING"]: JSON.stringify({
              field: "clearing_status",
              value: "CLEARED",
              operators: ["UPI", "VISA"],
              revision: "fixture-1",
            }),
          };
          // Synthetic HTTP only. The repository, pricing and ledgers use disposable MySQL.
          let evidence;
          context.mock.method(globalThis, "fetch", async (url, options) => {
            const body = JSON.parse(options.body);
            assert.equal(options.headers.Authorization, undefined);
            assert.equal(options.headers.apiToken, "synthetic-token");
            if (url.endsWith("/check-status")) {
              assert.deepEqual(body, { requestId: evidence.requestId });
              return Response.json(evidence);
            }
            assert.ok(url.endsWith("/payin/nixa-silver-" + number));
            evidence = {
              status: "SUCCESS",
              service: env[provider + "STATUS_SERVICE"],
              requestId: body.requestId,
              orderId: "order-" + body.requestId,
              amount: body.amount,
              charges: "1.00",
              settlement_amount: "100.00",
              utr: "test-" + body.requestId,
            };
            return Response.json({
              statuscode: "TXN",
              amount: body.amount,
              order_id: evidence.orderId,
              payment_link: "https://checkout.example.test/" + body.requestId,
            });
          });
          const service = createPayinService(db, { env });
          const payins = createPayinRepository(db, { env, gatewayCode });
          for (const settlementType of ["INSTANT", "T_PLUS_1"]) {
            const instant = settlementType === "INSTANT";
            const userId = String(900 + number * 2 + Number(instant));
            await newWallet(userId);
            const input = {
              userId,
              gatewayCode,
              settlementType,
              amount: "101.00",
            };
            const quote = await service.preview(input);
            const payment = await service.initiate({
              ...input,
              pricingFingerprint: quote.pricingFingerprint,
              idempotencyKey: "fixture-map-free-" + userId,
            });
            const requestId = payment.request_id;
            const refresh = () => service.refresh({ userId, requestId });
            Object.assign(
              evidence,
              instant
                ? { mode: "UPI", payment_mode: "" }
                : { mode: "CARD", payment_mode: "CARD", network: "VISA" },
            );
            evidence.clearing_status = "CLEARED";
            await assert.rejects(refresh(), {
              code: "PG5_RECONCILIATION_REQUIRED",
            });
            assert.equal(await balance(userId), "0.00");
            assert.deepEqual(await ledger(userId), []);
            assert.equal(await eligibilityTotal(userId), "0");

            delete evidence.clearing_status;
            if (instant) evidence.payment_mode = "UPI";
            else evidence.subtype = "consumer";
            const paid = await refresh();
            const operator = instant ? "UPI" : "VISA";
            const quoted = quote.methods.find(
              (m) => m.operator.code === operator,
            );
            const [[stored]] = await db.execute(
              "SELECT calculation_snapshot, provider_response FROM payment_transactions WHERE request_id=?",
              [requestId],
            );
            assert.equal(
              stored.calculation_snapshot.callbackOperatorPricing,
              true,
            );
            assert.equal(
              stored.provider_response.appliedPricing.operator.code,
              operator,
            );
            assert.equal(paid.paymentMethod, quoted.operator.name);
            assert.equal(paid.walletCredit, quoted.walletCredit);
            assert.equal(paid.walletCredit, instant ? "98.00" : "97.00");
            if (!instant) {
              assert.equal(await balance(userId), "0.00");
              assert.equal(
                await payins.releaseProviderT1({ requestId }),
                false,
              );
              await db.execute(
                "UPDATE payment_transactions SET completed_at=UTC_TIMESTAMP(3)-INTERVAL 25 HOUR WHERE request_id=?",
                [requestId],
              );
              assert.equal(await payins.releaseProviderT1({ requestId }), true);
              assert.equal(
                await payins.releaseProviderT1({ requestId }),
                false,
              );
            }
            assert.equal(await balance(userId), paid.walletCredit);
            assert.equal(await eligibilityTotal(userId), "0");
            evidence.clearing_status = "CLEARED";
            if (instant) evidence.payment_mode = "";
            else evidence.network = "RUPAY";
            await assert.rejects(refresh(), {
              verificationCause: "PG5_EVIDENCE_MISMATCH",
            });
            assert.equal(await eligibilityTotal(userId), "0");
            if (instant) evidence.payment_mode = "UPI";
            else evidence.network = "VISA";
            await refresh();
            await refresh();
            assert.equal(
              await eligibilityTotal(userId),
              instant ? "9800" : "9700",
            );
            assert.equal((await ledger(userId)).length, 1);
          }
        },
      );
    }

    await t.test(
      "legacy credit and cashback post with zero eligibility and duplicate clearing proof is rejected",
      async () => {
        const userId = "6";
        const owner = await newWallet(userId);
        const principal = await postLegacyCredit(
          userId,
          "fixture-principal-and-cashback",
          "10000",
          "500",
        );
        assert.equal(await balance(userId), "105.00");
        assert.equal(await eligibilityTotal(userId), "0");
        await assert.rejects(
          repository.persistPayout(command(owner, "no-proof", "1")),
          { code: "PAYOUT_ELIGIBILITY_INSUFFICIENT" },
        );
        const [[cashback]] = await db.execute(
          "SELECT CAST(id AS CHAR) AS id FROM wallet_ledger_entries WHERE user_id = ? AND entry_type = 'CASHBACK'",
          [userId],
        );
        await assert.rejects(
          repository.grantPayoutEligibility(proof(userId, cashback.id, "500")),
          { statusCode: 400 },
        );
        const approved = proof(
          userId,
          principal,
          "10000",
          "shared-clearing-event",
        );
        const grants = await Promise.all([
          repository.grantPayoutEligibility(approved),
          repository.grantPayoutEligibility(approved),
        ]);
        assert.deepEqual(grants.map((grant) => grant.replayed).sort(), [
          false,
          true,
        ]);
        assert.ok(grants.every((grant) => grant.grantedPaise === "10000"));
        await assert.rejects(
          repository.persistPayout(
            command(owner, "cashback-excluded", "10001"),
          ),
          { code: "PAYOUT_ELIGIBILITY_INSUFFICIENT" },
        );
        const second = await postLegacyCredit(
          userId,
          "fixture-distinct-credit",
          "10000",
        );
        await assert.rejects(
          repository.grantPayoutEligibility(
            proof(userId, second, "10000", "shared-clearing-event"),
          ),
          { code: "PAYOUT_PROOF_REUSED" },
        );
        assert.equal(await eligibilityTotal(userId), "10000");
      },
    );

    await t.test(
      "a signed MAIN debit consumes eligible funds and late proof covers only the unspent credit",
      async () => {
        const userId = "7";
        const owner = await newWallet(userId);
        const first = await postLegacyCredit(
          userId,
          "fixture-late-proof",
          "10000",
        );
        const [[{ payment_id: paymentId }]] = await db.execute(
          "SELECT payment_id FROM wallet_ledger_entries WHERE id = ?",
          [first],
        );
        async function debit(key, before, after, amount) {
          const connection = await db.getConnection();
          await connection.beginTransaction();
          try {
            await connection.execute(
              "SELECT user_id FROM user_wallets WHERE user_id = ? FOR UPDATE",
              [userId],
            );
            await connection.execute(
              `INSERT INTO wallet_ledger_entries (user_id, wallet_balance_type, entry_type, amount,
          balance_before, balance_after, payment_id, idempotency_key, reason) VALUES (?, 'MAIN', 'DEBIT', ?, ?, ?, ?, ?, 'FIXTURE_SPEND')`,
              [userId, amount, before, after, paymentId, key],
            );
            await connection.execute(
              "UPDATE user_wallets SET mainbalance = ? WHERE user_id = ?",
              [after, userId],
            );
            await connection.commit();
          } finally {
            await connection.rollback();
            connection.release();
          }
        }
        await debit("spent-before-proof", "100.00", "20.00", "80.00");
        await postLegacyCredit(userId, "fixture-unrelated-credit", "10000");
        assert.equal(
          (
            await repository.grantPayoutEligibility(
              proof(userId, first, "10000"),
            )
          ).grantedPaise,
          "2000",
        );
        await debit("spent-after-proof", "120.00", "110.00", "10.00");
        assert.equal(await eligibilityTotal(userId), "1000");
        const [spends] = await db.execute(
          "SELECT delta_paise FROM payout_eligibility_events WHERE user_id = ? AND kind = 'MAIN_DEBIT' ORDER BY id",
          [userId],
        );
        assert.deepEqual(
          spends.map((row) => row.delta_paise),
          ["0", "-1000"],
        );
        await assert.rejects(
          debit("spent-after-proof", "110.00", "100.00", "10.00"),
          { code: "ER_DUP_ENTRY" },
        );
        assert.equal(await balance(userId), "110.00");
        assert.equal(await eligibilityTotal(userId), "1000");

        await db.execute(
          "UPDATE user_wallets SET mainbalance = 111.00 WHERE user_id = ?",
          [userId],
        );
        await assert.rejects(
          repository.persistPayout(command(owner, "broken-history", "1")),
          { code: "PAYOUT_ELIGIBILITY_INCOMPLETE" },
        );
      },
    );

    await t.test(
      "dispute freezes grants and submission, while cancellation restores only the actual MAIN balance",
      async () => {
        const userId = "8";
        const owner = await newWallet(userId);
        const credit = await postLegacyCredit(
          userId,
          "fixture-disputed-credit",
          "10000",
        );
        const evidence = proof(userId, credit, "10000");
        await repository.grantPayoutEligibility(evidence);
        const { transaction: payout } = await repository.persistPayout(
          command(owner, "disputed", "4000"),
        );
        const { leaseToken } = await repository.claimPayoutDispatch(
          payout.request_id,
        );
        const dispute = {
          userId,
          ledgerEntryId: credit,
          disputeReference: "fixture-clearing-dispute",
        };
        const results = await Promise.all([
          repository.revokePayoutEligibility(dispute),
          repository.revokePayoutEligibility(dispute),
        ]);
        assert.deepEqual(results.map((result) => result.replayed).sort(), [
          false,
          true,
        ]);
        assert.equal(await eligibilityTotal(userId), "0");
        await assert.rejects(
          repository.beginPayoutSubmission(payout.request_id, leaseToken),
          { code: "PAYOUT_ELIGIBILITY_DISPUTED" },
        );
        await assert.rejects(repository.grantPayoutEligibility(evidence), {
          code: "PAYOUT_ELIGIBILITY_DISPUTED",
        });
        await repository.cancelUndispatchedPayout(payout.request_id);
        assert.equal(await balance(userId), "100.00");
        assert.equal(await eligibilityTotal(userId), "0");
        await assert.rejects(
          repository.persistPayout(command(owner, "frozen", "1")),
          { code: "PAYOUT_ELIGIBILITY_DISPUTED" },
        );
      },
    );

    await t.test(
      "owner scoping applies to beneficiary reads and writes and to payout reads",
      async () => {
        const listed = await repository.listBeneficiaries({ userId: "2" });
        assert.deepEqual(
          listed.map((row) => row.id),
          [ownerBeneficiary.id],
        );
        assert.equal(
          Object.hasOwn(listed[0], "provider_beneficiary_reference"),
          false,
        );
        assert.equal(
          await repository.findBeneficiaryForUser({
            userId: "3",
            beneficiaryId: ownerBeneficiary.id,
          }),
          null,
        );
        assert.equal(
          await repository.recordBeneficiaryVerification({
            userId: "3",
            beneficiaryId: ownerBeneficiary.id,
            normalizedResult: { status: "FAILED" },
          }),
          null,
        );
        await assert.rejects(
          repository.persistPayout({
            ...command(ownerBeneficiary, "cross-owner", "100"),
            user_id: "3",
          }),
          { code: "NOT_FOUND" },
        );
        assert.equal(await balance("3"), "5.00");
        assert.equal(
          await findFixturePayout({
            user_id: "3",
            idempotency_key: "fixture-key-cross-owner",
          }),
          null,
        );
      },
    );

    await t.test(
      "insufficient funds create neither a payout nor a debit",
      async () => {
        const attempt = command(otherBeneficiary, "insufficient", "501");
        await assert.rejects(repository.persistPayout(attempt), {
          code: "PAYOUT_INSUFFICIENT_FUNDS",
        });
        assert.equal(await findFixturePayout(attempt), null);
        assert.equal(await balance("3"), "5.00");
        assert.deepEqual(await ledger("3"), []);
      },
    );

    await t.test(
      "concurrent identical requests commit one owner-scoped payout and one debit",
      async () => {
        const attempt = command(ownerBeneficiary, "concurrent", "4051");
        const replay = { ...attempt, request_id: "fixture-second-request" };
        const results = await Promise.all([
          repository.persistPayout(attempt),
          repository.persistPayout(replay),
        ]);
        const winner = results.find((result) => result.created);
        assert.equal(results.filter((result) => result.created).length, 1);
        assert.equal(winner.fundsSecured, true);
        assert.deepEqual(results[0].transaction, results[1].transaction);
        const payout = winner.transaction;
        assert.equal(await balance("2"), "59.49");
        assert.deepEqual(await ledger("2"), [
          {
            entry_type: "DEBIT",
            payment_id: null,
            payout_id: payout.id,
            amount: "40.51",
            balance_before: "100.00",
            balance_after: "59.49",
          },
        ]);
        assert.deepEqual(
          await repository.findPayoutForUser({
            userId: "2",
            payoutId: payout.id,
          }),
          payout,
        );
        assert.equal(
          await repository.findPayoutForUser({
            userId: "3",
            payoutId: payout.id,
          }),
          null,
        );
        assert.equal(
          await repository.findIdempotentPayout({
            userId: "3",
            operation: "PAYOUT",
            idempotencyKey: attempt.idempotency_key,
          }),
          null,
        );
        await assert.rejects(
          repository.persistPayout({
            ...replay,
            amount_paise: "4052",
            idempotency_payload_hash: "b".repeat(64),
          }),
          { code: "IDEMPOTENCY_KEY_REUSED" },
        );
        assert.equal((await ledger("2")).length, 1);
        assert.equal((await funding(payout.id)).reservation, "HELD");
        assert.equal((await funding(payout.id)).dispatch, "READY");
        assert.deepEqual(await events(payout.id), ["FUNDS_RESERVED"]);
      },
    );

    for (const [table, action] of [
      ["payouts", "INSERT"],
      ["user_wallets", "UPDATE"],
      ["wallet_ledger_entries", "INSERT"],
      ["payout_reservations", "INSERT"],
      ["payout_dispatch_outbox", "INSERT"],
      ["payout_state_events", "INSERT"],
      ["payout_eligibility_events", "INSERT"],
    ]) {
      await t.test(
        `a failed ${table} write rolls back the entire payout`,
        async () => {
          const attempt = command(
            rollbackBeneficiary,
            `failure-${table}`,
            "100",
          );
          await db.query(`CREATE TRIGGER payout_fixture_failure BEFORE ${action} ON ${table}
        FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture payout write failure'`);
          try {
            await assert.rejects(repository.persistPayout(attempt), {
              code: "PAYMENT_CAPABILITY_UNAVAILABLE",
            });
            assert.equal(await findFixturePayout(attempt), null);
            assert.equal(await balance("4"), "25.00");
            assert.deepEqual(await ledger("4"), []);
          } finally {
            await db.query("DROP TRIGGER payout_fixture_failure");
          }
        },
      );
    }

    await t.test(
      "missing wallet and invalid storage amounts cannot create a payout",
      async () => {
        await db.query(
          "INSERT INTO users (id, name, email, mobile, role_id, scheme_id, password_hash) VALUES (5, 'No wallet', 'no-wallet@example.test', '+919999999995', 2, 1, 'fixture-auth-hash')",
        );
        await approveFixtureKyc(db, "5", 11);
        const missing = command(await beneficiary("5"), "missing-wallet", "1");
        await assert.rejects(repository.persistPayout(missing), {
          code: "PAYMENT_CAPABILITY_UNAVAILABLE",
        });
        assert.equal(await findFixturePayout(missing), null);
        for (const amount of [
          "0",
          "-1",
          "1.1",
          "1e3",
          "1000000000000000000",
          Number.MAX_SAFE_INTEGER + 1,
        ]) {
          await assert.rejects(
            repository.persistPayout(
              command(ownerBeneficiary, "invalid-amount", amount),
            ),
            { statusCode: 400 },
          );
        }
        assert.equal(
          await findFixturePayout({
            user_id: "2",
            idempotency_key: "fixture-key-invalid-amount",
          }),
          null,
        );
      },
    );

    await t.test(
      "concurrent payouts with different keys cannot overdraw the same wallet",
      async () => {
        const results = await Promise.allSettled([
          repository.persistPayout(
            command(rollbackBeneficiary, "overdraw-first", "2000"),
          ),
          repository.persistPayout(
            command(rollbackBeneficiary, "overdraw-second", "2000"),
          ),
        ]);
        assert.equal(
          results.filter((result) => result.status === "fulfilled").length,
          1,
        );
        assert.equal(
          results.find((result) => result.status === "rejected").reason.code,
          "PAYOUT_INSUFFICIENT_FUNDS",
        );
        assert.equal(await balance("4"), "5.00");
        assert.equal((await ledger("4")).length, 1);
      },
    );

    await t.test(
      "crash after submission marker retains funds, marks UNKNOWN, and prohibits resend or cancellation",
      async () => {
        const request = command(otherBeneficiary, "status", "500");
        const stored = await repository.persistPayout(request);
        assert.equal(await balance("3"), "0.00");
        await assert.rejects(
          db.execute("UPDATE payouts SET status = 'UNKNOWN' WHERE id = ?", [
            stored.transaction.id,
          ]),
          { code: "ER_CHECK_CONSTRAINT_VIOLATED" },
        );
        const payout = stored.transaction;
        const leaseToken = await begin(payout);
        assert.equal(
          await repository.markPayoutSubmissionUnknown(payout.request_id),
          null,
        );
        await expireLease(payout.id);
        assert.deepEqual(await repository.listExpiredPayoutSubmissions(), [
          { request_id: payout.request_id },
        ]);
        await repository.markPayoutSubmissionUnknown(payout.request_id);
        let saved = await findFixturePayout(request);
        assert.equal(saved.status, "UNKNOWN");
        assert.equal(saved.reconciliation_required, 1);
        assert.equal((await funding(payout.id)).reservation, "HELD");
        assert.equal((await funding(payout.id)).dispatch, "UNCERTAIN");
        assert.equal(await balance("3"), "0.00");
        assert.equal(await eligibilityTotal("3"), "0");
        assert.equal(
          await repository.claimPayoutDispatch(payout.request_id),
          null,
        );
        assert.equal(
          await repository.beginPayoutSubmission(payout.request_id, leaseToken),
          null,
        );
        await assert.rejects(
          repository.cancelUndispatchedPayout(payout.request_id),
          { code: "PAYOUT_DISPATCH_UNCERTAIN" },
        );
        const verified = {
          status: "SUCCESS",
          evidenceReference: "fixture-success",
        };
        const outcomes = await Promise.all([
          repository.applyVerifiedPayoutOutcome(payout.request_id, verified),
          repository.applyVerifiedPayoutOutcome(payout.request_id, verified),
        ]);
        assert.deepEqual(outcomes[0], outcomes[1]);
        saved = await findFixturePayout(request);
        assert.equal(saved.status, "SUCCESS");
        assert.equal(saved.reconciliation_required, 0);
        assert.equal((await funding(payout.id)).reservation, "CONSUMED");
        assert.equal(await eligibilityTotal("3"), "0");
        assert.equal((await ledger("3")).length, 1);
        assert.deepEqual(await events(payout.id), [
          "FUNDS_RESERVED",
          "DISPATCH_LEASED",
          "SUBMISSION_MAY_HAVE_STARTED",
          "SUBMISSION_UNCERTAIN",
          "VERIFIED_OUTCOME",
        ]);
        await assert.rejects(
          db.execute(
            "UPDATE payout_state_events SET reason = 'tampered' WHERE payout_id = ?",
            [payout.id],
          ),
          { code: "ER_SIGNAL_EXCEPTION" },
        );
      },
    );

    await t.test(
      "expired pre-submission leases can be reclaimed or cancelled, and stale tokens cannot start",
      async () => {
        const { transaction: payout } = await repository.persistPayout(
          command(ownerBeneficiary, "lease-expiry", "100"),
        );
        const requestId = payout.request_id;
        const claims = await Promise.all([
          repository.claimPayoutDispatch(requestId),
          repository.claimPayoutDispatch(requestId),
        ]);
        const [first] = claims.filter(Boolean);
        assert.equal(claims.filter(Boolean).length, 1);
        await expireLease(payout.id);
        assert.equal(
          await repository.beginPayoutSubmission(requestId, first.leaseToken),
          null,
        );
        assert.equal(
          await repository.markPayoutSubmissionUnknown(requestId),
          null,
        );
        const next = await repository.claimPayoutDispatch(requestId);
        assert.notEqual(next.leaseToken, first.leaseToken);
        assert.equal(
          await repository.beginPayoutSubmission(requestId, first.leaseToken),
          null,
        );
        const results = await Promise.all([
          repository.cancelUndispatchedPayout(requestId),
          repository.cancelUndispatchedPayout(requestId),
        ]);
        assert.ok(results.every((result) => result.status === "CANCELLED"));
        assert.equal(
          await repository.beginPayoutSubmission(requestId, next.leaseToken),
          null,
        );
        assert.equal(await balance("2"), "59.49");
        assert.equal((await funding(payout.id)).submission_started_at, null);
        assert.equal((await funding(payout.id)).reservation, "RELEASED");
        assert.equal(
          (await ledger("2")).filter((row) => row.payout_id === payout.id)
            .length,
          2,
        );
      },
    );

    await t.test(
      "submission start and cancellation serialize without a release after the marker",
      async () => {
        const { transaction: payout } = await repository.persistPayout(
          command(ownerBeneficiary, "start-race", "100"),
        );
        const { request_id: requestId } = payout;
        const { leaseToken } = await repository.claimPayoutDispatch(requestId);
        const [started, cancelled] = await Promise.allSettled([
          repository.beginPayoutSubmission(requestId, leaseToken),
          repository.cancelUndispatchedPayout(requestId),
        ]);
        assert.equal(started.status, "fulfilled");
        if (started.value) {
          assert.equal(cancelled.reason.code, "PAYOUT_DISPATCH_UNCERTAIN");
          assert.equal((await funding(payout.id)).reservation, "HELD");
          assert.equal(
            (
              await repository.markPayoutSubmissionUnknown(
                requestId,
                leaseToken,
              )
            ).status,
            "UNKNOWN",
          );
          await repository.applyVerifiedPayoutOutcome(requestId, {
            status: "FAILED",
            evidenceReference: "fixture-start-race",
          });
        } else {
          assert.equal(cancelled.value.status, "CANCELLED");
          assert.equal((await funding(payout.id)).submission_started_at, null);
        }
        assert.equal(await balance("2"), "59.49");
      },
    );

    await t.test(
      "concurrent definitive failures post one linked credit and reject contradictory evidence",
      async () => {
        const { transaction: payout } = await repository.persistPayout(
          command(ownerBeneficiary, "release", "451"),
        );
        const verified = {
          status: "FAILED",
          evidenceReference: "fixture-definitive-failure",
        };
        await assert.rejects(
          repository.applyVerifiedPayoutOutcome(payout.request_id, verified),
          { code: "PAYOUT_OUTCOME_CONFLICT" },
        );
        await begin(payout);
        const results = await Promise.all(
          Array.from({ length: 3 }, () =>
            repository.applyVerifiedPayoutOutcome(payout.request_id, verified),
          ),
        );
        assert.ok(
          results.every(
            (result) =>
              result.status === "FAILED" &&
              result.reconciliation_required === 0,
          ),
        );
        const [[credit]] = await db.execute(
          "SELECT entry_type, related_entry_id, reason, amount FROM wallet_ledger_entries WHERE payout_id = ? AND entry_type = 'CREDIT'",
          [payout.id],
        );
        assert.deepEqual(credit, {
          entry_type: "CREDIT",
          related_entry_id: (await funding(payout.id)).debit_entry_id,
          reason: "PAYOUT_RELEASE",
          amount: "4.51",
        });
        assert.equal(
          (await ledger("2")).filter((row) => row.payout_id === payout.id)
            .length,
          2,
        );
        assert.equal(await balance("2"), "59.49");
        assert.equal(await eligibilityTotal("2"), "5949");
        await assert.rejects(
          repository.applyVerifiedPayoutOutcome(payout.request_id, {
            ...verified,
            status: "SUCCESS",
          }),
          { code: "PAYOUT_OUTCOME_CONFLICT" },
        );
      },
    );

    await t.test(
      "failed marker commit leaves no submission permission",
      async () => {
        const { transaction: payout } = await repository.persistPayout(
          command(ownerBeneficiary, "marker-rollback", "100"),
        );
        const { leaseToken } = await repository.claimPayoutDispatch(
          payout.request_id,
        );
        await db.query(`CREATE TRIGGER payout_fixture_failure BEFORE INSERT ON payout_state_events
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture marker event write failure'`);
        try {
          await assert.rejects(
            repository.beginPayoutSubmission(payout.request_id, leaseToken),
            { code: "PAYMENT_CAPABILITY_UNAVAILABLE" },
          );
          assert.equal((await funding(payout.id)).submission_started_at, null);
          assert.equal((await funding(payout.id)).dispatch, "LEASED");
        } finally {
          await db.query("DROP TRIGGER payout_fixture_failure");
        }
        assert.equal(
          (await repository.cancelUndispatchedPayout(payout.request_id)).status,
          "CANCELLED",
        );
      },
    );

    await t.test(
      "a finalization write failure rolls back every release write",
      async () => {
        const { transaction: payout } = await repository.persistPayout(
          command(ownerBeneficiary, "release-rollback", "100"),
        );
        await begin(payout);
        const outcome = {
          status: "FAILED",
          evidenceReference: "fixture-release-rollback",
        };
        for (const [table, action] of [
          ["user_wallets", "UPDATE"],
          ["wallet_ledger_entries", "INSERT"],
          ["payout_reservations", "UPDATE"],
          ["payout_dispatch_outbox", "UPDATE"],
          ["payouts", "UPDATE"],
          ["payout_state_events", "INSERT"],
          ["payout_eligibility_events", "INSERT"],
        ]) {
          await db.query(`CREATE TRIGGER payout_fixture_failure BEFORE ${action} ON ${table}
        FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture release write failure'`);
          try {
            await assert.rejects(
              repository.applyVerifiedPayoutOutcome(payout.request_id, outcome),
              { code: "PAYMENT_CAPABILITY_UNAVAILABLE" },
            );
            assert.equal(
              (
                await repository.findPayoutForUser({
                  userId: "2",
                  payoutId: payout.id,
                })
              ).status,
              "PENDING",
            );
            assert.equal((await funding(payout.id)).reservation, "HELD");
            assert.equal((await funding(payout.id)).dispatch, "SUBMITTING");
            assert.equal(
              (await ledger("2")).filter((row) => row.payout_id === payout.id)
                .length,
              1,
            );
            assert.equal(await balance("2"), "58.49");
            assert.deepEqual(await events(payout.id), [
              "FUNDS_RESERVED",
              "DISPATCH_LEASED",
              "SUBMISSION_MAY_HAVE_STARTED",
            ]);
          } finally {
            await db.query("DROP TRIGGER payout_fixture_failure");
          }
        }
        await repository.applyVerifiedPayoutOutcome(payout.request_id, outcome);
        assert.equal(await balance("2"), "59.49");
      },
    );

    await t.test(
      "a zero-row conditional status update rolls back the real MySQL release",
      async () => {
        const { transaction: payout } = await repository.persistPayout(
          command(ownerBeneficiary, "zero-row", "100"),
        );
        await begin(payout);
        const outcome = {
          status: "FAILED",
          evidenceReference: "fixture-zero-row",
        };
        const missesStatusUpdate = createMysqlPaymentRepository({
          async getConnection() {
            const connection = await db.getConnection();
            const execute = connection.execute.bind(connection);
            connection.execute = (sql, values) =>
              execute(
                sql.startsWith("UPDATE payouts SET status")
                  ? `${sql} AND FALSE`
                  : sql,
                values,
              );
            const release = connection.release.bind(connection);
            connection.release = () => {
              connection.execute = execute;
              connection.release = release;
              release();
            };
            return connection;
          },
        });
        await assert.rejects(
          missesStatusUpdate.applyVerifiedPayoutOutcome(
            payout.request_id,
            outcome,
          ),
          { code: "PAYMENT_CAPABILITY_UNAVAILABLE" },
        );
        assert.equal((await funding(payout.id)).reservation, "HELD");
        assert.equal(await balance("2"), "58.49");
        await repository.applyVerifiedPayoutOutcome(payout.request_id, outcome);
      },
    );

    await t.test(
      "a MySQL deadlock error aborts the reservation without retrying it",
      async () => {
        const attempt = command(ownerBeneficiary, "deadlock", "100");
        const confirmation = await confirmationInput(attempt);
        let transactions = 0;
        const observed = createMysqlPaymentRepository(
          {
            getConnection() {
              transactions += 1;
              return db.getConnection();
            },
          },
          { payoutPolicy },
        );
        await db.query(`CREATE TRIGGER payout_fixture_failure BEFORE INSERT ON payout_state_events FOR EACH ROW
      SIGNAL SQLSTATE '40001' SET MYSQL_ERRNO = 1213, MESSAGE_TEXT = 'fixture deadlock error'`);
        try {
          await assert.rejects(observed.confirmPayoutQuote(confirmation), {
            code: "PAYMENT_CAPABILITY_UNAVAILABLE",
          });
          assert.equal(transactions, 1);
          assert.equal(await findFixturePayout(attempt), null);
          assert.equal(await balance("2"), "59.49");
        } finally {
          await db.query("DROP TRIGGER payout_fixture_failure");
        }
      },
    );

    await t.test(
      "PG5 instant and T+1 grant only cleared net credits and leave retired prefunding orders untouched",
      async () => {
        const { createPayinRepository } =
          await import("../src/modules/payments/payin/payin.repository.js");
        const pg5 = createPayinRepository(db);
        const userId = "9";
        const owner = await newWallet(userId);
        async function hostedPayment(
          requestId,
          settlementType,
          providerSettled,
        ) {
          const snapshot = {
            policy: "PG5_HOSTED_METHODS_V2",
            settlementType,
            reservedPaise: "0",
            t1MinimumDelayHours: 24,
            methods: [
              {
                operator: { code: "UPI" },
                serviceCharge: "0.00",
                instantCharge: "0.00",
                totalCharges: "0.00",
                walletCredit: "100.00",
                coinsEarned: "0.000000",
              },
            ],
            modeMappings: [{ mode: "UPI", operatorCode: "UPI" }],
          };
          if (providerSettled)
            snapshot.fundingPolicy = "PG5_PROVIDER_SETTLED_V1";
          const orderId = `order-${requestId}`;
          await db.execute(
            `INSERT INTO payment_transactions (request_id, idempotency_key, idempotency_payload_hash, user_id,
        scheme_id, scheme_version_id, gateway_code, requested_amount_paise, payable_amount_paise, wallet_credit_paise,
        status, provider_order_id, charge_snapshot, calculation_snapshot)
        VALUES (?, ?, REPEAT('a', 64), ?, 1, 1, 'SILVER_PG_5', 10000, 10000, 0, 'PENDING', ?, '{}', ?)`,
            [requestId, requestId, userId, orderId, JSON.stringify(snapshot)],
          );
          return {
            requestId,
            orderId,
            status: "SUCCESS",
            amount: "100.00",
            settlementAmount: "100.00",
            paymentMode: "UPI",
          };
        }

        const instant = await hostedPayment("d1-pg5-instant", "INSTANT", true);
        await pg5.applyVerifiedStatus(userId, instant.requestId, instant);
        await pg5.applyVerifiedStatus(userId, instant.requestId, instant);
        assert.equal(await balance(userId), "100.00");
        assert.equal(await eligibilityTotal(userId), "0");
        const [[instantCredit]] = await db.execute(
          "SELECT CAST(id AS CHAR) AS id FROM wallet_ledger_entries WHERE user_id = ?",
          [userId],
        );
        await repository.grantPayoutEligibility(
          proof(userId, instantCredit.id, "10000"),
        );

        const anotherInstant = await hostedPayment(
          "d1-pg5-racing-credit",
          "INSTANT",
          true,
        );
        const [payout, pg5Credit] = await Promise.allSettled([
          repository.persistPayout(
            command(owner, "racing-unproved-pg5", "12000"),
          ),
          pg5.applyVerifiedStatus(
            userId,
            anotherInstant.requestId,
            anotherInstant,
          ),
        ]);
        assert.equal(payout.status, "rejected");
        assert.ok(
          [
            "PAYOUT_ELIGIBILITY_INSUFFICIENT",
            "PAYOUT_INSUFFICIENT_FUNDS",
          ].includes(payout.reason.code),
        );
        assert.equal(pg5Credit.status, "fulfilled");
        assert.equal(await balance(userId), "200.00");
        assert.equal(await eligibilityTotal(userId), "10000");
        await assert.rejects(
          repository.persistPayout(
            command(owner, "unproved-pg5-after-race", "12000"),
          ),
          { code: "PAYOUT_ELIGIBILITY_INSUFFICIENT" },
        );

        const providerT1 = await hostedPayment(
          "d1-provider-t1",
          "T_PLUS_1",
          true,
        );
        await pg5.applyVerifiedStatus(userId, providerT1.requestId, providerT1);
        assert.equal(
          await pg5.releaseProviderT1({ requestId: providerT1.requestId }),
          false,
        );
        assert.equal(await balance(userId), "200.00");
        await db.execute(
          "UPDATE payment_transactions SET completed_at = UTC_TIMESTAMP(3) - INTERVAL 25 HOUR WHERE request_id = ?",
          [providerT1.requestId],
        );
        const { pg5WorkerDiagnostic } =
          await import("../src/modules/payments/payin/pg5Diagnostics.js");
        const readRelease = async () => {
          const [[row]] = await db.execute(
            `SELECT p.provider_response ->> '$.settlementStatus' AS status,
        (SELECT COUNT(*) FROM wallet_ledger_entries l WHERE l.payment_id = p.id) AS postings
        FROM payment_transactions p WHERE p.request_id = ?`,
            [providerT1.requestId],
          );
          return row;
        };
        await db.query(`CREATE TRIGGER pg5_release_failure BEFORE UPDATE ON user_wallets FOR EACH ROW
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'synthetic private release update failure'`);
        try {
          await assert.rejects(
            pg5.releaseProviderT1({ requestId: providerT1.requestId }),
            (error) => {
              assert.deepEqual(
                pg5WorkerDiagnostic(
                  "release",
                  "release_transaction",
                  error,
                  providerT1.requestId,
                ),
                {
                  kind: "release",
                  stage: "wallet_posting",
                  code: "ER_SIGNAL_EXCEPTION",
                  requestSuffix: "…r-t1",
                },
              );
              return true;
            },
          );
          assert.equal(await balance(userId), "200.00");
          assert.deepEqual(await readRelease(), {
            status: "AWAITING_RELEASE",
            postings: "0",
          });
        } finally {
          await db.query("DROP TRIGGER pg5_release_failure");
        }
        const releases = await Promise.all([
          pg5.releaseProviderT1({ requestId: providerT1.requestId }),
          pg5.releaseProviderT1({ requestId: providerT1.requestId }),
        ]);
        assert.deepEqual(releases.sort(), [false, true]);
        assert.equal(
          await pg5.releaseProviderT1({ requestId: providerT1.requestId }),
          false,
        );
        assert.equal(await balance(userId), "300.00");
        assert.deepEqual(await readRelease(), {
          status: "SETTLED",
          postings: "1",
        });

        const financeT1 = await hostedPayment(
          "d1-finance-t1",
          "T_PLUS_1",
          false,
        );
        await assert.rejects(
          pg5.applyVerifiedStatus(userId, financeT1.requestId, financeT1),
          { code: "PG5_EVIDENCE_MISMATCH" },
        );
        assert.equal(typeof pg5.releaseT1, "undefined");
        const [[legacy]] = await db.execute(
          `SELECT p.status,
      (SELECT COUNT(*) FROM wallet_ledger_entries l WHERE l.payment_id = p.id) AS postings
      FROM payment_transactions p WHERE p.request_id = ?`,
          [financeT1.requestId],
        );
        assert.deepEqual(legacy, { status: "PENDING", postings: "0" });
        assert.equal(await balance(userId), "300.00");
        assert.equal(await eligibilityTotal(userId), "10000");

        const verified = createPayinRepository(db, {
          verifyPayoutClearingEvidence(input) {
            assert.equal(input.userId, userId);
            assert.equal(
              input.providerOrderId,
              "order-" + input.proofReference,
            );
            assert.equal(input.walletCreditPaise, "9800");
            if (input.proofReference === "no-approval") return null;
            return {
              userId,
              ledgerEntryId: input.ledgerEntryId,
              amountPaise: "10000",
              evidenceKey: "fixture:" + input.proofReference,
              policyVersion: "test-v1",
            };
          },
        });
        for (const [requestId, mode, expected] of [
          ["no-approval", "INSTANT", "10000"],
          ["approved-now", "INSTANT", "19800"],
          ["approved-held", "T_PLUS_1", "29600"],
        ]) {
          const payment = await hostedPayment(requestId, mode, true);
          await db.execute(
            `UPDATE payment_transactions SET calculation_snapshot=JSON_SET(calculation_snapshot,
        '$.methods[0].walletCredit','98.00','$.methods[0].serviceCharge','2.00','$.methods[0].totalCharges','2.00')
        WHERE request_id=?`,
            [requestId],
          );
          await verified.applyVerifiedStatus(userId, requestId, payment);
          await verified.applyVerifiedStatus(userId, requestId, payment);
          if (mode === "T_PLUS_1") {
            assert.equal(
              await verified.releaseProviderT1({ requestId }),
              false,
            );
            assert.equal(await eligibilityTotal(userId), "19800");
            await db.execute(
              "UPDATE payment_transactions SET completed_at=UTC_TIMESTAMP(3)-INTERVAL 24 HOUR WHERE request_id=?",
              [requestId],
            );
            const results = await Promise.all([
              verified.releaseProviderT1({ requestId }),
              verified.releaseProviderT1({ requestId }),
            ]);
            assert.deepEqual(results.sort(), [false, true]);
          }
          assert.equal(await eligibilityTotal(userId), expected);
        }
        assert.equal(await balance(userId), "594.00");
      },
    );

    await t.test(
      "PG5 credits contend with payout release and leave room to restore held funds at the storage ceiling",
      async () => {
        const { createPayinRepository } =
          await import("../src/modules/payments/payin/payin.repository.js");
        const pg5 = createPayinRepository(db);
        async function topUp(requestId, paise, userId = "2") {
          await db.execute(
            `INSERT INTO payment_transactions (request_id, idempotency_key, idempotency_payload_hash, user_id,
        scheme_id, scheme_version_id, gateway_code, requested_amount_paise, payable_amount_paise, wallet_credit_paise,
        status, provider_order_id, charge_snapshot, calculation_snapshot)
        VALUES (?, ?, REPEAT('a', 64), ?, 1, 1, 'SILVER_PG_5', ?, ?, ?, 'PENDING', ?, '{}', '{}')`,
            [
              requestId,
              requestId,
              userId,
              paise,
              paise,
              paise,
              `order-${requestId}`,
            ],
          );
          return {
            requestId,
            orderId: `order-${requestId}`,
            status: "SUCCESS",
            amount: `0.${paise}`,
          };
        }
        const topUpEvidence = await topUp("fixture-pg5-contention", "75");
        const { transaction: payout } = await repository.persistPayout(
          command(ownerBeneficiary, "pg5-contention", "100"),
        );
        await begin(payout);
        const blocker = await db.getConnection();
        await blocker.beginTransaction();
        try {
          await blocker.execute(
            "SELECT user_id FROM user_wallets WHERE user_id = 2 FOR UPDATE",
          );
          const concurrent = Promise.all([
            repository.applyVerifiedPayoutOutcome(payout.request_id, {
              status: "FAILED",
              evidenceReference: "fixture-pg5-contention",
            }),
            pg5.applyVerifiedStatus(
              "2",
              topUpEvidence.requestId,
              topUpEvidence,
            ),
          ]);
          await delay(30);
          await blocker.commit();
          await concurrent;
        } finally {
          await blocker.rollback();
          blocker.release();
        }
        assert.equal(await balance("2"), "60.24");
        const last = (await ledger("2")).slice(-3);
        assert.equal(last[0].entry_type, "DEBIT");
        assert.equal(last[0].balance_after, last[1].balance_before);
        assert.equal(last[1].balance_after, last[2].balance_before);
        assert.equal(last[2].balance_after, "60.24");

        const ceilingUser = "10";
        const ceilingOwner = await newWallet(ceilingUser);
        const credited = await postLegacyCredit(
          ceilingUser,
          "fixture-ceiling-credit",
          "999999999999999939",
        );
        await repository.grantPayoutEligibility(
          proof(ceilingUser, credited, "100"),
        );
        const { transaction: held } = await repository.persistPayout(
          command(ceilingOwner, "pg5-headroom", "100"),
        );
        const excess = await topUp("fixture-pg5-headroom", "75", ceilingUser);
        await assert.rejects(
          pg5.applyVerifiedStatus(ceilingUser, excess.requestId, excess),
          { statusCode: 503 },
        );
        assert.equal(
          (await repository.cancelUndispatchedPayout(held.request_id)).status,
          "CANCELLED",
        );
        assert.equal(await balance(ceilingUser), "9999999999999999.39");
      },
    );

    async function fundFixturePayout(userId, paise = "15000") {
      const owner = await newWallet(userId);
      const credit = await postLegacyCredit(
        userId,
        `phase2-fixture-credit-${userId}`,
        paise,
      );
      await repo.grantPayoutEligibility(proof(userId, credit, paise));
      return owner;
    }

    function confirmation(quote, userId, idempotencyKey) {
      return {
        userId,
        quoteId: quote.id,
        fingerprint: quote.fingerprint,
        idempotencyKey,
      };
    }

    await t.test(
      "Phase 2 authenticates quote and beneficiary ownership, exposes only safe fields, and blocks absent policy or pricing",
      async () => {
        const { createPayoutService } =
          await import("../src/modules/payments/payout/payout.service.js");
        const service = createPayoutService({ repository: repo });
        const owner = await fundFixturePayout("12");
        const input = {
          userId: "12",
          beneficiaryId: owner.id,
          principalPaise: "10000",
        };
        await assert.rejects(unconfiguredRepository.issuePayoutQuote(input), {
          code: "PAYOUT_POLICY_BLOCKED",
        });
        await db.query("UPDATE services SET status = 0 WHERE code = 'Payout'");
        try {
          await assert.rejects(repo.issuePayoutQuote(input), {
            code: "PAYOUT_POLICY_BLOCKED",
          });
        } finally {
          await db.query(
            "UPDATE services SET status = 1 WHERE code = 'Payout'",
          );
        }
        await db.execute(
          "UPDATE payout_beneficiaries SET display_name = ?, masked_account_reference = ? WHERE id = ?",
          ["123456789012", "account 123456789012", owner.id],
        );
        const listed = await service.listBeneficiaries("12");
        assert.deepEqual(listed, [
          {
            id: owner.id,
            display_name: null,
            masked_account_reference: null,
            status: "ACTIVE",
            verification_status: "VERIFIED",
          },
        ]);
        assert.equal(
          await repo.findBeneficiaryForUser({
            userId: "3",
            beneficiaryId: owner.id,
          }),
          null,
        );
        await assert.rejects(
          service.quotePayout({ beneficiaryId: owner.id, amount: "100.00" }),
          { statusCode: 401 },
        );
        await assert.rejects(
          service.quotePayout({
            userId: "12",
            beneficiaryId: `${owner.id}x`,
            amount: "100.00",
          }),
          { statusCode: 400 },
        );
        const quote = await service.quotePayout({
          userId: "12",
          beneficiaryId: owner.id,
          amount: "100.00",
        });
        assert.equal(Object.hasOwn(quote, "beneficiaryFingerprint"), false);
        await assert.rejects(
          service.confirmPayout(confirmation(quote, "3", "phase2-cross-owner")),
          { code: "NOT_FOUND" },
        );
        await assert.rejects(
          service.confirmPayout({
            ...confirmation(quote, "12", "phase2-tamper"),
            feePaise: "0",
          }),
          { statusCode: 400 },
        );
        await assert.rejects(
          service.confirmPayout({
            ...confirmation(quote, "12", "phase2-fingerprint"),
            fingerprint: "0".repeat(64),
          }),
          { code: "PAYOUT_QUOTE_CHANGED" },
        );
        await assert.rejects(
          db.execute("UPDATE payout_quotes SET snapshot = '{}' WHERE id = ?", [
            quote.id,
          ]),
          { code: "ER_SIGNAL_EXCEPTION" },
        );
        assert.equal(await balance("12"), "150.00");
      },
    );

    await t.test(
      "Phase 2 rechecks current KYC, account, beneficiary, policy revision and quote expiry",
      async () => {
        const owner = await fundFixturePayout("13");
        const input = {
          userId: "13",
          beneficiaryId: owner.id,
          principalPaise: "10000",
        };
        const quote = await repo.issuePayoutQuote(input);
        const confirm = confirmation(quote, "13", "phase2-stale-checks");
        await db.query(
          "UPDATE kyc_cases SET status = 'rejected' WHERE user_id = 13",
        );
        await assert.rejects(repo.confirmPayoutQuote(confirm), {
          code: "FINANCIAL_KYC_REQUIRED",
        });
        await db.query(
          "UPDATE kyc_cases SET status = 'approved' WHERE user_id = 13",
        );
        await db.query("UPDATE users SET status = 'blocked' WHERE id = 13");
        await assert.rejects(repo.confirmPayoutQuote(confirm), {
          code: "FINANCIAL_KYC_REQUIRED",
        });
        await db.query("UPDATE users SET status = 'active' WHERE id = 13");
        await db.execute(
          "UPDATE payout_beneficiaries SET verification_status = 'FAILED' WHERE id = ?",
          [owner.id],
        );
        await assert.rejects(repo.confirmPayoutQuote(confirm), {
          code: "PAYOUT_INELIGIBLE",
        });
        await db.execute(
          "UPDATE payout_beneficiaries SET verification_status = 'VERIFIED', masked_account_reference = 'ending in 5678' WHERE id = ?",
          [owner.id],
        );
        await assert.rejects(repo.confirmPayoutQuote(confirm), {
          code: "PAYOUT_QUOTE_CHANGED",
        });
        const renewed = await repo.issuePayoutQuote(input);
        const changedPolicy = createMysqlPaymentRepository(db, {
          payoutPolicy: {
            ...payoutPolicy,
            revision: "fixture-new-fee-version",
          },
        });
        await assert.rejects(
          changedPolicy.confirmPayoutQuote(
            confirmation(renewed, "13", "phase2-revision"),
          ),
          { code: "PAYOUT_QUOTE_CHANGED" },
        );
        const expiring = createMysqlPaymentRepository(db, {
          payoutPolicy: { ...payoutPolicy, quoteTtlSeconds: 1 },
        });
        const short = await expiring.issuePayoutQuote(input);
        await delay(1150);
        await assert.rejects(
          expiring.confirmPayoutQuote(
            confirmation(short, "13", "phase2-expiry"),
          ),
          { code: "PAYOUT_QUOTE_EXPIRED" },
        );
        assert.equal(await balance("13"), "150.00");
      },
    );

    await t.test(
      "Phase 2 reserves and restores exact total fees, allows exact replay, and rejects one quote with a second key",
      async () => {
        const owner = await fundFixturePayout("14", "12000");
        const priced = createMysqlPaymentRepository(db, {
          payoutPolicy: {
            ...payoutPolicy,
            calculateFees: () => ({
              feePaise: "7",
              taxPaise: "3",
              discountPaise: "1",
            }),
          },
        });
        const issued = await priced.issuePayoutQuote({
          userId: "14",
          beneficiaryId: owner.id,
          principalPaise: "10000",
        });
        assert.equal(issued.totalDebitPaise, "10009");
        const confirm = confirmation(issued, "14", "phase2-exact-fees");
        const payout = (await priced.confirmPayoutQuote(confirm)).transaction;
        assert.equal(payout.amount_paise, "10000");
        assert.equal(payout.total_debit_paise, "10009");
        assert.equal(await balance("14"), "19.91");
        assert.equal(await eligibilityTotal("14"), "1991");
        assert.equal((await priced.confirmPayoutQuote(confirm)).created, false);
        await assert.rejects(
          priced.confirmPayoutQuote({
            ...confirm,
            idempotencyKey: "phase2-second-key",
          }),
          { code: "PAYOUT_QUOTE_USED" },
        );
        await assert.rejects(
          db.execute(
            "UPDATE payouts SET total_debit_paise = 10000 WHERE id = ?",
            [payout.id],
          ),
          { code: "ER_SIGNAL_EXCEPTION" },
        );
        await begin(payout);
        await priced.applyVerifiedPayoutOutcome(payout.request_id, {
          status: "FAILED",
          evidenceReference: "fixture-fee-release",
        });
        assert.equal(await balance("14"), "120.00");
        assert.equal(await eligibilityTotal("14"), "12000");

        await postLegacyCredit("14", "phase2-ineligible-for-fees", "100");
        const enoughForPrincipal = await priced.issuePayoutQuote({
          userId: "14",
          beneficiaryId: owner.id,
          principalPaise: "12000",
        });
        await assert.rejects(
          priced.confirmPayoutQuote(
            confirmation(
              enoughForPrincipal,
              "14",
              "phase2-insufficient-after-fees",
            ),
          ),
          { code: "PAYOUT_ELIGIBILITY_INSUFFICIENT" },
        );
      },
    );

    await t.test(
      "Phase 2 serializes concurrent per-owner count and amount limits",
      async () => {
        for (const [userId, maxCount, maxPrincipalPaise] of [
          ["15", 1, "15000"],
          ["16", 5, "8000"],
        ]) {
          const owner = await fundFixturePayout(userId);
          const limited = createMysqlPaymentRepository(db, {
            payoutPolicy: {
              ...payoutPolicy,
              windows: [
                { ...payoutPolicy.windows[0], maxCount, maxPrincipalPaise },
              ],
            },
          });
          const input = {
            userId,
            beneficiaryId: owner.id,
            principalPaise: "5000",
          };
          const a = await limited.issuePayoutQuote(input);
          const b = await limited.issuePayoutQuote(input);
          const outcomes = await Promise.allSettled([
            limited.confirmPayoutQuote(
              confirmation(a, userId, "phase2-limit-one"),
            ),
            limited.confirmPayoutQuote(
              confirmation(b, userId, "phase2-limit-two"),
            ),
          ]);
          assert.equal(
            outcomes.filter((outcome) => outcome.status === "fulfilled").length,
            1,
          );
          assert.equal(
            outcomes.find((outcome) => outcome.status === "rejected").reason
              .code,
            "PAYOUT_LIMIT_EXCEEDED",
          );
          assert.equal(await balance(userId), "100.00");
        }
      },
    );

    await t.test(
      "Phase 2 rejects a quote after its published scheme version is replaced",
      async () => {
        const owner = await fundFixturePayout("17");
        const quote = await repo.issuePayoutQuote({
          userId: "17",
          beneficiaryId: owner.id,
          principalPaise: "10000",
        });
        await db.query(
          "UPDATE scheme_versions SET status = 'retired' WHERE id = 1",
        );
        await db.query(
          "INSERT INTO scheme_versions (id, scheme_id, version_number, created_by) VALUES (2, 1, 2, 2)",
        );
        await fixturePayoutPolicy(db, "2");
        await assert.rejects(
          repo.confirmPayoutQuote(
            confirmation(quote, "17", "phase2-version-changed"),
          ),
          { code: "PAYOUT_QUOTE_CHANGED" },
        );
        assert.equal(await balance("17"), "150.00");
      },
    );

    await t.test(
      "DMT uses one assignment with four operators, published rates and scheme isolation",
      async (dmt) => {
        const transfer =
          await import("../src/modules/scheme-management/transferPricing.service.js");
        const manager =
          await import("../src/modules/scheme-management/schemeManagement.service.js");
        const { default: applicationPool } =
          await import("../src/config/db.js");
        const request = { service: "DMT", principal: "100.00", instant: false };
        async function publish(schemeId, versionId) {
          const review = await manager.getPublicationReview(
            schemeId,
            versionId,
          );
          assert.ok(review.token, review.blocker);
          await manager.publishVersion(schemeId, versionId, "2", {
            reviewToken: review.token,
          });
          return review;
        }
        async function configure(schemeId, rates) {
          const options = await manager.listEligibleServices(schemeId, {
            view: "catalogue",
            search: "DMT",
          });
          const service = options.items.find(
            (row) => row.serviceCode === "DMT",
          );
          assert.equal(service?.canAssign, true);
          const identity = await manager.addSchemeService(
            schemeId,
            { serviceId: service.id },
            "2",
          );
          assert.match(identity.uuid, /^[a-f0-9-]{36}$/);
          assert.equal(
            (
              await manager.addSchemeService(
                schemeId,
                { serviceId: service.id },
                "2",
              )
            ).uuid,
            identity.uuid,
          );
          const page = await manager.listServiceIdentities(schemeId, {
            limit: "50",
          });
          assert.equal(
            page.items.find((row) => row.uuid === identity.uuid)?.draftStatus,
            0,
          );
          assert.equal(
            page.items.some((row) => row.serviceCode === "ACCOUNT_VERIFY"),
            false,
          );
          const item = await manager.getSchemeService(schemeId, identity.uuid);
          assert.equal(item.status, 0);
          assert.deepEqual(
            item.operators.map((row) => row.code),
            [
              "DMT_ACCOUNT_VERIFY",
              "DMT_PAYOUT_1",
              "DMT_PAYOUT_2",
              "DMT_PAYOUT_3",
            ],
          );
          await assert.rejects(
            manager.savePricingWorkspace(
              schemeId,
              identity.uuid,
              { revision: item.revision, status: 1, rows: [] },
              "2",
            ),
            { code: "TRANSFER_PRICING_REQUIRED" },
          );
          const rows = item.operators.map((row, index) => ({
            operatorId: row.id,
            charge: { type: "flat", value: rates[index] },
            instantCharge: index
              ? { type: "flat", value: String(index) }
              : null,
            coinsMultiplier: "0",
          }));
          await assert.rejects(
            manager.savePricingWorkspace(
              schemeId,
              identity.uuid,
              { revision: item.revision, status: 1, rows: rows.slice(1) },
              "2",
            ),
            { code: "TRANSFER_PRICING_REQUIRED" },
          );
          let draft = item;
          for (const row of rows) {
            draft = await manager.savePricingWorkspace(
              schemeId,
              identity.uuid,
              { revision: draft.revision, rows: [row] },
              "2",
            );
          }
          assert.deepEqual(
            draft.operators.map((row) => row.pricing.charge.value),
            rates,
          );
          draft = await manager.savePricingWorkspace(
            schemeId,
            identity.uuid,
            { revision: draft.revision, status: 1, rows: [] },
            "2",
          );
          assert.notEqual(draft.publishedStatus, 1);
          await assert.rejects(
            transfer.resolvePublishedTransferPricing(db, schemeId, request),
            { code: "TRANSFER_PRICING_UNAVAILABLE" },
          );
          const review = await publish(schemeId, draft.version.id);
          assert.equal(
            review.changes
              .find((row) => row.serviceName === "DMT")
              .changes.filter((change) => change.operatorId).length,
            4,
          );
          assert.equal(
            (await manager.getSchemeService(schemeId, identity.uuid))
              .publishedStatus,
            1,
          );
          const live = (
            await manager.listServiceIdentities(schemeId, { limit: "50" })
          ).items.find((row) => row.uuid === identity.uuid);
          assert.equal(live.liveStatus, 0);
          await manager.setServiceAvailability(
            schemeId,
            identity.uuid,
            { status: 1, revision: live.statusRevision },
            "2",
          );
          return identity;
        }
        try {
          assert.deepEqual(
            (
              await manager.listEligibleServices("1", {
                view: "catalogue",
                search: "Account Verify",
              })
            ).items,
            [],
          );
          // Keep legacy Add Money history separate from the current scheme template.
          const [legacy] = await db.execute(
            "INSERT INTO schemes(code,name) VALUES ('LEGACY-DMT-TEST','Legacy DMT fixture')",
          );
          const [legacyDraft] = await db.execute(
            "INSERT INTO scheme_versions(scheme_id,version_number,created_by) VALUES (?,1,2)",
            [legacy.insertId],
          );
          const addMoneyVersion = String(legacyDraft.insertId);
          await db.execute(
            `INSERT INTO scheme_services (scheme_version_id, service_id, status)
        SELECT ?,id,1 FROM services WHERE code='ADD_MONEY'`,
            [addMoneyVersion],
          );
          await db.execute(
            `INSERT INTO scheme_add_money_configurations
        (scheme_version_id, service_code, enabled, effective_from, rounding_mode, gateway_selection, created_by, updated_by)
        VALUES (?, 'ADD_MONEY', 1, '2026-01-01 00:00:00', 'HALF_UP', 'EXPLICIT', 2, 2)`,
            [addMoneyVersion],
          );
          await manager.publishVersion(
            String(legacy.insertId),
            addMoneyVersion,
            "2",
          );
          const identity = await configure("1", [
            "4.00",
            "15.00",
            "25.00",
            "50.00",
          ]);
          // Custom schemes now inherit catalogue services and must publish before activation.
          const another = await manager.createScheme(
            { code: "DMT-FIXTURE", name: "Second DMT scheme" },
            "2",
          );
          const otherIdentity = (
            await manager.listServiceIdentities(another.id, { limit: "50" })
          ).items.find((row) => row.serviceCode === "DMT");
          const copied = await manager.getSchemeService(
            another.id,
            otherIdentity.uuid,
          );
          const rates = ["5.00", "30.00", "31.00", "55.00"];
          await manager.savePricingWorkspace(
            another.id,
            otherIdentity.uuid,
            {
              revision: copied.revision,
              rows: copied.operators.map((row, index) => ({
                operatorId: row.id,
                charge: { type: "flat", value: rates[index] },
                instantCharge: index
                  ? { type: "flat", value: String(index) }
                  : null,
                coinsMultiplier: "0",
              })),
            },
            "2",
          );
          await publish(another.id, another.initialVersion.id);
          await manager.setSchemeStatus(another.id, "2", {}, 1);
          await manager.setServiceAvailability(
            another.id,
            otherIdentity.uuid,
            { status: 1, revision: otherIdentity.statusRevision },
            "2",
          );
          assert.equal(
            (await transfer.resolvePublishedTransferPricing(db, "1", request))
              .pricingSubtotalPaise,
            "11500",
          );
          assert.equal(
            (
              await transfer.resolvePublishedTransferPricing(
                db,
                another.id,
                request,
              )
            ).pricingSubtotalPaise,
            "13000",
          );
          assert.equal(
            (
              await transfer.resolvePublishedTransferPricing(db, "1", {
                service: "ACCOUNT_VERIFY",
              })
            ).chargePaise,
            "400",
          );
          const [[addMoney]] = await db.execute(
            `SELECT v.status, c.enabled, c.revision FROM scheme_versions v
        JOIN scheme_add_money_configurations c ON c.scheme_version_id=v.id WHERE v.id=?`,
            [addMoneyVersion],
          );
          assert.deepEqual(addMoney, {
            status: "published",
            enabled: 1,
            revision: 1,
          });
          await dmt.test(
            "live status changes independently of pricing drafts and PG5",
            async () => {
              const target = another.id;
              const uuid = otherIdentity.uuid;
              const statusFor = async () =>
                (
                  await manager.listServiceIdentities(target, { limit: "50" })
                ).items.find((row) => row.uuid === uuid);
              const original = await manager.getSchemeService(target, uuid);
              const before = await statusFor();
              await manager.setServiceAvailability(
                target,
                uuid,
                { status: 0, revision: before.statusRevision },
                "2",
              );
              assert.equal((await statusFor()).liveStatus, 0);
              await assert.rejects(
                manager.setServiceAvailability(
                  target,
                  uuid,
                  { status: 1, revision: before.statusRevision },
                  "2",
                ),
                { code: "SCHEME_STATUS_STALE" },
              );
              const disabled = await statusFor();
              await manager.setServiceAvailability(
                target,
                uuid,
                { status: 1, revision: disabled.statusRevision },
                "2",
              );
              assert.equal((await statusFor()).liveStatus, 1);
              assert.deepEqual(
                (await manager.getSchemeService(target, uuid)).operators,
                original.operators,
              );
              assert.equal(
                (await manager.getSchemeService("1", identity.uuid))
                  .publishedStatus,
                1,
              );
              const [[retained]] = await db.execute(
                `SELECT v.status, c.enabled, c.revision FROM scheme_versions v
          JOIN scheme_add_money_configurations c ON c.scheme_version_id=v.id WHERE v.id=?`,
                [addMoneyVersion],
              );
              assert.deepEqual(retained, addMoney);
              const [events] = await db.execute(
                `SELECT action FROM scheme_audit_events
          WHERE scheme_id=? AND scheme_version_id IS NULL AND action='LIVE_SERVICE_STATUS_CHANGED' ORDER BY id`,
                [target],
              );
              assert.deepEqual(
                events.map((event) => event.action),
                [
                  "LIVE_SERVICE_STATUS_CHANGED",
                  "LIVE_SERVICE_STATUS_CHANGED",
                  "LIVE_SERVICE_STATUS_CHANGED",
                ],
              );
            },
          );

          const { createPayoutService } =
            await import("../src/modules/payments/payout/payout.service.js");
          const {
            recipientNumberFingerprint,
            verificationDestinationFingerprint,
          } = await import("../src/modules/payments/payout/recipientAccess.js");
          const savedBankKey = process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
          process.env.BANK_ACCOUNT_ENCRYPTION_KEY = Buffer.alloc(
            32,
            21,
          ).toString("base64");
          dmt.after(() => {
            if (savedBankKey === undefined)
              delete process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
            else process.env.BANK_ACCOUNT_ENCRYPTION_KEY = savedBankKey;
          });
          const ownNumber = (userId) => `+9199999${userId.padStart(5, "0")}`;
          async function linkFixtureDestination(userId, beneficiaryId) {
            const digest = recipientNumberFingerprint(
              userId,
              ownNumber(userId),
            );
            await db.execute(
              "INSERT INTO dmt_saved_recipient_numbers (payer_id, number_fingerprint) VALUES (?, ?)",
              [userId, digest],
            );
            await db.execute(
              `UPDATE payout_beneficiaries SET recipient_id=
          (SELECT id FROM dmt_saved_recipient_numbers WHERE payer_id=? AND number_fingerprint=?) WHERE id=?`,
              [userId, digest, beneficiaryId],
            );
          }
          const verificationService = (repository) =>
            createPayoutService({ repository });
          const verification = verificationService(
            createMysqlPaymentRepository(db, {
              accountVerificationQuoteTtlSeconds: 120,
            }),
          );
          const verifyOwner = await newWallet("21");
          const verifyOther = await newWallet("22");
          await linkFixtureDestination("21", verifyOwner.id);
          await linkFixtureDestination("22", verifyOther.id);
          await db.execute("UPDATE users SET scheme_id=? WHERE id=22", [
            another.id,
          ]);
          await db.execute(
            "UPDATE payout_beneficiaries SET verification_status='NOT_VERIFIED' WHERE id=?",
            [verifyOwner.id],
          );
          await db.execute(
            "UPDATE payout_beneficiaries SET verification_status='NOT_VERIFIED' WHERE id=?",
            [verifyOther.id],
          );
          const verifyInput = { userId: "21", beneficiaryId: verifyOwner.id };
          const confirmVerification = (
            quote,
            idempotencyKey,
            userId = "21",
          ) => ({
            userId,
            quoteId: quote.id,
            fingerprint: quote.fingerprint,
            idempotencyKey,
          });

          await dmt.test(
            "account verification is owner-scoped, immutable, scheme-priced and blocks execution",
            async () => {
              await assert.rejects(
                verificationService(
                  unconfiguredRepository,
                ).quoteAccountVerification(verifyInput),
                { code: "ACCOUNT_VERIFICATION_QUOTE_UNAVAILABLE" },
              );
              await assert.rejects(
                verification.quoteAccountVerification({
                  beneficiaryId: verifyOwner.id,
                }),
                { statusCode: 401 },
              );
              await assert.rejects(
                verification.quoteAccountVerification({
                  ...verifyInput,
                  userId: "22",
                }),
                { statusCode: 404 },
              );
              const quote =
                await verification.quoteAccountVerification(verifyInput);
              assert.deepEqual(Object.keys(quote).sort(), [
                "beneficiaryId",
                "currency",
                "expiresAt",
                "feePayerId",
                "fingerprint",
                "id",
                "recipientId",
                "schemeId",
                "schemeVersionId",
                "verificationChargePaise",
              ]);
              assert.equal(quote.feePayerId, "21");
              assert.equal(quote.verificationChargePaise, "400");
              assert.equal(quote.schemeId, "1");
              assert.equal(
                (
                  await verification.quoteAccountVerification({
                    userId: "22",
                    beneficiaryId: verifyOther.id,
                  })
                ).verificationChargePaise,
                "500",
              );
              const [[{ snapshot }]] = await db.execute(
                "SELECT snapshot FROM dmt_account_verification_quotes WHERE id=?",
                [quote.id],
              );
              assert.equal(snapshot.pricing.operatorCode, "DMT_ACCOUNT_VERIFY");
              assert.equal(snapshot.pricing.versionId, quote.schemeVersionId);
              assert.equal(snapshot.pricing.slab, null);
              assert.doesNotMatch(
                JSON.stringify(snapshot),
                /provider-beneficiary-21/,
              );
              await assert.rejects(
                db.execute(
                  "UPDATE dmt_account_verification_quotes SET fingerprint=? WHERE id=?",
                  ["0".repeat(64), quote.id],
                ),
                { code: "ER_SIGNAL_EXCEPTION" },
              );
              await assert.rejects(
                db.execute(
                  "DELETE FROM dmt_account_verification_quotes WHERE id=?",
                  [quote.id],
                ),
                { code: "ER_SIGNAL_EXCEPTION" },
              );
              await assert.rejects(
                verification.confirmAccountVerification(
                  confirmVerification(quote, "verify-owner-key", "22"),
                ),
                { statusCode: 404 },
              );
              const input = confirmVerification(quote, "verify-owner-key");
              await assert.rejects(
                verification.confirmAccountVerification({
                  ...input,
                  fingerprint: "0".repeat(64),
                }),
                { code: "ACCOUNT_VERIFICATION_QUOTE_CHANGED" },
              );
              const attempts = await Promise.all([
                verification.confirmAccountVerification(input),
                verification.confirmAccountVerification(input),
              ]);
              assert.deepEqual(attempts.map((row) => row.replayed).sort(), [
                false,
                true,
              ]);
              assert.equal(attempts[0].attemptId, attempts[1].attemptId);
              assert.equal(attempts[0].status, "BLOCKED");
              assert.equal(
                attempts[0].reason,
                "ACCOUNT_VERIFICATION_POLICY_BLOCKED",
              );
              const { attemptId } = attempts[0];
              assert.equal(
                (
                  await verification.getAccountVerificationAttempt({
                    userId: "21",
                    attemptId,
                  })
                ).status,
                "BLOCKED",
              );
              await assert.rejects(
                verification.getAccountVerificationAttempt({
                  userId: "22",
                  attemptId,
                }),
                { statusCode: 404 },
              );
              await assert.rejects(
                verification.confirmAccountVerification(
                  confirmVerification(quote, "verify-double-use"),
                ),
                { code: "ACCOUNT_VERIFICATION_QUOTE_USED" },
              );
              assert.deepEqual(
                await verification.quoteAccountVerification(verifyInput),
                quote,
              );
              const [[effects]] = await db.query(`SELECT
          (SELECT COUNT(*) FROM wallet_ledger_entries WHERE user_id=21) AS ledger,
          (SELECT COUNT(*) FROM payouts WHERE user_id=21) AS payouts,
          (SELECT COUNT(*) FROM dmt_account_verification_attempts WHERE user_id=21) AS attempts,
          (SELECT verification_status FROM payout_beneficiaries WHERE user_id=21) AS beneficiaryStatus`);
              assert.deepEqual(effects, {
                ledger: "0",
                payouts: "0",
                attempts: "1",
                beneficiaryStatus: "NOT_VERIFIED",
              });
              assert.equal(await balance("21"), "0.00");
            },
          );

          await dmt.test(
            "changed destinations and expired account verification quotes cannot create attempts",
            async () => {
              const quote =
                await verification.quoteAccountVerification(verifyInput);
              await db.execute(
                "UPDATE payout_beneficiaries SET provider_beneficiary_reference=? WHERE id=?",
                ["updated-fixture-destination", verifyOwner.id],
              );
              await assert.rejects(
                verification.confirmAccountVerification(
                  confirmVerification(quote, "verify-destination"),
                ),
                { code: "ACCOUNT_VERIFICATION_QUOTE_CHANGED" },
              );
              const short = verificationService(
                createMysqlPaymentRepository(db, {
                  accountVerificationQuoteTtlSeconds: 1,
                }),
              );
              const timeLimited =
                await short.quoteAccountVerification(verifyInput);
              await delay(1050);
              await assert.rejects(
                verification.confirmAccountVerification(
                  confirmVerification(timeLimited, "verify-expiry"),
                ),
                { code: "ACCOUNT_VERIFICATION_QUOTE_EXPIRED" },
              );
              await assert.rejects(
                repo.confirmAccountVerificationQuote(
                  confirmVerification(timeLimited, `browser:${timeLimited.id}`),
                  { recordOnly: true },
                ),
                { code: "ACCOUNT_VERIFICATION_QUOTE_EXPIRED" },
              );
            },
          );

          await dmt.test(
            "account verification attempt rollback permits a safe retry",
            async () => {
              const quote =
                await verification.quoteAccountVerification(verifyInput);
              const input = confirmVerification(quote, "verify-rollback");
              const fault = verificationService(
                createMysqlPaymentRepository({
                  getConnection: async () => {
                    const connection = await db.getConnection();
                    return new Proxy(connection, {
                      get(target, key) {
                        if (key === "execute")
                          return (sql, params) =>
                            sql.includes("WHERE quote_id = ? AND user_id")
                              ? target.execute(
                                  "SELECT * FROM missing_verification_fixture_table",
                                )
                              : target.execute(sql, params);
                        const property = Reflect.get(target, key);
                        return typeof property === "function"
                          ? property.bind(target)
                          : property;
                      },
                    });
                  },
                }),
              );
              await assert.rejects(fault.confirmAccountVerification(input), {
                code: "PAYMENT_CAPABILITY_UNAVAILABLE",
              });
              const [[{ attempts }]] = await db.execute(
                "SELECT COUNT(*) AS attempts FROM dmt_account_verification_attempts WHERE quote_id=?",
                [quote.id],
              );
              assert.equal(attempts, "0");
              assert.equal(
                (await verification.confirmAccountVerification(input)).replayed,
                false,
              );
            },
          );

          const owner = await fundFixturePayout("18", "40000");
          const dmtPolicy = {
            ...payoutPolicy,
            serviceCode: "DMT",
            serviceId: identity.serviceId,
            instant: false,
            // Synthetic amounts only. Production tax needs its own approved rule.
            calculateFees: ({ pricing }) => ({
              feePaise: String(
                BigInt(pricing.chargePaise) +
                  BigInt(pricing.instantChargePaise),
              ),
              taxPaise: "37",
              discountPaise: "0",
            }),
          };
          const dmtRepository = createMysqlPaymentRepository(db, {
            payoutPolicy: dmtPolicy,
          });
          await dmt.test(
            "saved recipient numbers isolate payer accounts and show only verified banks",
            async () => {
              const saved = await newWallet("23");
              await newWallet("24");
              const service = verificationService(
                createMysqlPaymentRepository(db, {
                  payoutPolicy: dmtPolicy,
                  accountVerificationQuoteTtlSeconds: 120,
                }),
              );
              const existing = await service.quotePayout({
                userId: "23",
                beneficiaryId: saved.id,
                amount: "100.00",
              });
              assert.equal(existing.feePaise, "1500");
              await assert.rejects(
                service.quoteAccountVerification({
                  userId: "23",
                  beneficiaryId: saved.id,
                }),
                { code: "NOT_FOUND" },
              );
              await db.execute(
                "UPDATE payout_beneficiaries SET provider_beneficiary_reference='replacement-fixture-reference' WHERE id=?",
                [saved.id],
              );
              await assert.rejects(
                service.confirmPayout(
                  confirmation(existing, "23", "payout-legacy-edit"),
                ),
                { code: "PAYOUT_INELIGIBLE" },
              );

              const otherNumber = ownNumber("24");
              const details = {
                recipientNumber: otherNumber,
                accountNumber: "000001234567",
                ifscCode: "TEST0000123",
              };
              const lookup = (userId, recipientNumber) =>
                service.listRecipientBankChoices({ userId, recipientNumber });
              assert.deepEqual(await lookup("23", otherNumber), []);
              assert.deepEqual(await lookup("23", "+918888888887"), []);
              await assert.rejects(
                service.listRecipientBankChoices({
                  recipientNumber: otherNumber,
                }),
                { statusCode: 401 },
              );
              const [added, duplicate] = await Promise.all([
                service.createBeneficiary({ userId: "23", details }),
                service.createBeneficiary({
                  userId: "23",
                  details: {
                    ...details,
                    recipientNumber: otherNumber.slice(3),
                    ifscCode: details.ifscCode.toLowerCase(),
                  },
                }),
              ]);
              assert.deepEqual(added, duplicate);
              const other = await service.createBeneficiary({
                userId: "24",
                details,
              });
              assert.notEqual(added.id, other.id);
              assert.equal(added.masked_account_reference, "ending in 4567");
              assert.equal(added.verification_status, "NOT_VERIFIED");
              assert.doesNotMatch(JSON.stringify(added), /000001234567/);
              const previewRecipient = await dmtRepository.getDmtRecipient({
                userId: "23",
                recipientNumber: otherNumber,
              });
              assert.deepEqual(previewRecipient.verifiedBanks, []);
              assert.deepEqual(previewRecipient.otherBanks, [
                {
                  id: added.id,
                  maskedAccount: "ending in 4567",
                  ifsc: "TEST0000123",
                  status: "NOT_VERIFIED",
                  attempt: null,
                },
              ]);
              await assert.rejects(
                dmtRepository.getDmtRecipient({
                  userId: "24",
                  recipientId: previewRecipient.recipientId,
                }),
                { statusCode: 404 },
              );
              await assert.rejects(
                dmtRepository.addBankDestination({
                  userId: "24",
                  recipientId: previewRecipient.recipientId,
                  details: {
                    accountNumber: details.accountNumber,
                    ifscCode: details.ifscCode,
                  },
                }),
                { statusCode: 404 },
              );
              assert.equal(
                (await service.listBeneficiaries("24")).some(
                  (row) => row.id === added.id,
                ),
                false,
              );
              assert.equal(
                (await service.listBeneficiaries("23")).some(
                  (row) => row.id === other.id,
                ),
                false,
              );
              await assert.rejects(
                service.quotePayout({
                  userId: "23",
                  beneficiaryId: added.id,
                  amount: "100.00",
                }),
                { code: "PAYOUT_INELIGIBLE" },
              );
              const fresh = { userId: "23", beneficiaryId: added.id };
              const [quote, retry] = await Promise.all([
                service.quoteAccountVerification(fresh),
                service.quoteAccountVerification(fresh),
              ]);
              assert.deepEqual(quote, retry);
              assert.equal(quote.verificationChargePaise, "400");
              assert.equal(quote.feePayerId, "23");
              assert.notEqual(
                quote.recipientId,
                (
                  await service.quoteAccountVerification({
                    userId: "24",
                    beneficiaryId: other.id,
                  })
                ).recipientId,
              );
              assert.deepEqual(await lookup("23", otherNumber), []);
              const [first, replay] = await Promise.all([
                service.confirmAccountVerification(
                  confirmVerification(quote, "new-bank-confirmation", "23"),
                ),
                service.confirmAccountVerification(
                  confirmVerification(quote, "new-bank-confirmation", "23"),
                ),
              ]);
              assert.equal(first.attemptId, replay.attemptId);
              assert.equal(first.status, "BLOCKED");
              const restored = await dmtRepository.getDmtRecipient({
                userId: "23",
                recipientId: previewRecipient.recipientId,
              });
              assert.deepEqual(restored.otherBanks[0].attempt, {
                id: first.attemptId,
                status: "BLOCKED",
              });
              assert.equal(
                await dmtRepository.recordBeneficiaryVerification({
                  userId: "23",
                  beneficiaryId: added.id,
                  normalizedResult: { status: "VERIFIED" },
                }),
                null,
              );
              await assert.rejects(
                db.execute(
                  "UPDATE payout_beneficiaries SET bank_ifsc_code='TEST0000456' WHERE id=?",
                  [added.id],
                ),
                { code: "ER_SIGNAL_EXCEPTION" },
              );
              const second = await dmtRepository.addBankDestination({
                userId: "23",
                recipientId: previewRecipient.recipientId,
                details: {
                  accountNumber: "000001234568",
                  ifscCode: details.ifscCode,
                },
              });
              assert.notEqual(second.id, added.id);
              const secondQuote = await service.quoteAccountVerification({
                userId: "23",
                beneficiaryId: second.id,
              });
              assert.equal(secondQuote.recipientId, quote.recipientId);
              await assert.rejects(
                service.quotePayout({
                  userId: "23",
                  beneficiaryId: second.id,
                  amount: "100.00",
                }),
                { code: "PAYOUT_INELIGIBLE" },
              );
              await assert.rejects(
                service.quotePayout({
                  userId: "23",
                  beneficiaryId: added.id,
                  amount: "100.00",
                }),
                { code: "PAYOUT_INELIGIBLE" },
              );
              const [[counts]] = await db.execute(
                `SELECT
          (SELECT COUNT(*) FROM dmt_account_verification_quotes WHERE beneficiary_id=?) AS quotes,
          (SELECT COUNT(*) FROM dmt_account_verification_attempts WHERE beneficiary_id=?) AS attempts,
          (SELECT COUNT(*) FROM wallet_ledger_entries WHERE user_id=23) AS ledger`,
                [added.id, added.id],
              );
              assert.deepEqual(counts, {
                quotes: "1",
                attempts: "1",
                ledger: "0",
              });
              // Supply a trusted-success fixture to exercise the payout branch after verification.
              await db.execute(
                "UPDATE payout_beneficiaries SET verification_status='VERIFIED' WHERE id=?",
                [added.id],
              );
              assert.deepEqual(await lookup("23", otherNumber), []);
              await assert.rejects(
                service.quotePayout({
                  userId: "23",
                  beneficiaryId: added.id,
                  amount: "100.00",
                }),
                { code: "PAYOUT_INELIGIBLE" },
              );
              const [[destination]] = await db.execute(
                "SELECT gateway,provider_beneficiary_reference FROM payout_beneficiaries WHERE id=?",
                [added.id],
              );
              await db.execute(
                `INSERT INTO dmt_destination_verification_evidence
          (beneficiary_id,payer_id,recipient_id,destination_fingerprint,evidence_reference,valid_until)
          VALUES (?,23,?,?, 'test-only-verified-destination', UTC_TIMESTAMP(3) + INTERVAL 1 HOUR)`,
                [
                  added.id,
                  quote.recipientId,
                  verificationDestinationFingerprint(destination),
                ],
              );
              const choices = await lookup("23", otherNumber);
              assert.deepEqual(
                choices.map((row) => row.id),
                [added.id],
              );
              assert.doesNotMatch(
                JSON.stringify(choices),
                /000001234567|test-only-verified-destination|9999900024/,
              );
              assert.deepEqual(await lookup("24", otherNumber), []);
              const ownQuote = await service.quoteAccountVerification({
                userId: "24",
                beneficiaryId: other.id,
              });
              const [[ownDestination]] = await db.execute(
                "SELECT gateway,provider_beneficiary_reference FROM payout_beneficiaries WHERE id=?",
                [other.id],
              );
              await db.execute(
                "UPDATE payout_beneficiaries SET verification_status='VERIFIED' WHERE id=?",
                [other.id],
              );
              await db.execute(
                `INSERT INTO dmt_destination_verification_evidence
          (beneficiary_id,payer_id,recipient_id,destination_fingerprint,evidence_reference,valid_until)
          VALUES (?,24,?,?, 'test-only-own-number', UTC_TIMESTAMP(3) + INTERVAL 1 HOUR)`,
                [
                  other.id,
                  ownQuote.recipientId,
                  verificationDestinationFingerprint(ownDestination),
                ],
              );
              assert.deepEqual(
                (await lookup("24", otherNumber)).map((row) => row.id),
                [other.id],
              );
              assert.deepEqual(
                (await lookup("23", otherNumber)).map((row) => row.id),
                [added.id],
              );
              assert.deepEqual(await lookup("23", ownNumber("23")), []);
              const afterVerification = await service.quotePayout({
                userId: "23",
                beneficiaryId: added.id,
                amount: "100.00",
              });
              assert.equal(afterVerification.feePaise, "1500");
              const preview = {
                userId: "23",
                recipientId: previewRecipient.recipientId,
                beneficiaryId: added.id,
                amount: "100.00",
                mode: "IMPS",
              };
              const dmtVersion = (
                await manager.getSchemeService("1", identity.uuid)
              ).version.versionNumber;
              const {
                id,
                fingerprint,
                expiresAt,
                verificationEvidenceId,
                ...display
              } = await dmtRepository.previewDmtPayout(preview);
              assert.match(verificationEvidenceId, /^[1-9]\d*$/);
              assert.deepEqual(display, {
                beneficiaryId: added.id,
                mode: "IMPS",
                schemeVersion: dmtVersion,
                currency: "INR",
                enteredAmountPaise: "10000",
                transferAmountPaise: "8400",
                slabChargePaise: "1500",
                instantChargePaise: "100",
                previewTotalPaise: "10000",
                previewOnly: true,
              });
              assert.ok(Date.parse(expiresAt) > Date.now());
              assert.equal(
                (
                  await dmtRepository.previewDmtPayout(preview, {
                    id,
                    fingerprint,
                  })
                ).id,
                id,
              );
              for (const mode of ["IMPS", "NEFT", "RTGS"]) {
                const terms = { ...preview, mode };
                const issued = await dmtRepository.previewDmtPayout(terms);
                const checked = await dmtRepository.previewDmtPayout(terms, {
                  id: issued.id,
                  fingerprint: issued.fingerprint,
                });
                assert.deepEqual(
                  [
                    checked.mode,
                    checked.enteredAmountPaise,
                    checked.transferAmountPaise,
                    checked.slabChargePaise,
                    checked.instantChargePaise,
                    checked.previewTotalPaise,
                  ],
                  [mode, "10000", "8400", "1500", "100", "10000"],
                );
              }
              for (const changed of [{ amount: "101" }, { mode: "NEFT" }]) {
                await assert.rejects(
                  dmtRepository.previewDmtPayout(
                    { ...preview, ...changed },
                    { id, fingerprint },
                  ),
                  { code: "DMT_PREVIEW_CHANGED" },
                );
              }
              await assert.rejects(
                dmtRepository.previewDmtPayout({ ...preview, mode: "UPI" }),
                { code: "DMT_MODE_INVALID" },
              );
              await assert.rejects(
                dmtRepository.previewDmtPayout({
                  ...preview,
                  amount: "100.001",
                }),
                { statusCode: 400 },
              );
              await assert.rejects(
                dmtRepository.previewDmtPayout(preview, {
                  id,
                  fingerprint: "b".repeat(64),
                }),
                { code: "DMT_PREVIEW_CHANGED" },
              );
              await db.execute("UPDATE users SET scheme_id=? WHERE id=23", [
                another.id,
              ]);
              await assert.rejects(
                dmtRepository.previewDmtPayout(preview, { id, fingerprint }),
                { code: "DMT_PREVIEW_CHANGED" },
              );
              await db.execute("UPDATE users SET scheme_id=1 WHERE id=23");
              const expiredPreview = "00000000-0000-4000-a000-000000000001";
              await db.execute(
                `INSERT INTO payout_quotes
          SELECT ?,user_id,beneficiary_id,scheme_id,scheme_version_id,snapshot,fingerprint,
            UTC_TIMESTAMP(3)-INTERVAL 2 MINUTE, UTC_TIMESTAMP(3)-INTERVAL 1 MINUTE FROM payout_quotes WHERE id=?`,
                [expiredPreview, id],
              );
              await assert.rejects(
                dmtRepository.previewDmtPayout(preview, {
                  id: expiredPreview,
                  fingerprint,
                }),
                { code: "DMT_PREVIEW_EXPIRED" },
              );
              await assert.rejects(
                dmtRepository.previewDmtPayout({ ...preview, userId: "24" }),
                { statusCode: 404 },
              );
              await assert.rejects(
                dmtRepository.previewDmtPayout({
                  ...preview,
                  beneficiaryId: second.id,
                }),
                { code: "DMT_BANK_UNVERIFIED" },
              );
              await assert.rejects(service.quoteAccountVerification(fresh), {
                code: "ACCOUNT_VERIFICATION_ALREADY_VERIFIED",
              });
              const [[secondDestination]] = await db.execute(
                "SELECT gateway,provider_beneficiary_reference FROM payout_beneficiaries WHERE id=?",
                [second.id],
              );
              await db.execute(
                "UPDATE payout_beneficiaries SET verification_status='VERIFIED' WHERE id=?",
                [second.id],
              );
              await db.execute(
                `INSERT INTO dmt_destination_verification_evidence
          (beneficiary_id,payer_id,recipient_id,destination_fingerprint,evidence_reference,valid_until)
          VALUES (?,23,?,?, 'test-only-second-bank', UTC_TIMESTAMP(3) + INTERVAL 1 HOUR)`,
                [
                  second.id,
                  quote.recipientId,
                  verificationDestinationFingerprint(secondDestination),
                ],
              );
              assert.deepEqual(
                (await lookup("23", otherNumber)).map((row) => row.id).sort(),
                [added.id, second.id].sort(),
              );
              const multiple = await dmtRepository.getDmtRecipient({
                userId: "23",
                recipientId: previewRecipient.recipientId,
              });
              assert.deepEqual(
                multiple.verifiedBanks.map((row) => row.id).sort(),
                [added.id, second.id].sort(),
              );
              await db.execute(
                "UPDATE dmt_destination_verification_evidence SET revoked_at=UTC_TIMESTAMP(3) WHERE beneficiary_id=?",
                [added.id],
              );
              await assert.rejects(
                dmtRepository.previewDmtPayout(preview, { id, fingerprint }),
                { code: "DMT_BANK_UNVERIFIED" },
              );
              assert.deepEqual(
                (await lookup("23", otherNumber)).map((row) => row.id),
                [second.id],
              );
              await assert.rejects(
                service.confirmPayout(
                  confirmation(
                    afterVerification,
                    "23",
                    "revoked-bank-evidence",
                  ),
                ),
                { code: "PAYOUT_INELIGIBLE" },
              );
            },
          );
          await dmt.test(
            "recipient registration is owner-scoped, atomic and reusable before bank save",
            async () => {
              const input = {
                userId: "23",
                recipientNumber: "9888888894",
                fullName: "Fixture Recipient",
                city: "Pune",
                dateOfBirth: "1994-03-20",
              };
              const { recipientNumber, ...fields } = input;
              const { userId, ...details } = fields;
              assert.equal(
                (
                  await dmtRepository.getDmtRecipient({
                    userId,
                    recipientNumber,
                  })
                ).recipientId,
                null,
              );
              const [recipientId, replay] = await Promise.all([
                dmtRepository.registerDmtRecipient(input),
                dmtRepository.registerDmtRecipient({
                  ...input,
                  recipientNumber: "+91" + recipientNumber,
                }),
              ]);
              assert.equal(replay, recipientId);
              const empty = await dmtRepository.getDmtRecipient({
                userId,
                recipientId,
              });
              assert.deepEqual(empty, {
                recipientId,
                recipientDetails: details,
                verifiedBanks: [],
                otherBanks: [],
              });
              assert.doesNotMatch(
                JSON.stringify(empty),
                /9888888894|number_fingerprint/,
              );
              assert.deepEqual(
                await dmtRepository.getDmtRecipient({
                  userId,
                  recipientNumber,
                }),
                empty,
              );
              await assert.rejects(
                dmtRepository.registerDmtRecipient({
                  ...input,
                  city: "Mumbai",
                }),
                { code: "DMT_RECIPIENT_ALREADY_REGISTERED" },
              );
              await assert.rejects(
                dmtRepository.registerDmtRecipient({
                  ...input,
                  dateOfBirth: "2024-02-31",
                }),
                { code: "DMT_RECIPIENT_DOB_INVALID" },
              );
              assert.equal(
                (
                  await dmtRepository.getDmtRecipient({
                    userId: "24",
                    recipientNumber,
                  })
                ).recipientId,
                null,
              );
              await assert.rejects(
                dmtRepository.getDmtRecipient({ userId: "24", recipientId }),
                { statusCode: 404 },
              );
              const other = await dmtRepository.registerDmtRecipient({
                ...input,
                userId: "24",
                city: "Mumbai",
              });
              assert.notEqual(other, recipientId);
              const bank = await dmtRepository.addBankDestination({
                userId,
                recipientId,
                details: {
                  accountNumber: "123456789012",
                  ifscCode: "TEST0000123",
                },
              });
              assert.equal(
                (await dmtRepository.getDmtRecipient({ userId, recipientId }))
                  .otherBanks[0].id,
                bank.id,
              );
              assert.deepEqual(
                (
                  await dmtRepository.getDmtRecipient({
                    userId: "24",
                    recipientId: other,
                  })
                ).otherBanks,
                [],
              );
              const nextNumber = "9888888895";
              await db.query(`CREATE TRIGGER fixture_recipient_detail_failure BEFORE INSERT ON dmt_saved_recipient_details FOR EACH ROW
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture rollback'`);
              try {
                await assert.rejects(
                  dmtRepository.registerDmtRecipient({
                    ...input,
                    recipientNumber: nextNumber,
                  }),
                  { code: "PAYMENT_CAPABILITY_UNAVAILABLE" },
                );
                assert.equal(
                  (
                    await dmtRepository.getDmtRecipient({
                      userId,
                      recipientNumber: nextNumber,
                    })
                  ).recipientId,
                  null,
                );
              } finally {
                await db.query("DROP TRIGGER fixture_recipient_detail_failure");
              }
              const legacyNumber = "9888888896";
              const legacyBank = await dmtRepository.addBankDestination({
                userId,
                recipientNumber: legacyNumber,
                details: {
                  accountNumber: "123456789013",
                  ifscCode: "TEST0000123",
                },
              });
              const legacy = await dmtRepository.getDmtRecipient({
                userId,
                recipientNumber: legacyNumber,
              });
              assert.equal(legacy.recipientDetails, undefined);
              assert.equal(
                await dmtRepository.registerDmtRecipient({
                  ...input,
                  recipientNumber: legacyNumber,
                }),
                legacy.recipientId,
              );
              assert.equal(
                (
                  await dmtRepository.getDmtRecipient({
                    userId,
                    recipientId: legacy.recipientId,
                  })
                ).otherBanks[0].id,
                legacyBank.id,
              );
            },
          );
          await dmt.test(
            "concurrent normalized saves reuse one destination and distinct accounts, IFSCs and payers remain separate",
            async () => {
              const input = {
                userId: "23",
                recipientNumber: "+918888888887",
                details: {
                  accountNumber: "000123456789",
                  ifscCode: "TEST0000123",
                },
                catalogueBank: {
                  id: "004",
                  name: "Synthetic Bank",
                  holder: "Fixture Holder",
                },
              };
              const [first, concurrent] = await Promise.all([
                dmtRepository.addBankDestination(input),
                dmtRepository.addBankDestination({
                  ...input,
                  details: {
                    accountNumber: " 000123456789 ",
                    ifscCode: "test0000123",
                  },
                  catalogueBank: {
                    ...input.catalogueBank,
                    holder: "Alternate Holder",
                  },
                }),
              ]);
              assert.equal(concurrent.id, first.id);
              assert.equal(
                (await dmtRepository.addBankDestination(input)).id,
                first.id,
              );
              assert.equal(
                (
                  await dmtRepository.addBankDestination({
                    ...input,
                    catalogueBank: { ...input.catalogueBank, id: "005" },
                  })
                ).id,
                first.id,
              );
              const second = await dmtRepository.addBankDestination({
                ...input,
                details: { ...input.details, accountNumber: "000223456789" },
              });
              const third = await dmtRepository.addBankDestination({
                ...input,
                details: { ...input.details, ifscCode: "TEST0000124" },
              });
              assert.notEqual(second.id, first.id);
              assert.notEqual(third.id, first.id);
              const recipient = await dmtRepository.getDmtRecipient({
                userId: "23",
                recipientNumber: input.recipientNumber,
              });
              assert.deepEqual(
                recipient.otherBanks.map((bank) => [
                  bank.id,
                  bank.maskedAccount,
                  bank.bankName,
                ]),
                [
                  [first.id, "ending in 6789", "Synthetic Bank"],
                  [second.id, "ending in 6789", "Synthetic Bank"],
                  [third.id, "ending in 6789", "Synthetic Bank"],
                ],
              );
              assert.deepEqual(
                await dmtRepository.getDmtRecipient({
                  userId: "23",
                  recipientId: recipient.recipientId,
                }),
                recipient,
              );
              assert.deepEqual(
                (
                  await dmtRepository.getDmtRecipient({
                    userId: "24",
                    recipientNumber: input.recipientNumber,
                  })
                ).otherBanks,
                [],
              );
              const otherPayer = await dmtRepository.addBankDestination({
                ...input,
                userId: "24",
              });
              assert.notEqual(otherPayer.id, first.id);
              assert.deepEqual(
                (
                  await dmtRepository.getDmtRecipient({
                    userId: "24",
                    recipientNumber: input.recipientNumber,
                  })
                ).otherBanks.map((bank) => bank.id),
                [otherPayer.id],
              );
              assert.doesNotMatch(JSON.stringify(recipient), /000123456789/);
              await assert.rejects(
                db.execute(
                  "UPDATE payout_beneficiaries SET display_name='Other Holder' WHERE id=?",
                  [first.id],
                ),
                { code: "ER_SIGNAL_EXCEPTION" },
              );
            },
          );
          await dmt.test(
            "payout quotes never collect the separate bank verification fee and previews cannot execute",
            async () => {
              const userId = "25";
              await fundFixturePayout(userId, "40000");
              const bankInput = {
                userId,
                recipientNumber: "+918888888885",
                details: {
                  accountNumber: "000123456782",
                  ifscCode: "TEST0000123",
                },
                catalogueBank: {
                  id: "004",
                  name: "Synthetic Bank",
                  holder: "Fixture Holder",
                },
              };
              const bank = await dmtRepository.addBankDestination(bankInput);
              const { recipientId } =
                await dmtRepository.getDmtRecipient(bankInput);
              const [[destination]] = await db.execute(
                "SELECT gateway,provider_beneficiary_reference FROM payout_beneficiaries WHERE id=?",
                [bank.id],
              );
              await db.execute(
                "UPDATE payout_beneficiaries SET verification_status='VERIFIED' WHERE id=?",
                [bank.id],
              );
              await db.execute(
                `INSERT INTO dmt_destination_verification_evidence
          (beneficiary_id,payer_id,recipient_id,destination_fingerprint,evidence_reference,valid_until)
          VALUES (?,?,?,?, 'test-only-first-fee', UTC_TIMESTAMP(3) + INTERVAL 1 HOUR)`,
                [
                  bank.id,
                  userId,
                  recipientId,
                  verificationDestinationFingerprint(destination),
                ],
              );
              const terms = {
                userId,
                recipientId,
                beneficiaryId: bank.id,
                amount: "100",
                mode: "RTGS",
              };
              const preview = await dmtRepository.previewDmtPayout(terms);
              assert.equal(
                Object.hasOwn(preview, "accountVerificationChargePaise"),
                false,
              );
              await assert.rejects(
                dmtRepository.confirmPayoutQuote(
                  confirmation(preview, userId, "blocked-dmt-preview"),
                ),
                { code: "PAYOUT_POLICY_BLOCKED" },
              );
              await db.execute("UPDATE users SET scheme_id=? WHERE id=?", [
                another.id,
                userId,
              ]);
              const alternateQuote = await dmtRepository.issuePayoutQuote({
                ...terms,
                principalPaise: "10000",
              });
              assert.equal(
                Object.hasOwn(alternateQuote, "accountVerificationChargePaise"),
                false,
              );
              assert.equal(alternateQuote.feePaise, "3000");
              await db.execute("UPDATE users SET scheme_id=1 WHERE id=?", [
                userId,
              ]);
              await assert.rejects(
                dmtRepository.confirmPayoutQuote(
                  confirmation(alternateQuote, userId, "alternate-dmt-price"),
                ),
                { code: "PAYOUT_QUOTE_CHANGED" },
              );
              const balanceBeforeWrongPath = await balance(userId);
              await assert.rejects(
                dmtRepository.issuePayoutQuote({
                  ...terms,
                  principalPaise: "10000",
                  fundingMode: "DEVELOPMENT_TEST",
                }),
              );
              assert.equal(await balance(userId), balanceBeforeWrongPath);
              const makePayout = async (key) => {
                const quote = await dmtRepository.issuePayoutQuote({
                  ...terms,
                  principalPaise: "10000",
                });
                assert.equal(
                  Object.hasOwn(quote, "accountVerificationChargePaise"),
                  false,
                );
                assert.equal(quote.feePaise, "1500");
                assert.equal(quote.fundingMode, "WALLET");
                assert.equal(quote.totalDebitPaise, "10000");
                assert.equal(quote.principalPaise, "8463");
                const { transaction: payout } =
                  await dmtRepository.confirmPayoutQuote(
                    confirmation(quote, userId, key),
                  );
                return { payout, leaseToken: await begin(payout) };
              };
              const { payout: first, leaseToken } = await makePayout(
                "dmt-first-candidate-1",
              );
              const { payout: second } = await makePayout(
                "dmt-first-candidate-2",
              );
              const outstanding = [
                {
                  status: "SUCCESS",
                  evidenceReference: "synthetic-bank-first-1",
                },
                {
                  status: "SUCCESS",
                  evidenceReference: "synthetic-bank-first-2",
                },
              ];
              await dmtRepository.markPayoutSubmissionUnknown(
                first.request_id,
                leaseToken,
              );
              assert.equal(
                Object.hasOwn(
                  await dmtRepository.previewDmtPayout(terms),
                  "firstPayout",
                ),
                false,
              );
              const results = await Promise.all(
                [first, second].map((payout, index) =>
                  dmtRepository.applyVerifiedPayoutOutcome(
                    payout.request_id,
                    outstanding[index],
                  ),
                ),
              );
              assert.deepEqual(
                results.map((row) => row.status),
                ["SUCCESS", "SUCCESS"],
              );
              await dmtRepository.applyVerifiedPayoutOutcome(
                first.request_id,
                outstanding[0],
              );
              const reasons = [
                ...(await events(first.id)),
                ...(await events(second.id)),
              ];
              assert.equal(reasons.includes("DMT_FIRST_BANK_PAYOUT"), false);
              assert.equal(
                (await dmtRepository.previewDmtPayout(terms, preview)).id,
                preview.id,
              );
              const next = await dmtRepository.previewDmtPayout(terms);
              assert.equal(Object.hasOwn(next, "firstPayout"), false);
              const laterQuote = await dmtRepository.issuePayoutQuote({
                ...terms,
                principalPaise: "10000",
              });
              assert.equal(
                Object.hasOwn(laterQuote, "accountVerificationChargePaise"),
                false,
              );
              assert.equal(laterQuote.feePaise, "1500");
              assert.equal(
                (await ledger(userId)).filter((row) =>
                  [first.id, second.id].includes(row.payout_id),
                ).length,
                2,
              );
            },
          );
          await dmt.test(
            "verification charges only after provider success and payer acceptance",
            async () => {
              const userId = "23";
              const recipientNumber = "9888888893";
              await postLegacyCredit(
                userId,
                "fixture-verification-funding",
                "10000",
              );
              const balanceBefore = await balance(userId);
              const ledgerBefore = await ledger(userId);
              const add = (accountNumber) =>
                dmtRepository.addBankDestination({
                  userId,
                  recipientNumber,
                  details: { accountNumber, ifscCode: "TEST0000123" },
                  catalogueBank: {
                    id: "004",
                    name: "Synthetic Bank",
                    holder: "Fixture Holder",
                  },
                });
              const bank = await add("000009999980");
              const request = { userId, beneficiaryId: bank.id };
              const { recipientId } = await dmtRepository.getDmtRecipient({
                userId,
                recipientNumber,
              });
              assert.equal(
                await dmtRepository.canRequestDmtVerification(userId),
                true,
              );
              await assert.rejects(
                dmtRepository.requestDmtVerification({
                  ...request,
                  userId: "24",
                }),
                { statusCode: 404 },
              );
              const [first, simultaneous] = await Promise.all([
                dmtRepository.requestDmtVerification(request),
                dmtRepository.requestDmtVerification(request),
              ]);
              assert.equal(first.attemptId, simultaneous.attemptId);
              assert.deepEqual([first.replayed, simultaneous.replayed].sort(), [
                false,
                true,
              ]);
              assert.equal(first.status, "BLOCKED");
              assert.equal(
                (await dmtRepository.requestDmtVerification(request)).attemptId,
                first.attemptId,
              );
              const [[stored]] = await db.execute(
                `SELECT quote_id, direct_recipient_id, direct_catalogue_bank_id, direct_bank_ifsc_code,
          (SELECT COUNT(*) FROM dmt_verification_jobs WHERE attempt_id=a.id) AS jobs,
          (SELECT COUNT(*) FROM dmt_account_verification_quotes WHERE beneficiary_id=a.beneficiary_id) AS quotes
          FROM dmt_account_verification_attempts a WHERE id=?`,
                [first.attemptId],
              );
              assert.deepEqual(stored, {
                quote_id: null,
                direct_recipient_id: recipientId,
                direct_catalogue_bank_id: "004",
                direct_bank_ifsc_code: "TEST0000123",
                jobs: "0",
                quotes: "0",
              });
              await assert.rejects(
                dmtRepository.findAccountVerificationAttempt({
                  userId: "24",
                  attemptId: first.attemptId,
                }),
                { statusCode: 404 },
              );
              const edited = await add("000009999981");
              assert.notEqual(edited.id, bank.id);
              assert.equal(
                await dmtRepository.decideDmtVerification({
                  userId,
                  beneficiaryId: edited.id,
                  attemptId: first.attemptId,
                  decision: "accept",
                }),
                null,
              );
              const view = () =>
                dmtRepository.getDmtRecipient({ userId, recipientId });
              assert.deepEqual((await view()).verifiedBanks, []);
              assert.equal(
                (await view()).otherBanks.find((row) => row.id === edited.id)
                  .attempt,
                null,
              );
              let submissions = 0;
              const fake = createMysqlPaymentRepository(db, {
                accountVerificationExecution: {
                  eligible: () => true,
                  adapter: {
                    submit() {
                      submissions++;
                      throw new Error("fixture timeout");
                    },
                    status(command) {
                      return {
                        requestId: command.requestId,
                        destinationFingerprint: command.destinationFingerprint,
                        providerReference: "fixture-direct-rejection",
                        status: "FAILED",
                      };
                    },
                  },
                },
              });
              const queued = await fake.requestDmtVerification(request, {
                recordOnly: false,
              });
              assert.equal(queued.attemptId, first.attemptId);
              assert.equal(queued.status, "QUEUED");
              assert.equal(
                (await view()).otherBanks.find((row) => row.id === bank.id)
                  .attempt.status,
                "QUEUED",
              );
              const [[planned]] = await db.execute(
                `SELECT CAST(quoted_charge_paise AS CHAR) AS amount, CAST(scheme_version_id AS CHAR) AS versionId
          FROM dmt_verification_fee_events WHERE attempt_id=? AND kind='RESERVATION_PLANNED'`,
                [queued.attemptId],
              );
              assert.equal(planned.amount, "400");
              assert.ok(planned.versionId);
              await assert.rejects(
                fake.requestDmtVerification(
                  {
                    ...request,
                    expectedChargePaise: "999",
                    expectedSchemeVersionId: planned.versionId,
                  },
                  { recordOnly: false },
                ),
                { code: "ACCOUNT_VERIFICATION_QUOTE_CHANGED" },
              );
              assert.equal(await balance(userId), balanceBefore);
              assert.equal(
                await fake.processAccountVerification(queued.attemptId),
                "UNKNOWN",
              );
              assert.equal(
                await fake.processAccountVerification(queued.attemptId),
                null,
              );
              assert.equal(
                (
                  await fake.requestDmtVerification(request, {
                    recordOnly: false,
                  })
                ).status,
                "UNKNOWN",
              );
              assert.equal(
                (await view()).otherBanks.find((row) => row.id === bank.id)
                  .attempt.status,
                "UNKNOWN",
              );
              assert.equal(
                await fake.reconcileAccountVerification(queued.attemptId),
                "FAILED",
              );
              assert.equal(
                (await view()).otherBanks.find((row) => row.id === bank.id)
                  .attempt.status,
                "FAILED",
              );
              assert.equal(submissions, 1);
              await assert.rejects(
                fake.decideDmtVerification({
                  userId,
                  beneficiaryId: bank.id,
                  attemptId: first.attemptId,
                  decision: "accept",
                }),
                { code: "DMT_VERIFICATION_UNAVAILABLE" },
              );
              const retryBank = await add("000009999989");
              const retryRequest = { userId, beneficiaryId: retryBank.id };
              const uncertain = await fake.requestDmtVerification(
                retryRequest,
                { recordOnly: false },
              );
              assert.equal(
                await fake.processAccountVerification(uncertain.attemptId),
                "UNKNOWN",
              );
              await assert.rejects(
                fake.requestDmtVerification({
                  ...retryRequest,
                  retryUnknown: true,
                }),
                { code: "ACCOUNT_VERIFICATION_RETRY_UNAVAILABLE" },
              );
              const retry = await fake.requestDmtVerification(
                { ...retryRequest, retryUnknown: true },
                { recordOnly: false },
              );
              assert.notEqual(retry.attemptId, uncertain.attemptId);
              assert.equal(retry.status, "QUEUED");
              await assert.rejects(
                fake.requestDmtVerification(
                  { ...retryRequest, retryUnknown: true },
                  { recordOnly: false },
                ),
                { code: "ACCOUNT_VERIFICATION_RETRY_UNAVAILABLE" },
              );
              assert.equal(
                await fake.processAccountVerification(retry.attemptId),
                "UNKNOWN",
              );
              assert.equal(
                (await view()).otherBanks.find((row) => row.id === retryBank.id)
                  .attempt.id,
                retry.attemptId,
              );
              assert.equal(await balance(userId), balanceBefore);
              assert.equal((await ledger(userId)).length, ledgerBefore.length);
              await dmtRepository.archiveUnknownBank({
                userId,
                recipientId,
                beneficiaryId: retryBank.id,
              });
              assert.equal(
                (await view()).otherBanks.some(
                  (row) => row.id === retryBank.id,
                ),
                false,
              );
              await assert.rejects(
                dmtRepository.addBankDestination({
                  userId,
                  recipientId,
                  details: {
                    accountNumber: "000009999989",
                    ifscCode: "TEST0000123",
                  },
                  catalogueBank: {
                    id: "004",
                    name: "Synthetic Bank",
                    holder: "Fixture Holder",
                  },
                }),
                { code: "ACCOUNT_VERIFICATION_DESTINATION_UNAVAILABLE" },
              );
              const [[{ kept }]] = await db.execute(
                `SELECT COUNT(*) AS kept FROM dmt_account_verification_attempts
          WHERE beneficiary_id=?`,
                [retryBank.id],
              );
              assert.equal(kept, "2");
              const { createDmtIdtoExecution } =
                await import("../src/modules/payments/payout/dmtIdtoAdapter.js");
              const { requestIdtoBankVerification } =
                await import("../src/modules/kyc/bank-details/idtoBankClient.js");
              const submittedAccounts = new Map();
              let scenario = "valid";
              const execution = createDmtIdtoExecution(
                {
                  verifiedAccountStatus: "fixture-valid",
                  evidenceTtlSeconds: 300,
                  confirmsSubmittedDestination: (command, response) =>
                    submittedAccounts.get(response.result.tranx_id) ===
                    command.accountNumber,
                },
                (command) =>
                  requestIdtoBankVerification(command, {
                    config: {
                      IDTO_CLIENT_ID: "fixture",
                      IDTO_API_KEY: "fixture",
                      IDTO_BASE_URL: "https://fixture.invalid",
                    },
                    fetchImpl: async (_url, options) => {
                      const input = JSON.parse(options.body);
                      const key = options.headers["Idempotency-Key"];
                      assert.equal(key, input.reference_id);
                      assert.equal(input.ifsc_code, "TEST0000123");
                      assert.equal(submittedAccounts.has(key), false);
                      const [[job]] = await db.execute(
                        "SELECT state FROM dmt_verification_jobs WHERE request_id=?",
                        [key],
                      );
                      assert.equal(job.state, "SUBMITTED");
                      submittedAccounts.set(
                        key,
                        scenario === "wrong-account"
                          ? "1111" + input.account_number.slice(4)
                          : input.account_number,
                      );
                      if (scenario === "invalid")
                        return Response.json({
                          status: "success",
                          error_code: "IDTO_202",
                          tranx_id: key,
                          data: null,
                        });
                      return Response.json({
                        status: "success",
                        error_code: null,
                        tranx_id: key,
                        data: {
                          account_number: input.account_number.slice(-4),
                          account_ifsc:
                            scenario === "branch"
                              ? "TEST0000456"
                              : input.ifsc_code,
                          account_status: "fixture-valid",
                          account_holder_name: "Verified Recipient",
                        },
                      });
                    },
                  }),
              );
              const success = createMysqlPaymentRepository(db, {
                accountVerificationExecution: execution,
              });
              const expiring = await success.requestDmtVerification(
                { userId, beneficiaryId: edited.id },
                { recordOnly: false },
              );
              assert.equal(
                await success.processAccountVerification(expiring.attemptId),
                "VERIFIED",
              );
              assert.equal(
                (await view()).otherBanks.find((row) => row.id === edited.id)
                  .attempt.status,
                "AWAITING_ACCEPTANCE",
              );
              await db.execute(
                "UPDATE dmt_verification_acceptances SET valid_until=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE attempt_id=?",
                [expiring.attemptId],
              );
              assert.equal(
                (await view()).otherBanks.find((row) => row.id === edited.id)
                  .attempt.status,
                "EVIDENCE_UNAVAILABLE",
              );
              await assert.rejects(
                success.decideDmtVerification({
                  userId,
                  beneficiaryId: edited.id,
                  attemptId: expiring.attemptId,
                  decision: "accept",
                }),
                { code: "DMT_VERIFICATION_UNAVAILABLE" },
              );
              const [[fees]] = await db.execute(
                "SELECT COUNT(*) AS count FROM dmt_verification_fee_events WHERE attempt_id=? AND kind='CHARGED'",
                [first.attemptId],
              );
              assert.equal(fees.count, "0");
              assert.deepEqual((await view()).verifiedBanks, []);
              const acceptedBank = await add("000009999982");
              const acceptedRequest = await success.requestDmtVerification(
                { userId, beneficiaryId: acceptedBank.id },
                { recordOnly: false },
              );
              const processing = await Promise.all(
                [1, 2].map(() =>
                  success.processAccountVerification(acceptedRequest.attemptId),
                ),
              );
              assert.ok(
                processing.includes(null) && processing.includes("VERIFIED"),
              );
              const decision = {
                userId,
                beneficiaryId: acceptedBank.id,
                attemptId: acceptedRequest.attemptId,
                decision: "accept",
              };
              assert.equal(
                await success.decideDmtVerification({
                  ...decision,
                  userId: "24",
                }),
                null,
              );
              assert.equal(
                (await view()).otherBanks.find(
                  (row) => row.id === acceptedBank.id,
                ).attempt.verificationChargePaise,
                "400",
              );
              await assert.rejects(
                dmtRepository.decideDmtVerification(decision),
                { code: "NOT_CONFIGURED" },
              );
              assert.equal(await balance(userId), "100.00");
              const [beforeAcceptance] = await db.execute(
                "SELECT 1 FROM wallet_ledger_entries WHERE verification_attempt_id=?",
                [decision.attemptId],
              );
              assert.equal(beforeAcceptance.length, 0);
              assert.deepEqual(
                await Promise.all([
                  success.decideDmtVerification(decision),
                  success.decideDmtVerification(decision),
                ]),
                [{ status: "VERIFIED" }, { status: "VERIFIED" }],
              );
              assert.deepEqual(
                await dmtRepository.decideDmtVerification(decision),
                { status: "VERIFIED" },
              );
              assert.equal(await balance(userId), "96.00");
              const [[captured]] = await db.execute(
                "SELECT COUNT(*) AS count FROM dmt_verification_fee_events WHERE attempt_id=? AND kind='CHARGED'",
                [acceptedRequest.attemptId],
              );
              assert.equal(captured.count, "1");
              const [[chargedLedger]] = await db.execute(
                `SELECT CAST(amount AS CHAR) AS amount FROM wallet_ledger_entries
          WHERE verification_attempt_id=?`,
                [acceptedRequest.attemptId],
              );
              assert.equal(chargedLedger.amount, "4.00");
              await db.execute(
                "UPDATE dmt_verification_acceptances SET valid_until=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE attempt_id=?",
                [acceptedRequest.attemptId],
              );
              assert.deepEqual(await success.decideDmtVerification(decision), {
                status: "VERIFIED",
              });
              assert.deepEqual(
                (await view()).verifiedBanks.find(
                  (row) => row.id === acceptedBank.id,
                ).accountHolderName,
                "Verified Recipient",
              );
              const destination = await success.getVerifiedBankDestination({
                userId,
                recipientId,
                beneficiaryId: acceptedBank.id,
              });
              assert.deepEqual(
                [
                  destination.accountNumber,
                  destination.accountHolderName,
                  destination.ifsc,
                ],
                ["000009999982", "Verified Recipient", "TEST0000123"],
              );
              const [[afterAcceptedReplay]] = await db.execute(
                `SELECT COUNT(*) AS count FROM dmt_verification_fee_events
          WHERE attempt_id=? AND kind='CHARGED'`,
                [acceptedRequest.attemptId],
              );
              assert.equal(afterAcceptedReplay.count, "1");
              await assert.rejects(
                success.getVerifiedBankDestination({
                  userId: "24",
                  recipientId,
                  beneficiaryId: acceptedBank.id,
                }),
                { statusCode: 404 },
              );
              const accepted = (await view()).verifiedBanks.find(
                (row) => row.id === acceptedBank.id,
              );
              assert.deepEqual(
                [accepted.accountHolderName, accepted.ifsc],
                ["Verified Recipient", "TEST0000123"],
              );
              const previewAfterOfferExpiry =
                await dmtRepository.previewDmtPayout({
                  userId,
                  recipientId,
                  beneficiaryId: acceptedBank.id,
                  amount: "100.00",
                  mode: "IMPS",
                });
              assert.match(
                previewAfterOfferExpiry.verificationEvidenceId,
                /^[1-9]\d*$/,
              );
              assert.equal(previewAfterOfferExpiry.previewTotalPaise, "10000");
              assert.equal(submittedAccounts.size, 2);
              for (const [outcome, number, expected] of [
                ["invalid", "000009999983", "FAILED"],
                ["branch", "000009999984", "UNKNOWN"],
                ["wrong-account", "000009999985", "UNKNOWN"],
              ]) {
                scenario = outcome;
                const destination = await add(number);
                const input = { userId, beneficiaryId: destination.id };
                const attempt = await success.requestDmtVerification(input, {
                  recordOnly: false,
                });
                assert.equal(
                  await success.processAccountVerification(attempt.attemptId),
                  expected,
                );
                const row = (await view()).otherBanks.find(
                  (item) => item.id === destination.id,
                );
                assert.deepEqual(
                  [
                    row.ifsc,
                    row.attempt.status,
                    row.attempt.verifiedAccountHolderName,
                  ],
                  ["TEST0000123", expected, undefined],
                );
                await assert.rejects(
                  success.decideDmtVerification({
                    ...input,
                    attemptId: attempt.attemptId,
                    decision: "accept",
                  }),
                  { code: "DMT_VERIFICATION_UNAVAILABLE" },
                );
                assert.equal(
                  await success.processAccountVerification(attempt.attemptId),
                  null,
                );
              }
              assert.equal(submittedAccounts.size, 5);
              assert.equal(await balance(userId), "96.00");
              assert.equal(
                (await ledger(userId)).length,
                ledgerBefore.length + 1,
              );
              const waiverBefore = await balance("24");
              const waiverLedgerBefore = await ledger("24");
              const priorFlag = process.env.DMT_DEV_VERIFICATION_FEE_WAIVER;
              process.env.DMT_DEV_VERIFICATION_FEE_WAIVER = "true";
              try {
                assert.throws(
                  () =>
                    createMysqlPaymentRepository(db, {
                      accountVerificationExecution: execution,
                    }),
                  /prohibited/,
                );
                assert.equal(await balance("24"), waiverBefore);
                assert.deepEqual(await ledger("24"), waiverLedgerBefore);
              } finally {
                if (priorFlag === undefined)
                  delete process.env.DMT_DEV_VERIFICATION_FEE_WAIVER;
                else process.env.DMT_DEV_VERIFICATION_FEE_WAIVER = priorFlag;
              }
            },
          );
          await dmt.test(
            "verification execution is durable, isolated and never resubmits uncertain work",
            async (context) => {
              let submits = 0;
              let statusResult = "SUBMITTED";
              let submitResult = "UNKNOWN";
              let eligible = true;
              const successful = (command) => ({
                ...command,
                status: "VERIFIED",
                providerReference: command.requestId,
                evidenceReference: `fixture-${command.requestId}`,
                validUntil: "2090-01-01T00:00:00.000Z",
                accountHolderName: "Verified Recipient",
              });
              const result = (command, state) => {
                const identity = {
                  requestId: command.requestId,
                  destinationFingerprint: command.destinationFingerprint,
                };
                return state === "VERIFIED"
                  ? successful(identity)
                  : {
                      ...identity,
                      status: state,
                      providerReference: command.requestId,
                    };
              };
              const execute = createMysqlPaymentRepository(db, {
                payoutPolicy: dmtPolicy,
                accountVerificationQuoteTtlSeconds: 120,
                accountVerificationExecution: {
                  eligible: (terms) => eligible && terms.payerId === "23",
                  timeoutMs: 25,
                  adapter: {
                    submit(command) {
                      submits++;
                      assert.match(command.accountNumber, /^000009/);
                      if (submitResult === "TIMEOUT")
                        return new Promise(() => {});
                      return result(command, submitResult);
                    },
                    status(command) {
                      return result(command, statusResult);
                    },
                  },
                },
              });
              const service = verificationService(execute);
              const create = async (number) => {
                const bank = await execute.addBankDestination({
                  userId: "23",
                  recipientNumber: ownNumber("24"),
                  details: {
                    accountNumber: `0000099999${number}`,
                    ifscCode: "TEST0000123",
                  },
                  catalogueBank: {
                    id: "004",
                    name: "Synthetic Bank",
                    holder: "Fixture Holder",
                  },
                });
                const quote = await service.quoteAccountVerification({
                  userId: "23",
                  beneficiaryId: bank.id,
                });
                return {
                  bank,
                  quote,
                  input: confirmVerification(
                    quote,
                    `verify-workflow-${number}`,
                    "23",
                  ),
                };
              };
              const first = await create("01");
              const blocked = await verification.confirmAccountVerification(
                first.input,
              );
              const legacy = await execute.requestDmtVerification({
                userId: "23",
                beneficiaryId: first.bank.id,
              });
              assert.deepEqual(
                [legacy.attemptId, legacy.quoteId, legacy.status],
                [blocked.attemptId, first.quote.id, "BLOCKED"],
              );
              assert.equal(
                (
                  await execute.confirmAccountVerificationQuote(first.input, {
                    recordOnly: true,
                  })
                ).status,
                "BLOCKED",
              );
              await assert.rejects(
                repo.processAccountVerification(blocked.attemptId),
                { code: "NOT_CONFIGURED" },
              );
              await assert.rejects(
                service.confirmAccountVerification({
                  ...first.input,
                  userId: "24",
                }),
                { statusCode: 404 },
              );
              const promotions = await Promise.all([
                service.confirmAccountVerification(first.input),
                service.confirmAccountVerification(first.input),
              ]);
              assert.deepEqual(
                promotions.map((row) => [row.attemptId, row.status]),
                [
                  [blocked.attemptId, "QUEUED"],
                  [blocked.attemptId, "QUEUED"],
                ],
              );
              eligible = false;
              await assert.rejects(
                execute.processAccountVerification(blocked.attemptId),
                { code: "ACCOUNT_VERIFICATION_INELIGIBLE" },
              );
              assert.equal(submits, 0);
              eligible = true;
              submitResult = "TIMEOUT";
              const outcomes = await Promise.all([
                execute.processAccountVerification(blocked.attemptId),
                execute.processAccountVerification(blocked.attemptId),
              ]);
              assert.ok(
                outcomes.includes("UNKNOWN") && outcomes.includes(null),
              );
              const unknown = await execute.getDmtRecipient({
                userId: "23",
                recipientId: first.quote.recipientId,
              });
              assert.deepEqual(
                unknown.otherBanks.find((bank) => bank.id === first.bank.id)
                  .attempt,
                { id: blocked.attemptId, status: "UNKNOWN" },
              );
              assert.equal(submits, 1);
              assert.equal(
                await execute.processAccountVerification(blocked.attemptId),
                null,
              );
              assert.equal(
                await execute.voidUnsubmittedVerificationFeePlan(
                  blocked.attemptId,
                ),
                false,
              );
              await assert.rejects(
                service.quotePayout({
                  userId: "23",
                  beneficiaryId: first.bank.id,
                  amount: "100.00",
                }),
                { code: "PAYOUT_INELIGIBLE" },
              );
              assert.equal(
                await execute.reconcileAccountVerification(blocked.attemptId),
                "UNKNOWN",
              );
              statusResult = "VERIFIED";
              assert.deepEqual(
                await Promise.all([
                  execute.reconcileAccountVerification(blocked.attemptId),
                  execute.reconcileAccountVerification(blocked.attemptId),
                ]),
                ["VERIFIED", "VERIFIED"],
              );
              assert.equal(
                (await service.confirmAccountVerification(first.input)).status,
                "VERIFIED",
              );
              const decision = {
                userId: "23",
                beneficiaryId: first.bank.id,
                attemptId: blocked.attemptId,
                decision: "accept",
              };
              const reload = () =>
                execute.getDmtRecipient({
                  userId: "23",
                  recipientId: first.quote.recipientId,
                });
              const pending = (await reload()).otherBanks.find(
                (bank) => bank.id === first.bank.id,
              );
              assert.equal(pending.ifsc, "TEST0000123");
              assert.equal(pending.accountHolderName, "Fixture Holder");
              assert.deepEqual(pending.attempt, {
                id: blocked.attemptId,
                status: "AWAITING_ACCEPTANCE",
                verifiedAccountHolderName: "Verified Recipient",
                verificationChargePaise: "400",
                feeWaived: false,
              });
              assert.equal(
                (await reload()).verifiedBanks.some(
                  (bank) => bank.id === first.bank.id,
                ),
                false,
              );
              await assert.rejects(
                service.quotePayout({
                  userId: "23",
                  beneficiaryId: first.bank.id,
                  amount: "100.00",
                }),
                { code: "PAYOUT_INELIGIBLE" },
              );
              assert.equal(
                await execute.decideDmtVerification({
                  ...decision,
                  userId: "24",
                }),
                null,
              );
              assert.equal(
                await execute.decideDmtVerification({
                  ...decision,
                  beneficiaryId: "1",
                }),
                null,
              );
              const balanceBeforeAcceptance = await balance("23");
              await db.query(`CREATE TRIGGER fixture_acceptance_failure BEFORE INSERT ON dmt_verification_events FOR EACH ROW
          BEGIN IF NEW.reason='PAYER_ACCEPTED' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture rollback'; END IF; END`);
              try {
                await assert.rejects(execute.decideDmtVerification(decision), {
                  code: "PAYMENT_CAPABILITY_UNAVAILABLE",
                });
                assert.equal(
                  (await reload()).otherBanks.find(
                    (bank) => bank.id === first.bank.id,
                  ).attempt.status,
                  "AWAITING_ACCEPTANCE",
                );
                const [[count]] = await db.execute(
                  "SELECT COUNT(*) AS total FROM dmt_destination_verification_evidence WHERE beneficiary_id=?",
                  [first.bank.id],
                );
                assert.equal(count.total, "0");
                assert.equal(await balance("23"), balanceBeforeAcceptance);
                const [[charged]] = await db.execute(
                  "SELECT COUNT(*) AS total FROM wallet_ledger_entries WHERE verification_attempt_id=?",
                  [blocked.attemptId],
                );
                assert.equal(charged.total, "0");
              } finally {
                await db.query("DROP TRIGGER fixture_acceptance_failure");
              }
              assert.deepEqual(
                await Promise.all([
                  execute.decideDmtVerification(decision),
                  execute.decideDmtVerification(decision),
                ]),
                [{ status: "VERIFIED" }, { status: "VERIFIED" }],
              );
              const accepted = (await reload()).verifiedBanks.find(
                (bank) => bank.id === first.bank.id,
              );
              assert.equal(accepted.ifsc, pending.ifsc);
              assert.equal(accepted.accountHolderName, "Verified Recipient");
              const [[saved]] = await db.execute(
                "SELECT display_name FROM payout_beneficiaries WHERE id=?",
                [first.bank.id],
              );
              assert.equal(saved.display_name, "Fixture Holder");
              assert.equal(
                (
                  await service.quotePayout({
                    userId: "23",
                    beneficiaryId: first.bank.id,
                    amount: "100.00",
                  })
                ).feePaise,
                "1500",
              );

              const beforeSubmit = await create("02");
              const before = await service.confirmAccountVerification(
                beforeSubmit.input,
              );
              await db.query(`CREATE TRIGGER fixture_verification_void_failure BEFORE INSERT ON dmt_verification_events FOR EACH ROW
          BEGIN IF NEW.state='FAILED' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture rollback'; END IF; END`);
              try {
                await assert.rejects(
                  execute.voidUnsubmittedVerificationFeePlan(before.attemptId),
                  { code: "PAYMENT_CAPABILITY_UNAVAILABLE" },
                );
                assert.equal(
                  (
                    await service.getAccountVerificationAttempt({
                      userId: "23",
                      attemptId: before.attemptId,
                    })
                  ).status,
                  "QUEUED",
                );
                const [[voided]] = await db.execute(
                  "SELECT COUNT(*) AS count FROM dmt_verification_fee_events WHERE attempt_id=? AND kind='RESERVATION_VOIDED'",
                  [before.attemptId],
                );
                assert.equal(voided.count, "0");
              } finally {
                await db.query(
                  "DROP TRIGGER fixture_verification_void_failure",
                );
              }
              assert.equal(
                await execute.voidUnsubmittedVerificationFeePlan(
                  before.attemptId,
                ),
                true,
              );
              assert.equal(
                await execute.voidUnsubmittedVerificationFeePlan(
                  before.attemptId,
                ),
                false,
              );
              assert.equal(
                await execute.processAccountVerification(before.attemptId),
                null,
              );
              const [plans] = await db.execute(
                "SELECT kind, quoted_charge_paise FROM dmt_verification_fee_events WHERE attempt_id=? ORDER BY kind",
                [before.attemptId],
              );
              assert.deepEqual(plans, [
                { kind: "RESERVATION_PLANNED", quoted_charge_paise: "400" },
                { kind: "RESERVATION_VOIDED", quoted_charge_paise: "400" },
              ]);

              const crash = await create("03");
              const queued = await service.confirmAccountVerification(
                crash.input,
              );
              submitResult = "VERIFIED";
              await db.query(`CREATE TRIGGER fixture_verification_event_failure BEFORE INSERT ON dmt_verification_events FOR EACH ROW
          BEGIN IF NEW.state='VERIFIED' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture rollback'; END IF; END`);
              try {
                await assert.rejects(
                  execute.processAccountVerification(queued.attemptId),
                  { code: "PAYMENT_CAPABILITY_UNAVAILABLE" },
                );
                const [[row]] = await db.execute(
                  "SELECT verification_status FROM payout_beneficiaries WHERE id=?",
                  [crash.bank.id],
                );
                assert.equal(row.verification_status, "NOT_VERIFIED");
                const [[proof]] = await db.execute(
                  "SELECT COUNT(*) AS count FROM dmt_destination_verification_evidence WHERE beneficiary_id=?",
                  [crash.bank.id],
                );
                assert.equal(proof.count, "0");
              } finally {
                await db.query(
                  "DROP TRIGGER fixture_verification_event_failure",
                );
              }
              await db.execute(
                "UPDATE dmt_verification_jobs SET submission_deadline=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE attempt_id=?",
                [queued.attemptId],
              );
              const afterCrash = await execute.getDmtRecipient({
                userId: "23",
                recipientId: crash.quote.recipientId,
              });
              assert.equal(
                afterCrash.otherBanks.find((bank) => bank.id === crash.bank.id)
                  .attempt.status,
                "UNKNOWN",
              );
              assert.equal(
                await execute.recoverAccountVerification(queued.attemptId),
                "UNKNOWN",
              );
              assert.equal(
                await execute.processAccountVerification(queued.attemptId),
                null,
              );
              statusResult = "FAILED";
              assert.equal(
                await execute.reconcileAccountVerification(queued.attemptId),
                "FAILED",
              );
              assert.equal(submits, 2);
              assert.equal(
                await execute.voidUnsubmittedVerificationFeePlan(
                  queued.attemptId,
                ),
                false,
              );
              const [feeEvents] = await db.execute(
                "SELECT kind FROM dmt_verification_fee_events WHERE attempt_id=?",
                [queued.attemptId],
              );
              assert.deepEqual(feeEvents, [{ kind: "RESERVATION_PLANNED" }]);
              const declined = await create("04");
              const next = await service.confirmAccountVerification(
                declined.input,
              );
              assert.equal(
                await execute.processAccountVerification(next.attemptId),
                "VERIFIED",
              );
              const decline = {
                ...decision,
                beneficiaryId: declined.bank.id,
                attemptId: next.attemptId,
                decision: "decline",
              };
              assert.deepEqual(await execute.decideDmtVerification(decline), {
                status: "DECLINED",
              });
              assert.deepEqual(await execute.decideDmtVerification(decline), {
                status: "DECLINED",
              });
              await assert.rejects(
                execute.decideDmtVerification({
                  ...decline,
                  decision: "accept",
                }),
                { code: "DMT_VERIFICATION_UNAVAILABLE" },
              );
              assert.equal(
                (await reload()).otherBanks.find(
                  (bank) => bank.id === declined.bank.id,
                ).attempt.status,
                "DECLINED",
              );
              const expiring = await create("05");
              const expiringAttempt = await service.confirmAccountVerification(
                expiring.input,
              );
              await execute.processAccountVerification(
                expiringAttempt.attemptId,
              );
              await db.execute(
                "UPDATE dmt_verification_acceptances SET valid_until=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE attempt_id=?",
                [expiringAttempt.attemptId],
              );
              await assert.rejects(
                execute.decideDmtVerification({
                  ...decision,
                  beneficiaryId: expiring.bank.id,
                  attemptId: expiringAttempt.attemptId,
                }),
                { code: "DMT_VERIFICATION_UNAVAILABLE" },
              );
              assert.equal(
                (await reload()).otherBanks.find(
                  (bank) => bank.id === expiring.bank.id,
                ).attempt.status,
                "EVIDENCE_UNAVAILABLE",
              );
              assert.equal(await balance("23"), "92.00");
              const payoutCredit = await postLegacyCredit(
                "23",
                "fixture-dmt-execution-credit",
                "40000",
              );
              await repo.grantPayoutEligibility(
                proof("23", payoutCredit, "40000"),
              );
              const { configuredDmtPayoutPolicy } =
                await import("../src/modules/payments/payout/dmtPayoutPolicy.js");
              const executionPolicy = configuredDmtPayoutPolicy(
                {
                  NIXASOFT_DMT_PAYOUT_ENABLED: "true",
                  DMT_PAYOUT_ALLOWED_MODES: "IMPS,NEFT,RTGS",
                  DMT_PAYOUT_POLICY_REVISION: "fixture-v1",
                  DMT_PAYOUT_MIN_PAISE: "10000",
                  DMT_PAYOUT_MAX_PAISE: "10000000",
                  DMT_PAYOUT_DAILY_MAX_PAISE: "20000000",
                  DMT_PAYOUT_DAILY_MAX_COUNT: "10",
                },
                "IMPS",
              );
              const previous = process.env;
              process.env = {
                ...previous,
                APP_ENV: "production",
                NODE_ENV: "production",
                PAYTEAM_LIVE_KYC_ENABLED: "false",
                PAYTEAM_KYC_DISCLOSURES_PATH: "",
              };
              context.after(() => {
                process.env = previous;
              });
              const payoutRepo = createMysqlPaymentRepository(db, {
                payoutPolicy: executionPolicy,
              });
              await db.execute(
                "UPDATE kyc_digilocker_sessions SET code_verifier_hash=NULL WHERE user_id=23",
              );
              try {
                await assert.rejects(
                  payoutRepo.issuePayoutQuote({
                    userId: "23",
                    beneficiaryId: first.bank.id,
                    principalPaise: "10000",
                  }),
                  { code: "FINANCIAL_KYC_REQUIRED" },
                );
              } finally {
                await db.execute(
                  "UPDATE kyc_digilocker_sessions SET code_verifier_hash=SHA2(UUID(),256) WHERE user_id=23",
                );
              }
              const { configuredDmtPayoutProvider } =
                await import("../src/modules/payments/payout/dmtPayoutExecution.js");
              const sent = [];
              const provider = configuredDmtPayoutProvider(
                {
                  NIXASOFT_DMT_PAYOUT_ENABLED: "true",
                  NIXASOFT_DMT_PAYOUT_API_TOKEN: "synthetic-payout-token",
                },
                async (url, options) => {
                  const body = JSON.parse(options.body);
                  const [[payout]] = await db.execute(
                    "SELECT id FROM payouts WHERE request_id=?",
                    [body.requestId],
                  );
                  sent.push({
                    url,
                    options,
                    body,
                    state: await funding(payout.id),
                  });
                  return Response.json({
                    statuscode: "TXP",
                    data: {
                      requestId: body.requestId,
                      amount: body.amount,
                      accountNumber: body.accountNumber,
                      ifscCode: body.ifscCode,
                      apiTxnId: "NEXAFIXTURE1",
                    },
                  });
                },
              );
              const { createDmtCustomerController } =
                await import("../src/modules/payments/payout/dmtCustomer.controller.js");
              const controller = createDmtCustomerController({
                repository: payoutRepo,
                catalogue: () => [],
                payoutProvider: provider,
                payoutRepositoryForMode: () => payoutRepo,
                policyForMode: () => executionPolicy,
              });
              const transfer = {
                recipientId: first.quote.recipientId,
                beneficiaryId: first.bank.id,
                amount: "100.00",
                mode: "IMPS",
              };
              const preview = await controller.previewPayout(
                { body: transfer },
                "23",
              );
              const finalQuote = await controller.issuePayoutQuote(
                {
                  body: {
                    ...transfer,
                    id: preview.id,
                    fingerprint: preview.fingerprint,
                  },
                },
                "23",
              );
              assert.equal(finalQuote.feePaise, "1600");
              assert.equal(finalQuote.totalDebitPaise, "10000");
              assert.equal(finalQuote.principalPaise, "8400");
              const contact = {
                mobileNumber: ownNumber("24").slice(3),
                emailId: "recipient@example.test",
                latitude: "22.30715900",
                longitude: "73.18122100",
              };
              const pay = () =>
                controller.payPayout(
                  {
                    get: () => "fixture-dmt-execute",
                    body: {
                      quoteId: finalQuote.id,
                      fingerprint: finalQuote.fingerprint,
                      mode: transfer.mode,
                      recipientNumber: contact.mobileNumber,
                      emailId: contact.emailId,
                      latitude: contact.latitude,
                      longitude: contact.longitude,
                    },
                  },
                  "23",
                );
              const receipt = await pay();
              assert.equal(receipt.status, "PENDING");
              assert.equal(receipt.providerReference, "NEXAFIXTURE1");
              assert.equal(receipt.amount, "84.00");
              assert.equal(receipt.totalDebit, "100.00");
              assert.deepEqual(await pay(), receipt);
              const [[requestClaim]] =
                await db.execute(`SELECT funding_mode AS fundingMode, quote_id AS quoteId FROM dmt_payout_request_claims
          WHERE user_id=23 AND idempotency_key='fixture-dmt-execute'`);
              assert.deepEqual(requestClaim, {
                fundingMode: "WALLET",
                quoteId: finalQuote.id,
              });
              await assert.rejects(
                db.execute(
                  `INSERT INTO dmt_payout_request_claims
          (user_id,idempotency_key,quote_id,funding_mode) VALUES (23,'fixture-dmt-execute',?,'DEVELOPMENT_TEST')`,
                  [finalQuote.id],
                ),
                { code: "ER_DUP_ENTRY" },
              );
              assert.equal(sent.length, 1);
              const [{ url, options, body, state }] = sent;
              assert.equal(
                url,
                "https://api.nixasoft.in/api/v2/service/payout",
              );
              assert.equal(options.method, "POST");
              assert.equal(options.headers.apiToken, "synthetic-payout-token");
              assert.equal(state.dispatch, "SUBMITTING");
              assert.ok(state.debit_entry_id);
              assert.equal(state.submission_key.length, 64);
              assert.deepEqual(body, {
                ...contact,
                amount: "84.00",
                transferMode: "IMPS",
                requestId: receipt.request_id,
                accountNumber: "000009999901",
                beneficiaryName: "Verified Recipient",
                bankName: "Synthetic Bank",
                ifscCode: "TEST0000123",
              });
              await assert.rejects(
                payoutRepo.applyVerifiedPayoutOutcome(receipt.request_id, {
                  status: "FAILED",
                  evidenceReference: "fixture-other",
                  providerReference: "OTHER",
                }),
                { code: "PAYOUT_OUTCOME_CONFLICT" },
              );
              assert.equal(
                (
                  await payoutRepo.findPayoutForUser({
                    userId: "23",
                    payoutId: receipt.payoutId,
                  })
                ).status,
                "PENDING",
              );
              await assert.rejects(
                payoutRepo.reconcileDmtPayout({
                  adminId: "2",
                  requestId: receipt.request_id,
                  amount: "85.00",
                  status: "FAILED",
                  evidenceReference: "dashboard-wrong-amount",
                }),
                { code: "PAYOUT_OUTCOME_CONFLICT" },
              );
              assert.equal(
                (
                  await payoutRepo.findPayoutForUser({
                    userId: "23",
                    payoutId: receipt.payoutId,
                  })
                ).status,
                "PENDING",
              );
              const failedResult = {
                adminId: "2",
                requestId: receipt.request_id,
                amount: "84.00",
                status: "FAILED",
                evidenceReference: "dashboard-failure-23",
              };
              const adminRepo = createMysqlPaymentRepository(db);
              const [failed, replayed] = await Promise.all([
                adminRepo.reconcileDmtPayout(failedResult),
                adminRepo.reconcileDmtPayout(failedResult),
              ]);
              assert.equal(failed.status, "FAILED");
              assert.equal(replayed.status, "FAILED");
              await assert.rejects(
                payoutRepo.reconcileDmtPayout({
                  ...failedResult,
                  status: "SUCCESS",
                  utr: "UTR123456",
                }),
                { code: "PAYOUT_OUTCOME_CONFLICT" },
              );
              const failedReceipt = await payoutRepo.findPayoutForUser({
                userId: "23",
                payoutId: receipt.payoutId,
              });
              assert.equal(failedReceipt.status, "FAILED");
              assert.equal(failedReceipt.provider_reference, "NEXAFIXTURE1");
              const [[audit]] = await db.execute(
                `SELECT CAST(admin_user_id AS CHAR) AS actor,status,evidence_reference AS reference
          FROM dmt_payout_admin_reconciliations WHERE payout_id=?`,
                [receipt.payoutId],
              );
              assert.deepEqual(audit, {
                actor: "2",
                status: "FAILED",
                reference: "dashboard-failure-23",
              });
              assert.equal(await balance("23"), "492.00");
              assert.equal(
                (await ledger("23")).filter(
                  (row) =>
                    row.payout_id === receipt.payoutId &&
                    row.entry_type === "CREDIT",
                ).length,
                1,
              );
              const nextQuote = await payoutRepo.issuePayoutQuote({
                userId: "23",
                beneficiaryId: first.bank.id,
                principalPaise: "10000",
              });
              const successPayout = await payoutRepo.confirmPayoutQuote({
                ...confirmation(nextQuote, "23", "fixture-dmt-success"),
                dispatchDetails: contact,
              });
              const nextLease = await payoutRepo.claimPayoutDispatch(
                successPayout.transaction.request_id,
              );
              await payoutRepo.getDmtPayoutCommand(
                successPayout.transaction.request_id,
              );
              await payoutRepo.beginPayoutSubmission(
                successPayout.transaction.request_id,
                nextLease.leaseToken,
              );
              await payoutRepo.markDmtPayoutPending(
                successPayout.transaction.request_id,
                nextLease.leaseToken,
                "NEXAFIXTURE2",
              );
              const confirmed = {
                adminId: "2",
                requestId: successPayout.transaction.request_id,
                amount: "84.00",
                status: "SUCCESS",
                evidenceReference: "dashboard-success-23",
                utr: "UTR123456",
              };
              await payoutRepo.reconcileDmtPayout(confirmed);
              await payoutRepo.reconcileDmtPayout(confirmed);
              const successReceipt = await payoutRepo.findPayoutForUser({
                userId: "23",
                payoutId: successPayout.transaction.id,
              });
              assert.equal(successReceipt.status, "SUCCESS");
              assert.equal(successReceipt.provider_utr, "UTR123456");
              assert.equal(await balance("23"), "392.00");
              assert.equal(
                (await ledger("23")).filter(
                  (row) => row.payout_id === successPayout.transaction.id,
                ).length,
                1,
              );

              await context.test(
                "production restart isolates unsigned holds, leases once and never resends submitted funds",
                async (t) => {
                  const { createDmtPayoutWorker } =
                    await import("../src/modules/payments/payout/dmtPayoutWorker.js");
                  const reserve = async (repo, key) => {
                    const quote = await repo.issuePayoutQuote({
                      userId: "23",
                      beneficiaryId: first.bank.id,
                      principalPaise: "10000",
                    });
                    return (
                      await repo.confirmPayoutQuote({
                        ...confirmation(quote, "23", key),
                        dispatchDetails: contact,
                      })
                    ).transaction;
                  };
                  const legacy = await reserve(
                    payoutRepo,
                    "fixture-legacy-hold",
                  );
                  await db.execute(
                    "UPDATE payout_dispatch_outbox SET submission_key=SHA2(?,256) WHERE payout_id=?",
                    ["legacy", legacy.id],
                  );
                  const repo = createMysqlPaymentRepository(db, {
                    payoutPolicy: executionPolicy,
                  });
                  const ready = await reserve(repo, "fixture-ready-hold");
                  const changedPolicy = createMysqlPaymentRepository(db, {
                    payoutPolicy: {
                      ...executionPolicy,
                      revision: "different-policy",
                    },
                  });
                  await assert.rejects(
                    changedPolicy.claimPayoutDispatch(ready.request_id),
                    { code: "PAYOUT_RECOVERY_REVIEW" },
                  );
                  assert.equal((await funding(ready.id)).dispatch, "READY");
                  const interrupted = await reserve(
                    repo,
                    "fixture-started-hold",
                  );
                  const lease = await repo.claimPayoutDispatch(
                    interrupted.request_id,
                  );
                  await repo.beginPayoutSubmission(
                    interrupted.request_id,
                    lease.leaseToken,
                  );
                  const failure = {
                    adminId: "2",
                    requestId: interrupted.request_id,
                    amount: "84.00",
                    status: "FAILED",
                    evidenceReference: "dashboard-failure-interrupted",
                  };
                  await assert.rejects(repo.reconcileDmtPayout(failure), {
                    code: "PAYOUT_OUTCOME_CONFLICT",
                  });
                  await db.execute(
                    "UPDATE payout_dispatch_outbox SET lease_until=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE payout_id=?",
                    [interrupted.id],
                  );
                  const calls = [],
                    errors = [];
                  const worker = () =>
                    createDmtPayoutWorker({
                      db,
                      env: {
                        NIXASOFT_DMT_PAYOUT_ENABLED: "true",
                        NIXASOFT_DMT_PAYOUT_API_TOKEN: "synthetic",
                        DMT_PAYOUT_ALLOWED_MODES: "IMPS",
                        DMT_PAYOUT_POLICY_REVISION: executionPolicy.revision,
                      },
                      onError: (_, error) => errors.push(error),
                      fetchImpl: async (_, options) => {
                        const sent = JSON.parse(options.body);
                        calls.push(sent.requestId);
                        return Response.json({
                          statuscode: "TXP",
                          data: { ...sent, apiTxnId: "fixture-pending" },
                        });
                      },
                    });
                  await Promise.all([worker().sweep(), worker().sweep()]);
                  await worker().sweep();
                  assert.deepEqual(calls, [ready.request_id]);
                  assert.ok(
                    errors.some(
                      (e) =>
                        e.payoutId === legacy.id &&
                        e.code === "PAYOUT_RECOVERY_REVIEW",
                    ),
                    JSON.stringify(errors),
                  );
                  assert.equal((await funding(legacy.id)).dispatch, "READY");
                  for (const payout of [legacy, ready, interrupted])
                    assert.equal(
                      (await funding(payout.id)).reservation,
                      "HELD",
                    );
                  assert.equal((await funding(ready.id)).dispatch, "UNCERTAIN");
                  assert.equal(
                    (await funding(interrupted.id)).dispatch,
                    "UNCERTAIN",
                  );
                  // A corrupted outbox reset must not override the append-only submission marker.
                  await db.execute(
                    "UPDATE payout_dispatch_outbox SET state='READY', submission_started_at=NULL WHERE payout_id=?",
                    [ready.id],
                  );
                  await db.execute(
                    "UPDATE payouts SET provider_reference=NULL WHERE id=?",
                    [ready.id],
                  );
                  await assert.rejects(
                    repo.claimPayoutDispatch(ready.request_id),
                    { code: "PAYOUT_RECOVERY_REVIEW" },
                  );
                  await worker().sweep();
                  assert.deepEqual(calls, [ready.request_id]);
                  assert.equal(
                    (
                      await repo.findPayoutForUser({
                        userId: "23",
                        payoutId: interrupted.id,
                      })
                    ).status,
                    "UNKNOWN",
                  );
                  assert.equal(await balance("23"), "92.00");
                  await Promise.all([
                    repo.reconcileDmtPayout(failure),
                    repo.reconcileDmtPayout(failure),
                  ]);
                  assert.equal(await balance("23"), "192.00");
                  assert.equal(
                    (await funding(interrupted.id)).reservation,
                    "RELEASED",
                  );
                  assert.equal(
                    (await ledger("23")).filter(
                      (e) =>
                        e.payout_id === interrupted.id &&
                        e.entry_type === "CREDIT",
                    ).length,
                    1,
                  );

                  const delayed = await reserve(repo, "fixture-delayed-final");
                  const delayedLease = await repo.claimPayoutDispatch(
                    delayed.request_id,
                  );
                  await repo.beginPayoutSubmission(
                    delayed.request_id,
                    delayedLease.leaseToken,
                  );
                  await repo.markDmtPayoutPending(
                    delayed.request_id,
                    delayedLease.leaseToken,
                    "fixture-delayed",
                  );
                  const outcome = {
                    status: "SUCCESS",
                    providerReference: "fixture-delayed",
                    evidenceReference: "fixture-delayed-success",
                    utr: "UTR-DELAYED",
                  };
                  for (let i = 0; i < 2; i++)
                    assert.equal(
                      (
                        await repo.applyVerifiedPayoutOutcome(
                          delayed.request_id,
                          outcome,
                        )
                      ).status,
                      "SUCCESS",
                    );
                  await assert.rejects(
                    repo.reconcileDmtPayout({
                      ...failure,
                      requestId: delayed.request_id,
                    }),
                    { code: "PAYOUT_OUTCOME_CONFLICT" },
                  );
                  assert.equal(await balance("23"), "92.00");
                },
              );
            },
          );
          const quoteInput = {
            userId: "18",
            beneficiaryId: owner.id,
            principalPaise: "10000",
          };
          const published = await manager.getSchemeService("1", identity.uuid);
          const quotes = [];
          for (const [principalPaise, slab, feePaise] of [
            ["10000", 1, "1500"],
            ["1000000", 1, "1500"],
            ["1000001", 2, "2500"],
            ["5000000", 2, "2500"],
            ["5000001", 3, "5000"],
            ["10000000", 3, "5000"],
          ]) {
            const quote = await dmtRepository.issuePayoutQuote({
              ...quoteInput,
              principalPaise,
            });
            assert.equal(quote.feePaise, feePaise);
            assert.equal(quote.taxPaise, "37");
            assert.equal(quote.enteredAmountPaise, principalPaise);
            assert.equal(quote.totalDebitPaise, principalPaise);
            assert.equal(
              quote.principalPaise,
              (BigInt(principalPaise) - BigInt(feePaise) - 37n).toString(),
            );
            const [[{ snapshot }]] = await db.execute(
              "SELECT snapshot FROM payout_quotes WHERE id=?",
              [quote.id],
            );
            const operator = published.operators[slab];
            assert.equal(snapshot.schemeId, "1");
            assert.equal(snapshot.schemeVersionId, published.version.id);
            assert.equal(snapshot.operatorId, operator.id);
            assert.equal(snapshot.pricing.operatorCode, `DMT_PAYOUT_${slab}`);
            assert.equal(snapshot.pricing.chargePaise, feePaise);
            assert.equal(snapshot.pricing.instantChargePaise, "0");
            quotes.push(quote);
          }
          for (const principalPaise of ["9999", "10000001"]) {
            await assert.rejects(
              dmtRepository.issuePayoutQuote({ ...quoteInput, principalPaise }),
              { code: "DMT_SLAB_UNAVAILABLE" },
            );
          }
          await assert.rejects(
            unconfiguredRepository.issuePayoutQuote(quoteInput),
            { code: "PAYOUT_POLICY_BLOCKED" },
          );
          const missingTax = createMysqlPaymentRepository(db, {
            payoutPolicy: {
              ...dmtPolicy,
              calculateFees: ({ pricing }) => ({
                feePaise: pricing.chargePaise,
                discountPaise: "0",
              }),
            },
          });
          await assert.rejects(missingTax.issuePayoutQuote(quoteInput), {
            code: "PAYOUT_POLICY_BLOCKED",
          });
          const instant = createMysqlPaymentRepository(db, {
            payoutPolicy: { ...dmtPolicy, instant: true },
          });
          const instantQuote = await instant.issuePayoutQuote({
            ...quoteInput,
            principalPaise: "1000001",
          });
          assert.equal(instantQuote.feePaise, "2700");
          assert.equal(instantQuote.totalDebitPaise, "1000001");
          assert.equal(instantQuote.principalPaise, "997264");
          const assignedOwner = await newWallet("20");
          await db.execute("UPDATE users SET scheme_id=? WHERE id=20", [
            another.id,
          ]);
          const assignedQuote = await dmtRepository.issuePayoutQuote({
            ...quoteInput,
            userId: "20",
            beneficiaryId: assignedOwner.id,
          });
          assert.equal(assignedQuote.feePaise, "3000");
          const [[assignedSnapshot]] = await db.execute(
            "SELECT snapshot FROM payout_quotes WHERE id=?",
            [assignedQuote.id],
          );
          assert.equal(assignedSnapshot.snapshot.schemeId, another.id);
          await assert.rejects(
            db.execute(
              "UPDATE payout_quotes SET snapshot=JSON_OBJECT() WHERE id=?",
              [quotes[0].id],
            ),
            { code: "ER_SIGNAL_EXCEPTION" },
          );
          await assert.rejects(
            db.execute("DELETE FROM payout_quotes WHERE id=?", [quotes[0].id]),
            { code: "ER_SIGNAL_EXCEPTION" },
          );

          const unfunded = await newWallet("19");
          await postLegacyCredit("19", "dmt-no-clearing-proof", "20000");
          const unfundedQuote = await dmtRepository.issuePayoutQuote({
            ...quoteInput,
            userId: "19",
            beneficiaryId: unfunded.id,
          });
          await assert.rejects(
            dmtRepository.confirmPayoutQuote(
              confirmation(unfundedQuote, "19", "dmt-no-clearing-proof"),
            ),
            { code: "PAYOUT_ELIGIBILITY_INSUFFICIENT" },
          );
          assert.equal(await balance("19"), "200.00");

          const verificationBeforePublish =
            await verification.quoteAccountVerification(verifyInput);
          const rateDraft = await manager.savePricingWorkspace(
            "1",
            identity.uuid,
            {
              revision: published.revision,
              rows: [
                {
                  operatorId: published.operators[1].id,
                  charge: { type: "flat", value: "16.00" },
                  instantCharge: published.operators[1].pricing.instantCharge,
                  coinsMultiplier: "0",
                },
                {
                  operatorId: published.operators[0].id,
                  charge: { type: "flat", value: "6.00" },
                  instantCharge: null,
                  coinsMultiplier: "0",
                },
              ],
            },
            "2",
          );
          assert.equal(
            (await verification.quoteAccountVerification(verifyInput))
              .verificationChargePaise,
            "400",
          );
          await dmtRepository.confirmPayoutQuote(
            confirmation(quotes[0], "18", "dmt-confirm-during-draft"),
          );
          assert.equal(await balance("18"), "300.00");
          const stale = await dmtRepository.issuePayoutQuote(quoteInput);
          assert.equal(stale.feePaise, "1500");
          await publish("1", rateDraft.version.id);
          await assert.rejects(
            verification.confirmAccountVerification(
              confirmVerification(
                verificationBeforePublish,
                "verify-price-change",
              ),
            ),
            { code: "ACCOUNT_VERIFICATION_QUOTE_CHANGED" },
          );
          await assert.rejects(
            repo.confirmAccountVerificationQuote(
              confirmVerification(
                verificationBeforePublish,
                `browser:${verificationBeforePublish.id}`,
              ),
              { recordOnly: true },
            ),
            { code: "ACCOUNT_VERIFICATION_QUOTE_CHANGED" },
          );
          const repricedVerification =
            await verification.quoteAccountVerification(verifyInput);
          assert.equal(repricedVerification.verificationChargePaise, "600");
          await assert.rejects(
            verification.confirmAccountVerification(
              confirmVerification(repricedVerification, "verify-price-change"),
            ),
            { code: "ACCOUNT_VERIFICATION_QUOTE_USED" },
          );
          await assert.rejects(
            dmtRepository.confirmPayoutQuote(
              confirmation(stale, "18", "dmt-price-changed"),
            ),
            { code: "PAYOUT_QUOTE_CHANGED" },
          );
          assert.equal(await balance("18"), "300.00");
          const updated = await dmtRepository.issuePayoutQuote(quoteInput);
          assert.equal(updated.feePaise, "1600");
          assert.equal(updated.totalDebitPaise, "10000");
          assert.equal(updated.principalPaise, "8363");

          const current = (
            await manager.listServiceIdentities("1", { limit: "50" })
          ).items.find((row) => row.uuid === identity.uuid);
          await manager.setServiceAvailability(
            "1",
            identity.uuid,
            { status: 0, revision: current.statusRevision },
            "2",
          );
          await assert.rejects(
            verification.quoteAccountVerification(verifyInput),
            { code: "TRANSFER_PRICING_UNAVAILABLE" },
          );
          assert.equal(
            await dmtRepository.canRequestDmtVerification("23"),
            false,
          );
          const inactiveDestination = (
            await dmtRepository.getDmtRecipient({
              userId: "23",
              recipientNumber: "9888888893",
            })
          ).otherBanks[1];
          await assert.rejects(
            dmtRepository.requestDmtVerification({
              userId: "23",
              beneficiaryId: inactiveDestination.id,
            }),
            { code: "DMT_VERIFICATION_SCHEME_UNAVAILABLE" },
          );
          await assert.rejects(
            dmtRepository.confirmPayoutQuote(
              confirmation(updated, "18", "dmt-policy-changed"),
            ),
            { code: "PAYOUT_POLICY_BLOCKED" },
          );
          await assert.rejects(
            transfer.resolvePublishedTransferPricing(db, "1", request),
            { code: "TRANSFER_PRICING_UNAVAILABLE" },
          );
          assert.equal(
            (
              await transfer.resolvePublishedTransferPricing(
                db,
                another.id,
                request,
              )
            ).pricingSubtotalPaise,
            "13000",
          );
          const saved = await dmtRepository.getDmtRecipient({
            userId: "25",
            recipientNumber: "+918888888885",
          });
          await assert.rejects(
            dmtRepository.previewDmtPayout({
              userId: "25",
              recipientId: saved.recipientId,
              beneficiaryId: saved.verifiedBanks[0].id,
              mode: "IMPS",
              amount: "100",
            }),
            { code: "DMT_SCHEME_INACTIVE" },
          );
          const [[{ count }]] = await db.query(
            "SELECT COUNT(*) AS count FROM scheme_audit_events WHERE action = 'DRAFT_OPERATOR_PRICING_CONFIGURED'",
          );
          assert.equal(count, "10");
        } finally {
          await applicationPool.end();
        }
      },
    );

    await t.test(
      "reviewed provider aliases preserve approval but generic sessions and test terms do not",
      async () => {
        const { requireFinancialKyc } =
          await import("../src/modules/kyc/financialEligibility.js");
        const [[owner]] = await db.query(
          "SELECT CAST(id AS CHAR) id FROM kyc_cases WHERE user_id=2",
        );
        await db.execute(
          "UPDATE kyc_digilocker_sessions SET provider='idto_digilocker_v1_prod_provider_trust' WHERE case_id=?",
          [owner.id],
        );
        await requireFinancialKyc(db, "2");
        await db.execute(
          "UPDATE agreement_acceptances SET agreement_code='PAYTEAM_DEVELOPMENT_KYC_ACKNOWLEDGEMENT' WHERE case_id=?",
          [owner.id],
        );
        await assert.rejects(requireFinancialKyc(db, "2"), {
          code: "FINANCIAL_KYC_REQUIRED",
          errors: [{ reason: "AGREEMENT_REQUIRED" }],
        });
        await db.execute(
          "UPDATE kyc_digilocker_sessions SET provider='idto_digilocker_v1' WHERE case_id=?",
          [owner.id],
        );
        await assert.rejects(requireFinancialKyc(db, "2"), {
          code: "FINANCIAL_KYC_REQUIRED",
          errors: [{ reason: "REVERIFICATION_REQUIRED" }],
        });
      },
    );

    await t.test(
      "repair and track partially applied 026 with primary keys required and published pricing preserved",
      async () => {
        // Rebuild only the schema in the child mysqld started above. The real
        // migration runner intentionally accepts only the literal payteam_kyc name.
        await db.end();
        db = null;
        await setup.query("DROP DATABASE payteam_kyc");
        await setup.query("CREATE DATABASE payteam_kyc");
        const upgrade = await mysql.createConnection({
          ...options,
          database: "payteam_kyc",
          multipleStatements: true,
        });
        try {
          await upgrade.query(`CREATE TABLE schema_migrations (migration VARCHAR(255) PRIMARY KEY,
        sha256 CHAR(64) NOT NULL, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
          const migrationDir = join(backend, "database", "migrations");
          const files = (await readdir(migrationDir))
            .filter((file) => /^\d+_.+\.sql$/.test(file))
            .sort();
          const load = async (file) => {
            const sql = (
              await readFile(join(migrationDir, file), "utf8")
            ).replace(/\r\n/g, "\n");
            assert.doesNotMatch(
              sql,
              /^\s*(?:USE\s+|(?:CREATE|DROP|ALTER)\s+(?:DATABASE|SCHEMA)\b)/im,
            );
            await upgrade.query(sql);
            await upgrade.execute(
              "INSERT INTO schema_migrations (migration, sha256) VALUES (?, ?)",
              [file, createHash("sha256").update(sql).digest("hex")],
            );
          };
          assert.ok(files.includes(payoutMigration));
          for (const file of files.filter((file) => file < payoutMigration))
            await load(file);
          await seedWallets(upgrade);
          await upgrade.query(
            "INSERT INTO scheme_versions (id, scheme_id, version_number, created_by) VALUES (1, 1, 1, 2)",
          );
          const upgradePolicy = await fixturePayoutPolicy(upgrade);
          await approveFixtureKyc(upgrade, "2", 11);
          await upgrade.query(`INSERT INTO payment_transactions (id, request_id, idempotency_key, idempotency_payload_hash, user_id,
        scheme_id, scheme_version_id, gateway_code, requested_amount_paise, payable_amount_paise, wallet_credit_paise,
        status, charge_snapshot, calculation_snapshot)
        VALUES (1, 'existing-topup', 'existing-topup-key', REPEAT('a', 64), 2, 1, 1, 'SILVER_PG_5', 10000, 10000, 10000,
          'SUCCESS', '{}', '{}')`);
          await upgrade.query(`INSERT INTO wallet_ledger_entries (user_id, wallet_balance_type, entry_type, amount, balance_before,
        balance_after, payment_id, idempotency_key, reason) VALUES (2, 'MAIN', 'CREDIT', 100, 0, 100, 1, 'existing-ledger-key', 'ADD_MONEY_SETTLEMENT')`);
          await load(payoutMigration);
          await upgrade.query(`INSERT INTO payout_beneficiaries (id, user_id, gateway, provider_beneficiary_reference, verification_status)
        VALUES (1, 2, 'FIXTURE', 'legacy-beneficiary', 'VERIFIED')`);
          await upgrade.query(`INSERT INTO payouts (id, user_id, beneficiary_id, request_id, idempotency_key, idempotency_payload_hash, amount_paise)
        VALUES (1, 2, 1, 'legacy-payout', 'legacy-payout-key', REPEAT('a', 64), 100)`);
          await upgrade.query(`INSERT INTO wallet_ledger_entries (user_id, wallet_balance_type, entry_type, amount, balance_before,
        balance_after, payout_id, idempotency_key, reason) VALUES (2, 'MAIN', 'DEBIT', 1, 100, 99, 1, 'legacy-payout-debit', 'PAYOUT_DEBIT')`);
          await upgrade.query(
            "UPDATE user_wallets SET mainbalance = 99 WHERE user_id = 2",
          );
          await load(safetyMigration);
          await load(eligibilityMigration);
          await load(quoteMigration);
          await load(transferPricingMigration);
          await load(transferServicesMigration);
          await upgrade.query(
            "INSERT INTO scheme_versions (id, scheme_id, version_number, created_by) VALUES (2, 1, 2, 2)",
          );
          await upgrade.query(`INSERT INTO scheme_services (scheme_version_id, service_id, status)
        SELECT 2,id,1 FROM services WHERE code IN ('DMT','ACCOUNT_VERIFY')`);
          await upgrade.query(`INSERT INTO scheme_transfer_service_pricing (scheme_version_id, service_id, configuration)
        SELECT 2,id,IF(code='DMT',
          '{"instantCharge":"1.00","slabs":[{"minimum":"100.00","maximum":"10000.00","charge":"25.00"},{"minimum":"10000.01","maximum":"50000.00","charge":"30.00"},{"minimum":"50000.01","maximum":"60000.00","charge":"40.00"}]}',
          '{"charge":"4.00"}') FROM services WHERE code IN ('DMT','ACCOUNT_VERIFY')`);
          await upgrade.query("SET GLOBAL sql_require_primary_key = ON");
          await upgrade.query("SET SESSION sql_require_primary_key = ON");
          const [[pk]] = await upgrade.query(
            "SELECT @@GLOBAL.sql_require_primary_key AS globalPk, @@SESSION.sql_require_primary_key AS sessionPk",
          );
          assert.deepEqual(pk, { globalPk: "1", sessionPk: "1" });

          // Reproduce the original runner's autocommitted prefix followed by its
          // primary-key-less staging DDL. Later statements must not execute.
          await assert.rejects(
            upgrade.query(`
        UPDATE services SET status=0 WHERE code='ACCOUNT_VERIFY';
        INSERT INTO operators (code, name, operator_type, status) VALUES
          ('DMT_ACCOUNT_VERIFY','Account Verify','TRANSFER_CHANNEL',1),
          ('DMT_PAYOUT_1','Payout slab 1','TRANSFER_CHANNEL',1),
          ('DMT_PAYOUT_2','Payout slab 2','TRANSFER_CHANNEL',1),
          ('DMT_PAYOUT_3','Payout slab 3','TRANSFER_CHANNEL',1);
        INSERT INTO service_operators (service_id, operator_id, status, display_order)
        SELECT s.id,o.id,1,FIELD(o.code,'DMT_ACCOUNT_VERIFY','DMT_PAYOUT_1','DMT_PAYOUT_2','DMT_PAYOUT_3')
        FROM services s CROSS JOIN operators o
        WHERE s.code='DMT' AND o.code IN ('DMT_ACCOUNT_VERIFY','DMT_PAYOUT_1','DMT_PAYOUT_2','DMT_PAYOUT_3');
        CREATE TEMPORARY TABLE dmt_operator_draft_source AS
          SELECT v.id AS version_id,l.service_id FROM scheme_versions v
          JOIN scheme_services l ON l.scheme_version_id=v.id WHERE v.status='draft';
        UPDATE scheme_services SET status=0 WHERE scheme_version_id=2;
      `),
            { code: "ER_TABLE_WITHOUT_PK" },
          );
          const readCatalogue = () =>
            upgrade.query(`SELECT o.id,o.code,o.name,o.operator_type,o.status,
        m.id AS mapping_id,m.status AS mapping_status,m.display_order FROM operators o
        JOIN service_operators m ON m.operator_id=o.id JOIN services s ON s.id=m.service_id AND s.code='DMT'
        ORDER BY m.display_order`);
          const [catalogueBefore] = await readCatalogue();
          assert.equal(catalogueBefore.length, 4);
          const [[beforeDraft]] =
            await upgrade.query(`SELECT l.status FROM scheme_services l JOIN services s ON s.id=l.service_id
        WHERE l.scheme_version_id=2 AND s.code='DMT'`);
          assert.equal(beforeDraft.status, 1);
          const [missingRecord] = await upgrade.execute(
            "SELECT migration FROM schema_migrations WHERE migration=?",
            [dmtOperatorMigration],
          );
          assert.deepEqual(missingRecord, []);

          // The configured database already has inactive DMT pricing in published
          // Default Scheme v4, plus catalogue identities from the failed attempt.
          await upgrade.query(
            "INSERT INTO scheme_versions (id,scheme_id,version_number,created_by) VALUES (4,1,4,2)",
          );
          await upgrade.query(`INSERT INTO scheme_services (scheme_version_id,service_id,status)
        SELECT 4,id,0 FROM services WHERE code='DMT'`);
          async function insertFixtureDmtPrice(
            versionId,
            operatorCode,
            amount,
          ) {
            await upgrade.execute(
              `INSERT INTO scheme_operator_pricing (scheme_version_id,service_id,operator_id,charge,cashback)
          SELECT ?,s.id,o.id,JSON_OBJECT('type','flat','value',?),JSON_OBJECT('type','disabled')
          FROM services s CROSS JOIN operators o WHERE s.code='DMT' AND o.code=?`,
              [versionId, amount, operatorCode],
            );
          }
          for (const [operator, price] of [
            ["DMT_ACCOUNT_VERIFY", "4.00"],
            ["DMT_PAYOUT_1", "15.00"],
            ["DMT_PAYOUT_2", "25.00"],
            ["DMT_PAYOUT_3", "50.00"],
          ])
            await insertFixtureDmtPrice(4, operator, price);
          await insertFixtureDmtPrice(2, "DMT_PAYOUT_2", "27.00");
          await upgrade.query(
            "UPDATE scheme_versions SET status='retired' WHERE id=1",
          );
          await fixturePayoutPolicy(upgrade, "4");
          const readPublished = () =>
            upgrade.query(`SELECT v.version_number,v.status AS version_status,l.status AS dmt_status,p.*
        FROM scheme_operator_pricing p JOIN scheme_versions v ON v.id=p.scheme_version_id
        JOIN scheme_services l ON l.scheme_version_id=v.id AND l.service_id=p.service_id
        JOIN services s ON s.id=p.service_id AND s.code='DMT' WHERE v.id=4 ORDER BY p.operator_id`);
          const [publishedBefore] = await readPublished();
          assert.equal(publishedBefore.length, 4);
          assert.ok(
            publishedBefore.every(
              (row) =>
                row.version_status === "published" && row.dmt_status === 0,
            ),
          );

          const runMigration = () =>
            spawnSync(process.execPath, ["database/migrate.js"], {
              cwd: backend,
              env: process.env,
              windowsHide: true,
              encoding: "utf8",
              timeout: 30_000,
            });
          const ranUpgrade = runMigration();
          assert.equal(
            ranUpgrade.status,
            0,
            ranUpgrade.error?.message || ranUpgrade.stderr,
          );
          assert.deepEqual(
            ranUpgrade.stdout.match(/^Applying .*\.sql\.\.\.$/gm),
            [
              dmtOperatorMigration,
              accountVerificationMigration,
              savedRecipientMigration,
              verificationWorkflowMigration,
              catalogueDestinationMigration,
              verificationAcceptanceMigration,
              recipientRegistrationMigration,
              feeIndependentVerificationMigration,
              savedBankIdentityMigration,
              liveAvailabilityMigration,
              verificationWalletChargeMigration,
              verificationLedgerSourceMigration,
              dmtPayoutDispatchMigration,
              dmtDevelopmentPayoutMigration,
              dmtDevelopmentBudgetMigration,
              dmtRequestClaimsMigration,
              dmtAdminReconciliationMigration,
              dmtBankRetriesMigration,
              ...laterMigrations,
            ].map((file) => `Applying ${file}...`),
          );
          const [repairedCatalogue] = await readCatalogue();
          const [publishedAfter] = await readPublished();
          assert.deepEqual(repairedCatalogue, catalogueBefore);
          assert.deepEqual(publishedAfter, publishedBefore);
          const [[record]] = await upgrade.execute(
            "SELECT sha256 FROM schema_migrations WHERE migration=?",
            [dmtOperatorMigration],
          );
          const repairSql = (
            await readFile(join(migrationDir, dmtOperatorMigration), "utf8")
          ).replace(/\r\n/g, "\n");
          assert.equal(
            record.sha256,
            createHash("sha256").update(repairSql).digest("hex"),
          );
          const [[verificationRecord]] = await upgrade.execute(
            "SELECT sha256 FROM schema_migrations WHERE migration=?",
            [accountVerificationMigration],
          );
          const verificationSql = (
            await readFile(
              join(migrationDir, accountVerificationMigration),
              "utf8",
            )
          ).replace(/\r\n/g, "\n");
          assert.equal(
            verificationRecord.sha256,
            createHash("sha256").update(verificationSql).digest("hex"),
          );
          const rerun = runMigration();
          assert.equal(rerun.status, 0, rerun.error?.message || rerun.stderr);
          assert.doesNotMatch(rerun.stdout, /^Applying /m);
          const [[transfer]] = await upgrade.query(
            "SELECT COUNT(*) AS configured FROM scheme_transfer_service_pricing",
          );
          assert.equal(transfer.configured, "2");
          const [draftRates] =
            await upgrade.query(`SELECT o.code, p.charge ->> '$.value' AS fee,
        p.instant_charge ->> '$.value' AS instant FROM scheme_operator_pricing p JOIN operators o ON o.id=p.operator_id
        WHERE p.scheme_version_id=2 ORDER BY o.code`);
          assert.deepEqual(draftRates, [
            { code: "DMT_ACCOUNT_VERIFY", fee: "4.00", instant: null },
            { code: "DMT_PAYOUT_1", fee: "25.00", instant: "1.00" },
            { code: "DMT_PAYOUT_2", fee: "27.00", instant: null },
          ]);
          const [[draftDmt]] =
            await upgrade.query(`SELECT l.status FROM scheme_services l JOIN services s ON s.id=l.service_id
        WHERE l.scheme_version_id=2 AND s.code='DMT'`);
          assert.equal(draftDmt.status, 0);
          const [catalogue] = await upgrade.query(
            "SELECT code FROM services WHERE code IN ('DMT','ACCOUNT_VERIFY') AND status=1 ORDER BY code",
          );
          assert.deepEqual(
            catalogue.map((row) => row.code),
            ["DMT"],
          );
          const upgradePool = mysql.createPool({
            ...options,
            database: "payteam_kyc",
          });
          try {
            const upgradedRepository = createMysqlPaymentRepository(
              upgradePool,
              { payoutPolicy: upgradePolicy },
            );
            await assert.rejects(
              upgradedRepository.cancelUndispatchedPayout("legacy-payout"),
              { code: "PAYOUT_DISPATCH_HISTORY_MISSING" },
            );
            await assert.rejects(
              upgradedRepository.claimPayoutDispatch("legacy-payout"),
              { code: "PAYOUT_DISPATCH_HISTORY_MISSING" },
            );
            const [[wallet]] = await upgrade.query(
              "SELECT mainbalance FROM user_wallets WHERE user_id = 2",
            );
            assert.equal(wallet.mainbalance, "99.00");
            const [[debit]] = await upgrade.query(
              "SELECT amount FROM wallet_ledger_entries WHERE idempotency_key = 'legacy-payout-debit'",
            );
            assert.equal(debit.amount, "1.00");
            const [[baseline]] = await upgrade.query(
              "SELECT kind, delta_paise FROM payout_eligibility_events WHERE user_id = 2",
            );
            assert.deepEqual(baseline, { kind: "BASELINE", delta_paise: "0" });
            const quote = await upgradedRepository.issuePayoutQuote({
              userId: "2",
              beneficiaryId: "1",
              principalPaise: "100",
            });
            await assert.rejects(
              upgradedRepository.confirmPayoutQuote({
                userId: "2",
                quoteId: quote.id,
                fingerprint: quote.fingerprint,
                idempotencyKey: "no-opening-eligibility",
              }),
              { code: "PAYOUT_ELIGIBILITY_INSUFFICIENT" },
            );
          } finally {
            await upgradePool.end();
          }
          const [[existing]] = await upgrade.query(
            "SELECT payment_id, payout_id, entry_type, amount FROM wallet_ledger_entries WHERE idempotency_key = 'existing-ledger-key'",
          );
          assert.deepEqual(existing, {
            payment_id: "1",
            payout_id: null,
            entry_type: "CREDIT",
            amount: "100.00",
          });
          await assert.rejects(
            upgrade.query(
              "DELETE FROM wallet_ledger_entries WHERE idempotency_key = 'existing-ledger-key'",
            ),
            { code: "ER_SIGNAL_EXCEPTION" },
          );
          await upgrade.query(`INSERT INTO wallet_ledger_entries (user_id, wallet_balance_type, entry_type, amount, balance_before,
        balance_after, payment_id, idempotency_key, reason) VALUES (2, 'MAIN', 'CASHBACK', 1, 99, 100, 1, 'new-cashback-key', 'ADD_MONEY_SETTLEMENT')`);
        } finally {
          await upgrade.end();
        }
      },
    );

    await t.test(
      "unrecorded 028 with committed DDL recovers without changing saved destinations or evidence",
      async () => {
        // Only the child mysqld created in this test is addressed by setup.
        await setup.query("DROP DATABASE payteam_kyc");
        await setup.query("CREATE DATABASE payteam_kyc");
        const connection = await mysql.createConnection({
          ...options,
          database: "payteam_kyc",
          multipleStatements: true,
        });
        try {
          const [[pk]] = await connection.query(
            "SELECT @@GLOBAL.sql_require_primary_key AS globalPk, @@SESSION.sql_require_primary_key AS sessionPk",
          );
          assert.deepEqual(pk, { globalPk: "1", sessionPk: "1" });
          await connection.query(`CREATE TABLE schema_migrations (migration VARCHAR(255) PRIMARY KEY,
        sha256 CHAR(64) NOT NULL, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
          const migrationDir = join(backend, "database", "migrations");
          const files = (await readdir(migrationDir))
            .filter(
              (file) =>
                /^\d+_.+\.sql$/.test(file) && file < savedRecipientMigration,
            )
            .sort();
          const aivenChecksum =
            "b359eb2e6c4fc55bed6e0a7c8e86cad481c3954b0a28f067668182b917c00d67";
          for (const file of files) {
            const sql = (
              await readFile(join(migrationDir, file), "utf8")
            ).replace(/\r\n/g, "\n");
            const sha256 = createHash("sha256").update(sql).digest("hex");
            if (file === accountVerificationMigration)
              assert.equal(sha256, aivenChecksum);
            await connection.query(sql);
            await connection.execute(
              "INSERT INTO schema_migrations (migration, sha256) VALUES (?, ?)",
              [file, sha256],
            );
          }
          await seedWallets(connection);
          await connection.query(
            "INSERT INTO dmt_payout_recipients (id,payer_id,number_fingerprint) VALUES (5,2,REPEAT('a',64))",
          );
          await connection.query(`INSERT INTO payout_beneficiaries (id,user_id,recipient_id,gateway,provider_beneficiary_reference,
        bank_ifsc_code,bank_account_ciphertext,verification_status)
        VALUES (7,2,5,'PAYTEAM_LOCAL_BANK','fixture-reference','TEST0000123',UNHEX('010203'),'VERIFIED')`);
          await connection.query(`INSERT INTO dmt_destination_verification_evidence
        (id,beneficiary_id,payer_id,recipient_id,destination_fingerprint,evidence_reference,valid_until)
        VALUES (9,7,2,5,REPEAT('b',64),'fixture-evidence',UTC_TIMESTAMP(3)+INTERVAL 1 HOUR)`);
          const [[beforeBank]] = await connection.query(
            "SELECT * FROM payout_beneficiaries WHERE id=7",
          );
          const [[beforeEvidence]] = await connection.query(
            "SELECT * FROM dmt_destination_verification_evidence WHERE id=9",
          );
          const runMigration = () =>
            spawnSync(process.execPath, ["database/migrate.js"], {
              cwd: backend,
              env: process.env,
              windowsHide: true,
              encoding: "utf8",
              timeout: 30_000,
            });
          // Reproduce both original DDL statements committing before history was written.
          await connection.query(
            "RENAME TABLE dmt_payout_recipients TO dmt_saved_recipient_numbers",
          );
          await connection.query(`CREATE TRIGGER dmt_saved_recipient_numbers_no_update BEFORE UPDATE ON dmt_saved_recipient_numbers FOR EACH ROW
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Unexpected fixture trigger'`);
          const refused = runMigration();
          assert.equal(refused.status, 1);
          assert.match(refused.stderr, /chk_dmt_028_expected_schema/);
          const [unrecorded] = await connection.execute(
            "SELECT migration FROM schema_migrations WHERE migration=?",
            [savedRecipientMigration],
          );
          assert.deepEqual(unrecorded, []);
          await connection.query(
            "DROP TRIGGER dmt_saved_recipient_numbers_no_update",
          );
          await connection.query(`CREATE TRIGGER dmt_saved_recipient_numbers_no_update BEFORE UPDATE ON dmt_saved_recipient_numbers FOR EACH ROW
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Saved payout recipient numbers are immutable'`);
          const run = runMigration();
          assert.equal(run.status, 0, run.error?.message || run.stderr);
          assert.deepEqual(
            run.stdout.match(/^Applying .*\.sql\.\.\.$/gm),
            [
              savedRecipientMigration,
              verificationWorkflowMigration,
              catalogueDestinationMigration,
              verificationAcceptanceMigration,
              recipientRegistrationMigration,
              feeIndependentVerificationMigration,
              savedBankIdentityMigration,
              liveAvailabilityMigration,
              verificationWalletChargeMigration,
              verificationLedgerSourceMigration,
              dmtPayoutDispatchMigration,
              dmtDevelopmentPayoutMigration,
              dmtDevelopmentBudgetMigration,
              dmtRequestClaimsMigration,
              dmtAdminReconciliationMigration,
              dmtBankRetriesMigration,
              ...laterMigrations,
            ].map((file) => `Applying ${file}...`),
          );
          const [[saved]] = await connection.query(
            "SELECT * FROM dmt_saved_recipient_numbers WHERE id=5",
          );
          assert.deepEqual(saved, {
            id: "5",
            payer_id: "2",
            number_fingerprint: "a".repeat(64),
          });
          const [[afterBank]] = await connection.query(
            "SELECT * FROM payout_beneficiaries WHERE id=7",
          );
          const [[afterEvidence]] = await connection.query(
            "SELECT * FROM dmt_destination_verification_evidence WHERE id=9",
          );
          assert.deepEqual(afterBank, {
            ...beforeBank,
            bank_catalogue_id: null,
            bank_catalogue_name: null,
          });
          assert.deepEqual(afterEvidence, beforeEvidence);
          await assert.rejects(
            connection.query(
              "UPDATE dmt_saved_recipient_numbers SET number_fingerprint=REPEAT('c',64) WHERE id=5",
            ),
            { code: "ER_SIGNAL_EXCEPTION" },
          );
          await assert.rejects(
            connection.query(
              "DELETE FROM dmt_saved_recipient_numbers WHERE id=5",
            ),
            { code: "ER_ROW_IS_REFERENCED_2" },
          );
          const [history] = await connection.query(
            "SELECT migration,sha256 FROM schema_migrations WHERE LEFT(migration,3) IN ('027','028','029','030','031','032','033') ORDER BY migration",
          );
          const updatedSql = (
            await readFile(join(migrationDir, savedRecipientMigration), "utf8")
          ).replace(/\r\n/g, "\n");
          const workflowSql = (
            await readFile(
              join(migrationDir, verificationWorkflowMigration),
              "utf8",
            )
          ).replace(/\r\n/g, "\n");
          const catalogueSql = (
            await readFile(
              join(migrationDir, catalogueDestinationMigration),
              "utf8",
            )
          ).replace(/\r\n/g, "\n");
          const acceptanceSql = (
            await readFile(
              join(migrationDir, verificationAcceptanceMigration),
              "utf8",
            )
          ).replace(/\r\n/g, "\n");
          const registrationSql = (
            await readFile(
              join(migrationDir, recipientRegistrationMigration),
              "utf8",
            )
          ).replace(/\r\n/g, "\n");
          const verificationSql = (
            await readFile(
              join(migrationDir, feeIndependentVerificationMigration),
              "utf8",
            )
          ).replace(/\r\n/g, "\n");
          assert.deepEqual(history, [
            { migration: accountVerificationMigration, sha256: aivenChecksum },
            {
              migration: savedRecipientMigration,
              sha256: createHash("sha256").update(updatedSql).digest("hex"),
            },
            {
              migration: verificationWorkflowMigration,
              sha256: createHash("sha256").update(workflowSql).digest("hex"),
            },
            {
              migration: catalogueDestinationMigration,
              sha256: createHash("sha256").update(catalogueSql).digest("hex"),
            },
            {
              migration: verificationAcceptanceMigration,
              sha256: createHash("sha256").update(acceptanceSql).digest("hex"),
            },
            {
              migration: recipientRegistrationMigration,
              sha256: createHash("sha256")
                .update(registrationSql)
                .digest("hex"),
            },
            {
              migration: feeIndependentVerificationMigration,
              sha256: createHash("sha256")
                .update(verificationSql)
                .digest("hex"),
            },
          ]);
          const rerun = runMigration();
          assert.equal(rerun.status, 0, rerun.error?.message || rerun.stderr);
          assert.doesNotMatch(rerun.stdout, /^Applying /m);
        } finally {
          await connection.end();
        }
      },
    );

    await t.test(
      "033 upgrades live-shaped quote-linked attempt history and can recover an expired submission",
      async () => {
        await setup.query("DROP DATABASE payteam_kyc");
        await setup.query("CREATE DATABASE payteam_kyc");
        const connection = await mysql.createConnection({
          ...options,
          database: "payteam_kyc",
          multipleStatements: true,
        });
        const pool = mysql.createPool({ ...options, database: "payteam_kyc" });
        try {
          const [[pk]] = await connection.query(
            "SELECT @@SESSION.sql_require_primary_key AS enabled",
          );
          assert.equal(pk.enabled, "1");
          await connection.query(`CREATE TABLE schema_migrations (migration VARCHAR(255) PRIMARY KEY,
        sha256 CHAR(64) NOT NULL, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
          const dir = join(backend, "database", "migrations");
          for (const file of (await readdir(dir))
            .filter(
              (file) =>
                /^\d+_.+\.sql$/.test(file) &&
                file < feeIndependentVerificationMigration,
            )
            .sort()) {
            const sql = (await readFile(join(dir, file), "utf8")).replace(
              /\r\n/g,
              "\n",
            );
            await connection.query(sql);
            await connection.execute(
              "INSERT INTO schema_migrations (migration,sha256) VALUES (?,?)",
              [file, createHash("sha256").update(sql).digest("hex")],
            );
          }
          await seedWallets(connection);
          await connection.query(
            "INSERT INTO scheme_versions (id,scheme_id,version_number,created_by) VALUES (1,1,1,2)",
          );
          await connection.query(
            "INSERT INTO dmt_saved_recipient_numbers (id,payer_id,number_fingerprint) VALUES (5,2,REPEAT('a',64))",
          );
          await connection.query(`INSERT INTO payout_beneficiaries (id,user_id,recipient_id,gateway,provider_beneficiary_reference,
        bank_ifsc_code,bank_account_ciphertext) VALUES (7,2,5,'PAYTEAM_LOCAL_BANK','fixture-reference','TEST0000123',UNHEX('010203'))`);
          const quoteId = "00000000-0000-4000-a000-000000000002";
          const requestId = "00000000-0000-4000-a000-000000000003";
          await connection.execute(
            `INSERT INTO dmt_account_verification_quotes
        (id,user_id,beneficiary_id,recipient_id,fee_payer_id,destination_fingerprint,scheme_id,scheme_version_id,snapshot,fingerprint,created_at,expires_at)
        VALUES (?,2,7,5,2,REPEAT('b',64),1,1,JSON_OBJECT(),REPEAT('c',64),UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)+INTERVAL 1 HOUR)`,
            [quoteId],
          );
          await connection.execute(
            `INSERT INTO dmt_account_verification_attempts
        (id,quote_id,user_id,beneficiary_id,destination_fingerprint,idempotency_key)
        VALUES (9,?,2,7,REPEAT('b',64),'fixture-old-quote')`,
            [quoteId],
          );
          await connection.execute(
            `INSERT INTO dmt_verification_jobs (attempt_id,request_id,state,submission_deadline)
        VALUES (9,?,'SUBMITTED',UTC_TIMESTAMP(3)-INTERVAL 1 SECOND)`,
            [requestId],
          );
          await connection.query(`INSERT INTO dmt_verification_events (attempt_id,state,reason)
        VALUES (9,'SUBMITTED','SUBMISSION_MAY_HAVE_STARTED')`);
          const run = spawnSync(process.execPath, ["database/migrate.js"], {
            cwd: backend,
            env: process.env,
            windowsHide: true,
            encoding: "utf8",
            timeout: 30_000,
          });
          assert.equal(run.status, 0, run.stderr);
          assert.deepEqual(
            run.stdout.match(/^Applying .*\.sql\.\.\.$/gm),
            [
              feeIndependentVerificationMigration,
              savedBankIdentityMigration,
              liveAvailabilityMigration,
              verificationWalletChargeMigration,
              verificationLedgerSourceMigration,
              dmtPayoutDispatchMigration,
              dmtDevelopmentPayoutMigration,
              dmtDevelopmentBudgetMigration,
              dmtRequestClaimsMigration,
              dmtAdminReconciliationMigration,
              dmtBankRetriesMigration,
              ...laterMigrations,
            ].map((file) => `Applying ${file}...`),
          );
          const upgraded = createMysqlPaymentRepository(pool, {
            accountVerificationExecution: {
              eligible: () => true,
              adapter: {
                submit() {
                  assert.fail("Recovery resubmitted a previously sent job");
                },
                status(command) {
                  return {
                    requestId: command.requestId,
                    destinationFingerprint: command.destinationFingerprint,
                    status: "FAILED",
                    providerReference: "fixture-old-verification",
                  };
                },
              },
            },
          });
          assert.equal(
            (
              await upgraded.findAccountVerificationAttempt({
                userId: "2",
                attemptId: "9",
              })
            ).quoteId,
            quoteId,
          );
          assert.equal(
            await upgraded.recoverAccountVerification("9"),
            "UNKNOWN",
          );
          assert.equal(await upgraded.processAccountVerification("9"), null);
          assert.equal(
            await upgraded.reconcileAccountVerification("9"),
            "FAILED",
          );
          const [audit] = await connection.query(
            "SELECT reason FROM dmt_verification_events WHERE attempt_id=9 ORDER BY id",
          );
          assert.deepEqual(
            audit.map((row) => row.reason),
            [
              "SUBMISSION_MAY_HAVE_STARTED",
              "SUBMISSION_DEADLINE_ELAPSED",
              "ADAPTER_OUTCOME",
            ],
          );
        } finally {
          await pool.end();
          await connection.end();
        }
      },
    );

    await t.test(
      "034 upgrades two live-shaped duplicate banks without changing verification evidence or destination IDs",
      async () => {
        await setup.query("DROP DATABASE payteam_kyc");
        await setup.query("CREATE DATABASE payteam_kyc");
        const connection = await mysql.createConnection({
          ...options,
          database: "payteam_kyc",
          multipleStatements: true,
        });
        const pool = mysql.createPool({ ...options, database: "payteam_kyc" });
        const encryptionKey = process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
        process.env.BANK_ACCOUNT_ENCRYPTION_KEY = Buffer.alloc(32, 33).toString(
          "base64",
        );
        try {
          const [[pk]] = await connection.query(
            "SELECT @@SESSION.sql_require_primary_key AS enabled",
          );
          assert.equal(pk.enabled, "1");
          await connection.query(`CREATE TABLE schema_migrations (migration VARCHAR(255) PRIMARY KEY,
        sha256 CHAR(64) NOT NULL, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
          const dir = join(backend, "database", "migrations");
          for (const file of (await readdir(dir))
            .filter(
              (file) =>
                /^\d+_.+\.sql$/.test(file) && file < savedBankIdentityMigration,
            )
            .sort()) {
            const sql = (await readFile(join(dir, file), "utf8")).replace(
              /\r\n/g,
              "\n",
            );
            await connection.query(sql);
            await connection.execute(
              "INSERT INTO schema_migrations (migration,sha256) VALUES (?,?)",
              [file, createHash("sha256").update(sql).digest("hex")],
            );
          }
          await seedWallets(connection);
          const { encryptAccountNumber, fingerprintPayoutBankDestination } =
            await import("../src/modules/kyc/bank-details/bankAccountEncryption.js");
          const { verificationDestinationFingerprint } =
            await import("../src/modules/payments/payout/recipientAccess.js");
          const accountNumber = "000123451350";
          const ifscCode = "PUNB0244200";
          const catalogue = { id: "725", name: "Punjab National Bank" };
          const gateway = "PAYTEAM_LOCAL_BANK";
          await connection.query(
            "INSERT INTO dmt_saved_recipient_numbers (id,payer_id,number_fingerprint) VALUES (5,2,REPEAT('a',64))",
          );
          for (const [id, holder] of [
            [7, "Original Name"],
            [8, "Another Name"],
          ]) {
            const reference = fingerprintPayoutBankDestination(
              "2",
              "5",
              ifscCode,
              accountNumber,
              { ...catalogue, holder },
            );
            await connection.execute(
              `INSERT INTO payout_beneficiaries
          (id,user_id,recipient_id,gateway,provider_beneficiary_reference,masked_account_reference,bank_ifsc_code,
            bank_account_ciphertext,bank_catalogue_id,bank_catalogue_name,display_name)
          VALUES (?,2,5,?,?,'ending in 1350',?,?,?,?,?)`,
              [
                id,
                gateway,
                reference,
                ifscCode,
                encryptAccountNumber(accountNumber),
                catalogue.id,
                catalogue.name,
                holder,
              ],
            );
            if (id === 8)
              await connection.execute(
                `INSERT INTO dmt_destination_verification_evidence
          (beneficiary_id,payer_id,recipient_id,destination_fingerprint,evidence_reference,valid_until)
          VALUES (8,2,5,?,'fixture-existing-evidence',UTC_TIMESTAMP(3)+INTERVAL 1 HOUR)`,
                [
                  verificationDestinationFingerprint({
                    gateway,
                    provider_beneficiary_reference: reference,
                  }),
                ],
              );
          }
          const [beforeBanks] = await connection.query(
            "SELECT * FROM payout_beneficiaries ORDER BY id",
          );
          const [beforeEvidence] = await connection.query(
            "SELECT * FROM dmt_destination_verification_evidence",
          );
          const runMigration = () =>
            spawnSync(process.execPath, ["database/migrate.js"], {
              cwd: backend,
              env: process.env,
              windowsHide: true,
              encoding: "utf8",
              timeout: 30_000,
            });
          const firstRun = runMigration();
          assert.equal(firstRun.status, 0, firstRun.stderr);
          assert.deepEqual(
            firstRun.stdout.match(/^Applying .*\.sql\.\.\.$/gm),
            [
              savedBankIdentityMigration,
              liveAvailabilityMigration,
              verificationWalletChargeMigration,
              verificationLedgerSourceMigration,
              dmtPayoutDispatchMigration,
              dmtDevelopmentPayoutMigration,
              dmtDevelopmentBudgetMigration,
              dmtRequestClaimsMigration,
              dmtAdminReconciliationMigration,
              dmtBankRetriesMigration,
              ...laterMigrations,
            ].map((file) => `Applying ${file}...`),
          );
          const secondRun = runMigration();
          assert.equal(secondRun.status, 0, secondRun.stderr);
          assert.doesNotMatch(secondRun.stdout, /^Applying /m);
          const upgraded = createMysqlPaymentRepository(pool);
          const results = await Promise.all(
            ["Original Name", "New Name", "Another Name"].map((holder) =>
              upgraded.addBankDestination({
                userId: "2",
                recipientId: "5",
                details: { accountNumber, ifscCode },
                catalogueBank: { ...catalogue, holder },
              }),
            ),
          );
          assert.deepEqual(
            results.map((row) => row.id),
            ["7", "7", "7"],
          );
          assert.deepEqual(
            (
              await connection.query(
                "SELECT * FROM payout_beneficiaries ORDER BY id",
              )
            )[0],
            beforeBanks,
          );
          assert.deepEqual(
            (
              await connection.query(
                "SELECT * FROM dmt_destination_verification_evidence",
              )
            )[0],
            beforeEvidence,
          );
          const [[claim]] = await connection.query(
            "SELECT beneficiary_id FROM dmt_saved_bank_identities",
          );
          assert.equal(claim.beneficiary_id, "7");
          await assert.rejects(
            connection.query(`INSERT INTO dmt_saved_bank_identities
        SELECT identity_fingerprint,payer_id,recipient_id,8 FROM dmt_saved_bank_identities`),
            { code: "ER_DUP_ENTRY" },
          );
        } finally {
          if (encryptionKey === undefined)
            delete process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
          else process.env.BANK_ACCOUNT_ENCRYPTION_KEY = encryptionKey;
          await pool.end();
          await connection.end();
        }
      },
    );
  },
);
