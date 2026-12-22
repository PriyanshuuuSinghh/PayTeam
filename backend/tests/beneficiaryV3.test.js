import test from "node:test";
import assert from "node:assert/strict";

import { beneficiaryInput } from "../src/modules/payments/payout/v3/beneficiaryInput.js";
import { beneficiaryService } from "../src/modules/payments/payout/v3/beneficiary.service.js";

const input = {
  recipientId: "1",
  beneficiaryName: "Rahul Sharma",
  accountNumber: "001234567890",
  ifscCode: "SBIN0001234",
  bankName: "State Bank of India",
  emailId: "rahul@example.com",
};

function setup() {
  let record = {
    id: "1",
    recipient_id: "1",
    bene_code: "BENE001",
    beneficiary_name: input.beneficiaryName,
    account_number: input.accountNumber,
    ifsc_code: input.ifscCode,
    bank_name: input.bankName,
    email_id: input.emailId,
    mobile_number: "9876543210",
    request_id: "REG001",
    status: "PENDING",
  };

  let createCalls = 0;
  let providerCalls = 0;

  function providerResponse(status) {
    return {
      httpStatus: 200,
      httpOk: true,
      result: {
        statuscode: "TXN",
        data: {
          beneCode: record.bene_code,
          accountNumber: record.account_number,
          ifscCode: record.ifsc_code,
          emailId: record.email_id,
          mobileNumber: record.mobile_number,
          status,
        },
      },
    };
  }

  const repository = {
    async create(payerId, data) {
      createCalls++;
      assert.equal(payerId, "33");
      assert.deepEqual(data, input);
      return { ...record };
    },

    async findById(payerId, id) {
      if (payerId !== "33" || id !== record.id) {
        return null;
      }

      return { ...record };
    },

    async updateStatus(payerId, id, expected, next) {
      if (payerId !== "33" || id !== record.id || record.status !== expected) {
        return false;
      }

      record.status = next;
      return true;
    },
  };

  const client = {
    assertConfigured() {},

    async registerBeneficiary(payload) {
      providerCalls++;

      assert.deepEqual(payload, {
        beneCode: record.bene_code,
        beneficiaryName: record.beneficiary_name,
        accountNumber: record.account_number,
        ifscCode: record.ifsc_code,
        bankName: record.bank_name,
        mobileNumber: record.mobile_number,
        emailId: record.email_id,
        requestId: record.request_id,
      });

      return providerResponse("PENDING FOR AUTH");
    },

    async enquireBeneficiary(payload) {
      providerCalls++;

      assert.deepEqual(payload, {
        beneCode: record.bene_code,
        emailId: record.email_id,
      });

      return providerResponse("ACTIVE");
    },
  };

  return {
    client,
    repository,
    service: beneficiaryService(repository, client),
    providerResponse,
    getRecord: () => ({ ...record }),
    getCreateCalls: () => createCalls,
    getProviderCalls: () => providerCalls,
  };
}

test("valid beneficiary input preserves account number", () => {
  const result = beneficiaryInput(input);

  assert.equal(result.accountNumber, "001234567890");
});

test("invalid IFSC is rejected", () => {
  assert.throws(() =>
    beneficiaryInput({
      ...input,
      ifscCode: "INVALID",
    }),
  );
});

test("customer cannot supply beneficiary status", () => {
  assert.throws(() =>
    beneficiaryInput({
      ...input,
      status: "ACTIVE",
    }),
  );
});

test("disabled provider prevents database insertion", async () => {
  const ctx = setup();

  ctx.client.assertConfigured = () => {
    throw new Error("Provider disabled");
  };

  await assert.rejects(
    ctx.service.register("33", input),
    /Beneficiary registration is currently unavailable/,
  );

  assert.equal(ctx.getCreateCalls(), 0);
  assert.equal(ctx.getProviderCalls(), 0);
});

test("successful registration remains pending", async () => {
  const ctx = setup();

  const result = await ctx.service.register("33", input);

  assert.equal(result.status, "PENDING");
  assert.equal(ctx.getCreateCalls(), 1);
  assert.equal(ctx.getProviderCalls(), 1);
});

test("registration network failure becomes UNKNOWN", async () => {
  const ctx = setup();

  ctx.client.registerBeneficiary = async () => {
    throw new Error("Network failure");
  };

  const result = await ctx.service.register("33", input);

  assert.equal(result.status, "UNKNOWN");
});

test("enquiry confirms beneficiary activation", async () => {
  const ctx = setup();

  const result = await ctx.service.enquire("33", "1");

  assert.equal(result.beneficiary.status, "ACTIVE");
  assert.equal(result.verifiedActive, true);
});

test("pending beneficiary is not verified active", async () => {
  const ctx = setup();

  ctx.client.enquireBeneficiary = async () =>
    ctx.providerResponse("PENDING FOR AUTH");

  const result = await ctx.service.enquire("33", "1");

  assert.equal(result.beneficiary.status, "PENDING");
  assert.equal(result.verifiedActive, false);
});

test("mismatched bank account prevents activation", async () => {
  const ctx = setup();

  ctx.client.enquireBeneficiary = async () => {
    const response = ctx.providerResponse("ACTIVE");

    response.result.data.accountNumber = "9999999999";

    return response;
  };

  await assert.rejects(
    ctx.service.enquire("33", "1"),
    /Beneficiary verification unsuccessful/,
  );

  assert.equal(ctx.getRecord().status, "PENDING");
});

test("another customer cannot enquire beneficiary", async () => {
  const ctx = setup();

  await assert.rejects(ctx.service.enquire("34", "1"), /Beneficiary not found/);

  assert.equal(ctx.getProviderCalls(), 0);
});

test("unknown registration can recover through enquiry", async () => {
  const ctx = setup();

  ctx.client.registerBeneficiary = async () => {
    throw new Error("Network failure");
  };

  const registration = await ctx.service.register("33", input);

  assert.equal(registration.status, "UNKNOWN");

  const enquiry = await ctx.service.enquire("33", "1");

  assert.equal(enquiry.beneficiary.status, "ACTIVE");
  assert.equal(enquiry.verifiedActive, true);
});
