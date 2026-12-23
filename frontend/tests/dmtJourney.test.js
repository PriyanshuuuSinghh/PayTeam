import assert from "node:assert/strict";
import test from "node:test";
import {
  bankRowAction,
  dmtBankRows,
  dmtStatusBadge,
  verificationOffer,
  verificationStatus,
} from "../src/myapp/services/payout/bank/bankVerificationRules.js";
import {
  dmtBankFieldErrors,
  payoutSubmissionBlock,
  validateDmtBankDetails,
} from "../src/myapp/services/payout/utils/dmtValidation.js";
import {
  dmtBankSaveError,
  dmtError,
} from "../src/myapp/services/payout/utils/dmtErrors.js";
import {
  dmtReviewCharges,
  formatDmtPaise,
} from "../src/myapp/services/payout/utils/dmtFormatters.js";

test("Pay explains each missing requirement and a stored previous attempt before submission", () => {
  const ready = {
    modeAvailable: true,
    previousAttempt: false,
    email: "recipient@example.com",
    location: { latitude: "22.307159", longitude: "73.181221" },
    recipientNumber: "+917005081183",
    verifiedDestination: true,
  };
  assert.equal(payoutSubmissionBlock(ready), "");
  assert.match(
    payoutSubmissionBlock({ ...ready, previousAttempt: true }),
    /earlier payout/,
  );
  assert.match(payoutSubmissionBlock({ ...ready, email: "" }), /email address/);
  assert.match(
    payoutSubmissionBlock({ ...ready, location: null }),
    /Use my location/,
  );
  assert.match(
    payoutSubmissionBlock({ ...ready, verifiedDestination: false }),
    /bank details/,
  );
  assert.match(
    payoutSubmissionBlock({ ...ready, recipientNumber: "" }),
    /mobile number/,
  );
  assert.match(
    payoutSubmissionBlock({ ...ready, modeAvailable: false }),
    /transfer mode/,
  );
});

test("verification and payout charges display exact paise independently", () => {
  assert.equal(formatDmtPaise("400"), "₹4.00");
  assert.equal(formatDmtPaise("0"), "₹0.00");
  assert.equal(formatDmtPaise("10000001"), "₹1,00,000.01");
});

test("the bank form requires a selection and preserves leading zeroes when confirming the account", () => {
  const valid = {
    bankId: "004",
    accountHolderName: "Test Holder",
    accountNumber: "000123456789",
    accountNumberConfirmation: "000123456789",
  };
  assert.equal(validateDmtBankDetails(valid), "");
  assert.match(
    validateDmtBankDetails({ ...valid, bankId: "" }),
    /Select a bank/,
  );
  assert.match(
    validateDmtBankDetails({ ...valid, accountHolderName: "123" }),
    /holder name/,
  );
  assert.match(
    validateDmtBankDetails({
      ...valid,
      accountNumberConfirmation: "123456789",
    }),
    /do not match/,
  );
  assert.deepEqual(
    dmtBankFieldErrors({ ...valid, accountNumberConfirmation: "123456789" }),
    {
      accountNumberConfirmation: "Account numbers do not match.",
    },
  );
  assert.deepEqual(dmtBankFieldErrors(valid), {});
});

test("blocked and uncertain verification do not imply a completed request", () => {
  assert.match(
    verificationStatus({ attempt: { status: "BLOCKED" } }),
    /without contacting the provider/,
  );
  assert.match(
    verificationStatus({ attempt: { status: "UNKNOWN" } }),
    /try again or remove/,
  );
  assert.match(
    verificationStatus({ status: "NOT_VERIFIED" }),
    /Verification is required/,
  );
  assert.match(
    verificationStatus({
      status: "EVIDENCE_UNAVAILABLE",
      attempt: { status: "VERIFIED" },
    }),
    /unavailable/,
  );
});

test("only a currently verified bank exposes payout preparation", () => {
  assert.equal(bankRowAction({ status: "VERIFIED" }), "Pay now");
  assert.equal(bankRowAction({ status: "NOT_VERIFIED" }), "Verify bank");
  assert.equal(
    bankRowAction({ status: "NOT_VERIFIED", attempt: { status: "BLOCKED" } }),
    "Verify bank",
  );
  for (const status of ["QUEUED", "PENDING", "SUBMITTED"]) {
    assert.equal(
      bankRowAction({ status: "NOT_VERIFIED", attempt: { status } }),
      "Check status",
    );
  }
  assert.equal(
    bankRowAction({ status: "NOT_VERIFIED", attempt: { status: "UNKNOWN" } }),
    "Verify again",
  );
  for (const status of ["FAILED", "VERIFIED", "EVIDENCE_UNAVAILABLE"]) {
    const bank = { status: "NOT_VERIFIED", attempt: { status } };
    assert.equal(bankRowAction(bank), null);
    assert.doesNotMatch(verificationStatus(bank), /^Verified$/);
  }
  assert.equal(bankRowAction({ status: "EVIDENCE_UNAVAILABLE" }), null);
  assert.equal(bankRowAction({ status: "FAILED" }), null);
  const awaiting = {
    status: "NOT_VERIFIED",
    attempt: {
      id: "91",
      status: "AWAITING_ACCEPTANCE",
      verifiedAccountHolderName: "Provider Name",
    },
  };
  assert.equal(bankRowAction(awaiting), "Review verified details");
  assert.match(verificationStatus(awaiting), /Review/);
  assert.equal(
    bankRowAction({ status: "NOT_VERIFIED", attempt: { status: "DECLINED" } }),
    null,
  );
});

test("pricing and refresh errors show allowlisted text without echoing bank details", () => {
  const error = (code) => ({
    response: { data: { code, message: "sensitive input" } },
  });
  assert.match(
    dmtError(error("ACCOUNT_VERIFICATION_QUOTE_EXPIRED")),
    /expired/,
  );
  assert.match(
    dmtError(error("ACCOUNT_VERIFICATION_QUOTE_CHANGED")),
    /pricing changed/,
  );
  assert.match(
    dmtError(error("TRANSFER_PRICING_UNAVAILABLE")),
    /pricing is unavailable/,
  );
  assert.match(dmtError(error("DMT_SCHEME_INACTIVE")), /inactive/);
  const kyc = error("FINANCIAL_KYC_REQUIRED");
  assert.match(dmtError(kyc), /approved KYC/);
  assert.match(
    dmtError(error("FINANCIAL_KYC_CONFIG_INVALID")),
    /checks are unavailable/,
  );
  kyc.response.data.errors = [{ reason: "REVERIFICATION_REQUIRED" }];
  assert.match(dmtError(kyc), /verified again/);
  assert.doesNotMatch(dmtError(kyc), /sensitive input/);
  assert.doesNotMatch(dmtError(error("UNEXPECTED")), /sensitive input/);
  assert.match(
    dmtBankSaveError(error("PAYMENT_CAPABILITY_UNAVAILABLE")),
    /Retry with the same details/,
  );
});

test("a below-minimum payout shows the bank transfer and the exact total required", () => {
  const data = {
    code: "DMT_TRANSFER_BELOW_MINIMUM",
    errors: [
      {
        transferAmountPaise: "8500",
        minimumTransferPaise: "10000",
        minimumEnteredPaise: "11500",
      },
    ],
  };
  assert.equal(
    dmtError({ response: { data } }),
    "The bank would receive ₹85.00. The provider minimum is ₹100.00. Enter at least ₹115.00 with the current fee.",
  );
  assert.match(
    dmtError({ response: { data: { ...data, errors: [] } } }),
    /Increase the total amount/,
  );
});

test("saved-bank data controls every action and status badge through confirmation", () => {
  const bank = {
    id: "7",
    ifsc: "TEST0000123",
    maskedAccount: "ending in 1234",
    status: "NOT_VERIFIED",
  };
  const afterSave = dmtBankRows({ verifiedBanks: [], otherBanks: [bank] })[0];
  assert.equal(bankRowAction(afterSave), "Verify bank");
  assert.equal(dmtStatusBadge(afterSave).label, "Unverified");
  const row = (status) =>
    dmtBankRows({
      otherBanks: [
        {
          ...bank,
          attempt: {
            id: "91",
            status,
            verifiedAccountHolderName: "Provider Name",
          },
        },
      ],
    })[0];
  assert.equal(dmtStatusBadge(row("SUBMITTED")).tone, "Pending");
  assert.equal(bankRowAction(row("UNKNOWN")), "Verify again");
  assert.equal(
    dmtStatusBadge(row("AWAITING_ACCEPTANCE")).label,
    "Awaiting confirmation",
  );
  assert.equal(bankRowAction(row("DECLINED")), null);
  assert.equal(dmtStatusBadge(row("FAILED")).tone, "Failed");
  assert.notEqual(
    bankRowAction(
      dmtBankRows({ otherBanks: [{ ...bank, status: "VERIFIED" }] })[0],
    ),
    "Pay now",
  );
  assert.equal(
    bankRowAction(dmtBankRows({ verifiedBanks: [bank] })[0]),
    "Pay now",
  );
});

test("an acceptance offer requires a provider name and exact attempt ID", () => {
  const bank = { status: "NOT_VERIFIED", accountHolderName: "Entered Name" };
  const attempt = {
    id: "91",
    status: "AWAITING_ACCEPTANCE",
    verifiedAccountHolderName: "Provider Name",
  };
  assert.equal(verificationOffer({ ...bank, attempt }), attempt);
  for (const invalid of [
    { ...attempt, id: undefined },
    { ...attempt, verifiedAccountHolderName: " " },
  ]) {
    assert.equal(bankRowAction({ ...bank, attempt: invalid }), null);
    assert.equal(
      dmtStatusBadge({ ...bank, attempt: invalid }).label,
      "Details unavailable",
    );
  }
});

test("saved-bank rows keep distinct backend IDs even when masked account endings match", () => {
  const rows = dmtBankRows({
    verifiedBanks: [
      {
        id: "101",
        bankName: "Example Bank",
        maskedAccount: "ending in 4321",
        accountHolderName: "Accepted Holder",
      },
    ],
    otherBanks: [
      {
        id: "202",
        bankName: "Example Bank",
        maskedAccount: "ending in 4321",
        accountHolderName: "Entered Holder",
        status: "NOT_VERIFIED",
      },
    ],
  });
  assert.deepEqual(
    rows.map((bank) => bank.id),
    ["101", "202"],
  );
  assert.equal(rows[0].accountHolderName, "Accepted Holder");
  assert.equal(rows[1].accountHolderName, "Entered Holder");
  assert.equal(
    rows.some((bank) => Object.hasOwn(bank, "accountNumber")),
    false,
  );
});

test("the payout review shows the gross debit, published charges and net bank transfer", () => {
  const review = {
    enteredAmountPaise: "10000",
    transferAmountPaise: "7900",
    slabChargePaise: "2100",
    accountVerificationChargePaise: "400",
  };
  assert.equal(dmtReviewCharges(review).length, 3);
  const first = dmtReviewCharges({ ...review, firstPayout: true });
  assert.equal(first.length, 3);
  assert.deepEqual(
    dmtReviewCharges({
      ...review,
      instantChargePaise: "200",
      transferAmountPaise: "7700",
    }).map((row) => row.label),
    [
      "Wallet debit (entered amount)",
      "DMT slab charge",
      "Instant charge",
      "Bank receives",
    ],
  );
  assert.equal(
    dmtReviewCharges({ enteredAmountPaise: "10000" })[1].amount,
    "Unavailable",
  );
  assert.equal(
    dmtReviewCharges({ ...review, transferAmountPaise: undefined }).at(-1)
      .amount,
    "Unavailable",
  );
  assert.equal(
    dmtReviewCharges({
      enteredAmountPaise: "50000",
      slabChargePaise: "1500",
      transferAmountPaise: "48500",
    }).at(-1).amount,
    "₹485.00",
  );
});
