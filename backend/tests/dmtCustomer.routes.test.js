import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import authService from "../src/modules/auth/auth.service.js";
import {
  getAuthConfig,
  JWT_ISSUER,
  JWT_AUDIENCE,
} from "../src/config/auth.js";
import { errorHandler } from "../src/middlewares/error.middleware.js";
import { createDmtCustomerRouter } from "../src/modules/payments/payout/dmtCustomer.routes.js";
import { createBankCatalogue, importBankCatalogue } from "../src/modules/payments/payout/beneficiaries/bankCatalogue.js";
import pool from "../src/config/db.js";
import { verifiedKycRows } from "../src/modules/kyc/productionKyc.fixture.js";
test("customer DMT routes use the authenticated payer and expose only safe operations", async (t) => {
  let missingEvidence = false;
  let schemeEnabled = true;
  t.mock.method(pool, "execute", async sql => {
    if (sql.includes("SELECT decision.reason")) return [[{ review: null }]];
    assert.match(sql, /SELECT v.verification_type/);
    const [rows] = verifiedKycRows();
    if (missingEvidence) rows[0].untrusted = 1;
    return [rows];
  });
  t.mock.method(authService, "getCurrentUser", async (id) => ({
    role_id: id === "1" ? 1 : 2,
  }));
  const calls = [];
  const preparations = [];
  const registrations = [];
  const destinationReads = [];
  const feeReads = [];
  const repository = {
    async getDmtRecipient(input) {
      if (missingEvidence) {
        assert.equal(input.userId, "2");
        assert.equal(input.readOnly, true);
        return { recipientId: "4", recipientDetails: { fullName: "private" },
          verifiedBanks: [{ id: "7", maskedAccount: "xxxx1234", accountHolderName: "private" }], otherBanks: [] };
      }
      calls.push(input);
      return { recipientId: null, verifiedBanks: [], otherBanks: [] };
    },
    async registerDmtRecipient(input) {
      registrations.push(input);
      return "4";
    },
    async addBankDestination(input) {
      calls.push(input);
      return { id: "7" };
    },
    async archiveUnknownBank(input) {
      calls.push({ archived: input });
      return { archived: true };
    },
    async canRequestDmtVerification(userId) {
      assert.equal(userId, "2");
      return true;
    },
    async getVerifiedBankDestination(input) {
      destinationReads.push(input);
      return {
        beneficiaryId: "7",
        accountNumber: "000123456789",
        accountHolderName: "Verified Holder",
        ifsc: "TEST0000123",
      };
    },
    async quoteDmtVerificationFee(input) {
      feeReads.push(input);
      return {
        chargePaise: "450",
        schemeVersionId: "12",
        feeWaived: false,
        sufficientFunds: true,
      };
    },
    async requestDmtVerification(input, options) {
      calls.push({ input, options });
      return { attemptId: "6", status: "BLOCKED" };
    },
    async decideDmtVerification(input) {
      assert.deepEqual(input, {
        userId: "2",
        beneficiaryId: "7",
        attemptId: "6",
        decision: "accept",
      });
      return { status: "VERIFIED" };
    },
    async previewDmtPayout(terms, review) {
      preparations.push({ terms, review });
      return { previewOnly: true };
    },
  };
  const app = express();
  app.use(express.json());
  const catalogue = createBankCatalogue(
    importBankCatalogue([
      { id: "004", name: "Fixture Bank", ifsc: "TEST0000123", status: 1 },
      { id: "005", name: "Unavailable Fixture", ifsc: "NA", status: 1 },
      {
        id: "006",
        name: "Punjab Fixture Bank",
        ifsc: "PUNB0000123",
        status: 1,
      },
    ]),
  );
  app.use(
    "/api/dmt",
    createDmtCustomerRouter({ serviceEnabled: async () => schemeEnabled, repository, catalogue: () => catalogue }),
  );
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}/api/dmt`;
  const request = (path, data, userId) => {
    const headers = { "Content-Type": "application/json" };
    if (userId)
      headers.Authorization = `Bearer ${jwt.sign(
        { ver: 0 },
        getAuthConfig().secret,
        {
          subject: userId,
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
          expiresIn: "5m",
        },
      )}`;
    return fetch(root + path, {
      method: data === undefined ? "GET" : "POST",
      headers,
      body: JSON.stringify(data),
    });
  };
  const lookup = { recipientNumber: "9999999999" };
  schemeEnabled = false;
  for (const [path, body] of [["/recipients/lookup", lookup], ["/payout-pay", {}],
    ["/verification-requests", {}], ["/payout-quotes", {}]]) {
    const response = await request(path, body, "2");
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "DMT_UNAVAILABLE");
  }
  assert.equal(calls.length, 0);
  assert.equal(preparations.length, 0);
  schemeEnabled = true;

  assert.equal((await request("/recipients/lookup", lookup)).status, 401);
  assert.equal((await request("/recipients/lookup", lookup, "1")).status, 403);
  assert.equal(
    (await request("/recipients/lookup", { ...lookup, userId: "9" }, "2"))
      .status,
    400,
  );
  missingEvidence = true;
  schemeEnabled = false;
  const blockedByKyc = await request("/payout-pay", {}, "2");
  assert.equal(blockedByKyc.status, 403);
  assert.equal((await blockedByKyc.json()).code, "FINANCIAL_KYC_REQUIRED");
  schemeEnabled = true;
  const restricted = await request("/recipients/lookup", lookup, "2");
  assert.equal(restricted.status, 200);
  const maskedView = (await restricted.json()).data;
  assert.equal(maskedView.capabilities.financialKycReason, "REVERIFICATION_REQUIRED");
  assert.deepEqual(maskedView.capabilities.payoutModes, []);
  assert.equal(maskedView.capabilities.verificationAvailable, false);
  assert.doesNotMatch(JSON.stringify(maskedView), /private/);
  assert.equal((await request("/recipients", lookup, "2")).status, 403);
  assert.equal((await request("/verification-requests", { beneficiaryId: "7" }, "2")).status, 403);
  assert.equal((await request("/recipients/4/banks/7/destination", undefined, "2")).status, 403);
  missingEvidence = false;
  const response = await request("/recipients/lookup", lookup, "2");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual((await response.json()).data.capabilities, {
    previewModes: ["IMPS", "NEFT", "RTGS"],
    payoutModes: [],
    verificationRequests: "RECORD_ONLY",
    verificationAvailable: true,
  });
  const quoteId = "00000000-0000-4000-a000-000000000000";
  assert.equal(
    (await request("/verification-quotes", { beneficiaryId: "7" }, "2")).status,
    404,
  );
  assert.equal(
    (
      await request(
        "/verification-requests",
        { quoteId, fingerprint: "a".repeat(64) },
        "2",
      )
    ).status,
    400,
  );
  assert.equal(
    (await request("/verification-requests", { beneficiaryId: "7" }, "2"))
      .status,
    200,
  );
  const decision = { beneficiaryId: "7", attemptId: "6", decision: "accept" };
  assert.equal(
    (await request("/verification-decisions", decision)).status,
    401,
  );
  assert.equal(
    (
      await request(
        "/verification-decisions",
        { ...decision, accountHolderName: "client supplied" },
        "2",
      )
    ).status,
    400,
  );
  const accepted = await request("/verification-decisions", decision, "2");
  assert.deepEqual((await accepted.json()).data, { status: "VERIFIED" });
  const destinationPath = "/recipients/4/banks/7/destination";
  assert.equal((await request(destinationPath)).status, 401);
  assert.equal((await request(destinationPath, undefined, "1")).status, 403);
  const destination = await request(destinationPath, undefined, "2");
  assert.equal(destination.status, 200);
  assert.equal(destination.headers.get("Cache-Control"), "no-store");
  assert.equal(
    (await destination.json()).data.accountHolderName,
    "Verified Holder",
  );
  assert.deepEqual(destinationReads, [
    { userId: "2", recipientId: "4", beneficiaryId: "7" },
  ]);
  const removed = await fetch(root + "/recipients/4/banks/7", {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${jwt.sign({ ver: 0 }, getAuthConfig().secret, {
        subject: "2",
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        expiresIn: "5m",
      })}`,
    },
  });
  assert.equal(removed.status, 200);
  assert.deepEqual(calls.at(-2), {
    archived: { userId: "2", recipientId: "4", beneficiaryId: "7" },
  });
  assert.equal((await request("/verification-fees/7")).status, 401);
  const feeResponse = await request("/verification-fees/7", undefined, "2");
  assert.equal(feeResponse.headers.get("Cache-Control"), "no-store");
  assert.deepEqual((await feeResponse.json()).data, {
    chargePaise: "450",
    schemeVersionId: "12",
    feeWaived: false,
    sufficientFunds: true,
  });
  assert.deepEqual(feeReads, [{ userId: "2", beneficiaryId: "7" }]);
  assert.equal((await request("/payouts", {}, "2")).status, 404);
  assert.equal((await request("/verification/execute", {}, "2")).status, 404);
  const terms = {
    recipientId: "4",
    beneficiaryId: "7",
    mode: "IMPS",
    amount: "100.01",
  };
  assert.equal((await request("/payout-preview", terms)).status, 401);
  assert.equal(
    (await request("/payout-preview", { ...terms, schemeId: "8" }, "2")).status,
    400,
  );
  assert.equal((await request("/payout-preview", terms, "2")).status, 200);
  for (const path of ["/payout-preview/review", "/payout-quotes"])
    assert.equal((await request(path, terms, "2")).status, 404);
  assert.equal((await request("/payout-pay", { previewId: quoteId,
    fingerprint: "a".repeat(64), mode: "IMPS", recipientNumber: "9000000000",
    emailId: "recipient@example.test", latitude: "22.307159", longitude: "73.181221",
  }, "2")).status, 503);
  assert.deepEqual(preparations, [
    { terms: { ...terms, userId: "2" }, review: undefined },
  ]);
  assert.equal((await request("/banks", undefined)).status, 401);
  assert.equal((await request("/banks", undefined, "1")).status, 403);
  const listed = await request(
    "/banks?q=FIXTURE%20BANK&limit=1",
    undefined,
    "2",
  );
  assert.equal(listed.status, 200);
  assert.deepEqual((await listed.json()).data, {
    items: [{ id: "004", name: "Fixture Bank", ifsc: "TEST0000123" }],
    total: 2,
    offset: 0,
    limit: 1,
  });
  for (const query of ["Punjab", "punjab", "PUNB0000123", "punb0000123"]) {
    const match = await request(`/banks?q=${query}`, undefined, "2");
    assert.equal(match.status, 200);
    assert.deepEqual((await match.json()).data.items, [
      { id: "006", name: "Punjab Fixture Bank", ifsc: "PUNB0000123" },
    ]);
  }
  const input = {
    recipientId: "4",
    bankId: "004",
    accountHolderName: "Fixture Holder",
    accountNumber: "000123456789",
    accountNumberConfirmation: "000123456789",
  };
  for (const bad of [
    { ifscCode: "EVIL0001234" },
    { bankName: "Different bank" },
    { bankId: "005" },
  ]) {
    assert.equal(
      (await request("/banks", { ...input, ...bad }, "2")).status,
      400,
    );
  }
  const mismatch = await request(
    "/banks",
    { ...input, accountNumberConfirmation: "123456789" },
    "2",
  );
  assert.equal(mismatch.status, 400);
  assert.equal((await mismatch.json()).code, "DMT_BANK_ACCOUNT_MISMATCH");
  const saved = await request("/banks", input, "2");
  assert.equal(saved.status, 200);
  const savedData = (await saved.json()).data;
  assert.doesNotMatch(JSON.stringify(savedData), /000123456789|Fixture Holder/);
  assert.equal(
    savedData.recipient.capabilities.verificationRequests,
    "RECORD_ONLY",
  );
  assert.deepEqual(calls, [
    { ...lookup, userId: "2" },
    {
      input: { userId: "2", beneficiaryId: "7" },
      options: { recordOnly: true },
    },
    { archived: { userId: "2", recipientId: "4", beneficiaryId: "7" } },
    { userId: "2", recipientId: "4" },
    {
      recipientId: "4",
      userId: "2",
      details: { accountNumber: "000123456789", ifscCode: "TEST0000123" },
      catalogueBank: {
        id: "004",
        name: "Fixture Bank",
        holder: "Fixture Holder",
      },
    },
    { recipientId: "4", userId: "2" },
  ]);
  const registration = {
    ...lookup,
    fullName: "Fixture Recipient",
    city: "Pune",
    dateOfBirth: "1994-03-20",
  };
  assert.equal((await request("/recipients", registration)).status, 401);
  assert.equal((await request("/recipients", registration, "1")).status, 403);
  for (const extra of [{ payerId: "3" }, { aadhaar: "not collected" }]) {
    assert.equal(
      (await request("/recipients", { ...registration, ...extra }, "2")).status,
      400,
    );
  }
  assert.equal((await request("/recipients", registration, "2")).status, 200);
  assert.deepEqual(registrations, [{ ...registration, userId: "2" }]);
  const { recipientId: _ignored, ...bankDetails } = input;
  assert.equal(
    (await request("/banks", { ...bankDetails, ...lookup }, "2")).status,
    400,
  );
});

test("live bank retry forwards the explicit choice and does not accept extra fields", async (t) => {
  t.mock.method(pool, "execute", async sql => {
    if (sql.includes("SELECT decision.reason")) return [[{ review: null }]];
    assert.match(sql, /SELECT v.verification_type/);
    return verifiedKycRows();
  });
  t.mock.method(authService, "getCurrentUser", async () => ({ role_id: 2 }));
  const calls = [];
  const repository = {
    async requestDmtVerification(input, options) {
      calls.push({ input, options });
      return { attemptId: "8", status: "QUEUED" };
    },
    async processAccountVerification(id) {
      calls.push({ process: id });
    },
    async canRequestDmtVerification() {
      return true;
    },
  };
  const app = express();
  app.use(express.json());
  app.use(
    "/api/dmt",
    createDmtCustomerRouter({ serviceEnabled: async () => true,
      repository,
      startVerification: true,
      payoutProvider: null,
    }),
  );
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const token = jwt.sign({ ver: 0 }, getAuthConfig().secret, {
    subject: "2",
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    expiresIn: "5m",
  });
  const send = (body) =>
    fetch(
      `http://127.0.0.1:${server.address().port}/api/dmt/verification-requests`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
  const request = {
    beneficiaryId: "7",
    expectedChargePaise: "450",
    expectedSchemeVersionId: "12",
    expectedFeeWaived: false,
    retryUnknown: true,
  };
  assert.equal((await send({ ...request, userId: "other" })).status, 400);
  assert.equal((await send(request)).status, 200);
  assert.deepEqual(calls, [
    { input: { ...request, userId: "2" }, options: { recordOnly: false } },
    { process: "8" },
  ]);
});
