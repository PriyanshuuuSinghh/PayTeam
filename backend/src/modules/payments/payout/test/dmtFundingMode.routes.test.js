import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import authService from "../../../auth/auth.service.js";
import { getAuthConfig, JWT_AUDIENCE, JWT_ISSUER } from "../../../../config/auth.js";
import { errorHandler } from "../../../../middlewares/error.middleware.js";
import { createDmtCustomerRouter } from "../dmtCustomer.routes.js";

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
  const calls = [];
  const repository = {
    async previewDmtPayout() { return { enteredAmountPaise: "10000", transferAmountPaise: "8500",
      slabChargePaise: "1500", instantChargePaise: "0", verificationEvidenceId: "4" }; },
    async findIdempotentPayout() { return { id: "7" }; },
    async findPayoutForUser() { return { id: "7", request_id: "funded-request", amount_paise: "8500",
      total_debit_paise: "10000", currency: "INR", status: "PENDING", reconciliation_required: 0 }; },
  };
  const priced = {
    async issuePayoutQuote({ fundingMode }) {
      const id = fundingMode === "WALLET" ? "00000000-0000-4000-a000-000000000001" : "00000000-0000-4000-a000-000000000002";
      quotes.set(id, fundingMode);
      return { id, fundingMode, fingerprint: "a".repeat(64), principalPaise: "8500", enteredAmountPaise: "10000",
        feePaise: "1500", taxPaise: "0", discountPaise: "0", totalDebitPaise: "10000",
        verificationEvidenceId: "4", recipientId: "3", transferMode: "IMPS" };
    },
    async payoutQuoteFundingMode({ quoteId }) { return quotes.get(quoteId) ?? null; },
    async confirmPayoutQuote() { calls.push("WALLET"); return { created: false, transaction: { id: "7" } }; },
    async findPayoutForUser() { return { id: "7", request_id: "funded-request", amount_paise: "8500",
      total_debit_paise: "10000", currency: "INR", status: "PENDING", reconciliation_required: 0 }; },
  };
  const dev = { async confirm() { calls.push("DEVELOPMENT_TEST"); return { payoutId: "8", status: "PENDING", developmentUnfunded: true }; },
    async readByKey() { return null; } };
  const app = express(); app.use(express.json());
  app.use("/api/dmt", createDmtCustomerRouter({ repository, payoutProvider: {},
    payoutRepositoryForMode: () => priced, developmentPayoutService: dev }));
  app.use("/api/dmt-disabled", createDmtCustomerRouter({ repository, payoutProvider: {},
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
  assert.equal(walletQuote.fundingMode, "WALLET"); assert.equal(testQuote.fundingMode, "DEVELOPMENT_TEST");
  const details = { fingerprint: "a".repeat(64), mode: "IMPS", recipientNumber: "7005081183",
    emailId: "recipient@example.test", latitude: "22.307159", longitude: "73.181221" };
  assert.equal((await post("/payout-pay", { ...details, quoteId: walletQuote.id })).status, 200);
  assert.equal((await post("/payout-pay", { ...details, quoteId: testQuote.id }, "development-choice-fixture")).status, 200);
  assert.deepEqual(calls, ["WALLET", "DEVELOPMENT_TEST"]);
  const replay = await (await fetch(base + "/payout-attempts/funding-choice-fixture", { headers })).json();
  assert.equal(replay.data.payoutId, "7");
});

test("funded payout receipts are readable only by their customer owner without payout execution", async t => {
  t.mock.method(authService, "getCurrentUser", async subject => ({
    role_id: subject === "1" ? 1 : 2,
  }));
  const lookups = [];
  const repository = {
    async findPayoutForUser(input) {
      lookups.push(input);
      if (input.userId !== "2" || input.payoutId !== "7") return null;
      return { id: "7", request_id: "funded-request", amount_paise: "8500",
        total_debit_paise: "10000", currency: "INR", status: "PENDING", reconciliation_required: 0 };
    },
  };
  const app = express();
  app.use("/api/dmt", createDmtCustomerRouter({ repository, payoutProvider: null,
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
  assert.deepEqual(lookups, [{ userId: "3", payoutId: "7" }, { userId: "2", payoutId: "7" }]);
});
