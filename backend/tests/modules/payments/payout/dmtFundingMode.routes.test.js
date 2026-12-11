import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import authService from "../../../../src/modules/auth/auth.service.js";
import { getAuthConfig, JWT_AUDIENCE, JWT_ISSUER } from "../../../../src/config/auth.js";
import pool from "../../../../src/config/db.js";
import { errorHandler } from "../../../../src/middlewares/error.middleware.js";
import { createDmtCustomerRouter } from "../../../../src/modules/payments/payout/dmtCustomer.routes.js";

test("reviewed funding mode chooses only its quoted payout path and keeps wallet replays visible", async t => {
  t.mock.method(authService, "getCurrentUser", async () => ({ role_id: 2 }));
  const policyVars = { NIXASOFT_DMT_PAYOUT_ENABLED: "true", DMT_PAYOUT_ALLOWED_MODES: "IMPS",
    DMT_PAYOUT_POLICY_REVISION: "fixture-v1", DMT_PAYOUT_MIN_PAISE: "100",
    DMT_PAYOUT_MAX_PAISE: "10000", DMT_PAYOUT_DAILY_MAX_PAISE: "30000",
    DMT_PAYOUT_DAILY_MAX_COUNT: "3" };
  const originals = Object.fromEntries(Object.keys(policyVars).map(key => [key, process.env[key]]));
  Object.assign(process.env, policyVars);
  t.after(() => { for (const [key, value] of Object.entries(originals)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
  const quotes = new Map();
  const walletConfirmations = [];
  const developmentConfirmations = [];
  const submissions = [];
  const reviews = [];
  const quoteRequests = [];
  const requestId = "funded-request";
  let providerReference;
  const payoutProvider = {
    async initiate(command) {
      submissions.push(command);
      return { requestId, status: "PENDING", providerReference: "fixture-reference" };
    },
  };
  const repository = {
    async previewDmtPayout(terms, review) {
      reviews.push({ terms, review });
      return { enteredAmountPaise: "10000", transferAmountPaise: "8500",
      slabChargePaise: "1500", instantChargePaise: "0", verificationEvidenceId: "4" }; },
    async findIdempotentPayout() { return { id: "7" }; },
    async findPayoutForUser() { return { id: "7", request_id: "funded-request", amount_paise: "8500",
      total_debit_paise: "10000", currency: "INR", status: "PENDING", reconciliation_required: 0 }; },
  };
  const priced = {
    async issuePayoutQuote(request) {
      quoteRequests.push(request);
      const { fundingMode } = request;
      const id = fundingMode === "WALLET" ? "00000000-0000-4000-a000-000000000001" : "00000000-0000-4000-a000-000000000002";
      quotes.set(id, fundingMode);
      return { id, fundingMode, fingerprint: "a".repeat(64), principalPaise: "8500", enteredAmountPaise: "10000",
        feePaise: "1500", taxPaise: "0", discountPaise: "0", totalDebitPaise: "10000",
        verificationEvidenceId: "4", recipientId: "3", transferMode: "IMPS" };
    },
    async payoutQuoteFundingMode({ quoteId }) { return quotes.get(quoteId) ?? null; },
    async confirmPayoutQuote(confirmation) {
      walletConfirmations.push(confirmation);
      return { created: walletConfirmations.length === 1, transaction: { id: "7", request_id: requestId } };
    },
    async claimPayoutDispatch(id) {
      assert.equal(id, requestId);
      return { leaseToken: "fixture-lease" };
    },
    async getDmtPayoutCommand(id) { return { requestId: id }; },
    async beginPayoutSubmission() { return true; },
    async markDmtPayoutPending(_id, _lease, reference) { providerReference = reference; },
    async findPayoutForUser({ userId, payoutId }) {
      assert.equal(userId, "2");
      assert.equal(payoutId, "7");
      return { id: "7", request_id: requestId, amount_paise: "8500", total_debit_paise: "10000",
        currency: "INR", status: "PENDING", reconciliation_required: 0, provider_reference: providerReference };
    },
  };
  const dev = {
    async confirm(confirmation) {
      developmentConfirmations.push(confirmation);
      return { payoutId: "8", status: "PENDING", developmentUnfunded: true };
    },
    async readByKey() { return null; },
  };
  const app = express(); app.use(express.json());
  app.use("/api/dmt", createDmtCustomerRouter({ repository, payoutProvider,
    payoutRepositoryForMode: () => priced, developmentPayoutService: dev }));
  app.use("/api/dmt-disabled", createDmtCustomerRouter({ repository, payoutProvider,
    payoutRepositoryForMode: () => priced, developmentPayoutService: null }));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/dmt`;
  const headers = { "Content-Type": "application/json", "Idempotency-Key": "funding-choice-fixture",
    Authorization: `Bearer ${jwt.sign({ ver: 0 }, getAuthConfig().secret, { subject: "2",
      issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: "5m" })}` };
  const post = (path, body, key = "funding-choice-fixture") => fetch(base + path, { method: "POST",
    headers: { ...headers, "Idempotency-Key": key }, body: JSON.stringify(body) });
  const input = { id: "00000000-0000-4000-a000-000000000010", fingerprint: "b".repeat(64),
    recipientId: "3", beneficiaryId: "5", amount: "100.00", mode: "IMPS" };
  const walletQuote = (await (await post("/payout-quotes", { ...input, fundingMode: "WALLET" })).json()).data;
  const testQuote = (await (await post("/payout-quotes", { ...input, fundingMode: "DEVELOPMENT_TEST" })).json()).data;
  assert.equal((await (await post("/payout-quotes", input)).json()).data.fundingMode, "WALLET");
  assert.equal((await post("/payout-quotes", { ...input, fundingMode: "UNFUNDED" })).status, 400);
  assert.equal((await fetch(base.replace("/api/dmt", "/api/dmt-disabled") + "/payout-quotes", {
    method: "POST", headers, body: JSON.stringify({ ...input, fundingMode: "DEVELOPMENT_TEST" }),
  })).status, 403);
  const blockedMode = await post("/payout-quotes", { ...input, mode: "NEFT" });
  assert.equal(blockedMode.status, 503);
  assert.equal((await blockedMode.json()).code, "PAYOUT_POLICY_BLOCKED");
  const { id, fingerprint, ...terms } = input;
  const expectedReview = { terms: { ...terms, userId: "2" }, review: { id, fingerprint } };
  assert.deepEqual(reviews, [expectedReview, expectedReview, expectedReview]);
  assert.deepEqual(quoteRequests, ["WALLET", "DEVELOPMENT_TEST", "WALLET"].map(fundingMode => ({
    userId: "2", beneficiaryId: input.beneficiaryId, principalPaise: "10000", fundingMode,
  })));
  const issuePayoutQuote = priced.issuePayoutQuote;
  t.mock.method(priced, "issuePayoutQuote", async request => ({
    ...(await issuePayoutQuote(request)), feePaise: "1501",
  }), { times: 1 });
  const changed = await post("/payout-quotes", input);
  assert.equal(changed.status, 409);
  assert.deepEqual(await changed.json(), {
    success: false, message: "Payout terms changed; review again", code: "DMT_PREVIEW_CHANGED",
  });
  assert.equal(walletQuote.fundingMode, "WALLET"); assert.equal(testQuote.fundingMode, "DEVELOPMENT_TEST");
  const details = { fingerprint: "a".repeat(64), mode: "IMPS", recipientNumber: "7005081183",
    emailId: "recipient@example.test", latitude: "22.307159", longitude: "73.181221" };
  const walletBody = { ...details, quoteId: walletQuote.id };
  const developmentBody = { ...details, quoteId: testQuote.id };
  assert.equal((await post("/payout-pay", { ...walletBody, fundingMode: "DEVELOPMENT_TEST" })).status, 400);
  assert.equal((await post("/payout-pay", { ...walletBody, quoteId: input.id })).status, 404);
  const disabledConfirmation = await fetch(base.replace("/api/dmt", "/api/dmt-disabled") + "/payout-pay", {
    method: "POST", headers, body: JSON.stringify(developmentBody),
  });
  assert.equal(disabledConfirmation.status, 403);
  assert.equal((await disabledConfirmation.json()).code, "PAYOUT_POLICY_BLOCKED");

  const walletPayment = await post("/payout-pay", walletBody);
  assert.equal(walletPayment.status, 200);
  const walletReceipt = (await walletPayment.json()).data;
  assert.equal(walletReceipt.providerReference, "fixture-reference");
  const walletReplay = await post("/payout-pay", walletBody);
  assert.equal(walletReplay.status, 200);
  assert.deepEqual((await walletReplay.json()).data, walletReceipt);
  const developmentPayment = await post("/payout-pay", developmentBody, "development-choice-fixture");
  assert.equal(developmentPayment.status, 200);
  assert.equal((await developmentPayment.json()).data.developmentUnfunded, true);

  const walletConfirmation = {
    userId: "2", quoteId: walletQuote.id, fingerprint: details.fingerprint,
    idempotencyKey: "funding-choice-fixture",
    dispatchDetails: {
      mobileNumber: details.recipientNumber, emailId: details.emailId,
      latitude: details.latitude, longitude: details.longitude,
    },
  };
  assert.deepEqual(walletConfirmations, [walletConfirmation, walletConfirmation]);
  assert.deepEqual(developmentConfirmations, [{
    ...walletConfirmation, quoteId: testQuote.id, mode: "IMPS", idempotencyKey: "development-choice-fixture",
  }]);
  assert.deepEqual(submissions, [{ requestId }]);
  const replay = await (await fetch(base + "/payout-attempts/funding-choice-fixture", { headers })).json();
  assert.equal(replay.data.payoutId, "7");
});

test("funded payout receipts are readable only by their customer owner without payout execution", async t => {
  t.mock.method(authService, "getCurrentUser", async subject => ({
    role_id: subject === "1" ? 1 : 2,
  }));
  const lookups = [];
  t.mock.method(pool, "execute", async (sql, [id, owner]) => {
    assert.match(sql, /FROM payouts WHERE id = CAST\(\? AS UNSIGNED\) AND user_id = CAST\(\? AS UNSIGNED\)$/);
    lookups.push({ userId: owner, payoutId: id });
    if (id === "8") throw new Error("internal database fixture error");
    if (owner !== "2" || id !== "7") return [[]];
    return [[{ id: "7", request_id: "funded-request", amount_paise: "8500",
      total_debit_paise: "10000", currency: "INR", status: "PENDING", reconciliation_required: 0 }]];
  });
  const app = express();
  app.use("/api/dmt", createDmtCustomerRouter({ payoutProvider: null,
    developmentPayoutService: null }));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/dmt/payouts/`;
  const read = (id, subject) => fetch(base + id, subject === undefined ? {} : {
    headers: { Authorization: `Bearer ${jwt.sign({ ver: 0 }, getAuthConfig().secret, {
      subject, issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: "5m",
    })}` },
  });

  assert.equal((await read("7")).status, 401);
  assert.equal((await read("7", "1")).status, 403);
  assert.equal((await read("invalid", "2")).status, 400);
  assert.equal((await read("7", "3")).status, 404);
  const receipt = await read("7", "2");
  assert.equal(receipt.status, 200);
  assert.equal(receipt.headers.get("cache-control"), "no-store");
  assert.deepEqual((await receipt.json()).data, {
    payoutId: "7", request_id: "funded-request", amount: "85.00", totalDebit: "100.00",
    currency: "INR", status: "PENDING", reconciliation_required: false, replayed: false,
  });
  const unavailable = await read("8", "2");
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), {
    success: false, message: "Service temporarily unavailable", code: "PAYMENT_CAPABILITY_UNAVAILABLE",
  });
  assert.deepEqual(lookups, [
    { userId: "3", payoutId: "7" }, { userId: "2", payoutId: "7" }, { userId: "2", payoutId: "8" },
  ]);
});
