import assert from "node:assert/strict";
import test from "node:test";
import { bankRowAction, dmtBankFieldErrors, dmtBankRows, dmtBankSaveError, dmtError, dmtReviewCharges, dmtStatusBadge, formatDmtPaise, validateDmtBankDetails, verificationStatus } from "./dmtJourney.js";

test("verification and payout charges display exact paise independently", () => {
  assert.equal(formatDmtPaise("400"), "₹4.00");
  assert.equal(formatDmtPaise("0"), "₹0.00");
  assert.equal(formatDmtPaise("10000001"), "₹1,00,000.01");
});

test("the bank form requires a selection and preserves leading zeroes when confirming the account", () => {
  const valid = { bankId: "004", accountHolderName: "Test Holder", accountNumber: "000123456789", accountNumberConfirmation: "000123456789" };
  assert.equal(validateDmtBankDetails(valid), "");
  assert.match(validateDmtBankDetails({ ...valid, bankId: "" }), /Select a bank/);
  assert.match(validateDmtBankDetails({ ...valid, accountHolderName: "123" }), /holder name/);
  assert.match(validateDmtBankDetails({ ...valid, accountNumberConfirmation: "123456789" }), /do not match/);
  assert.deepEqual(dmtBankFieldErrors({ ...valid, accountNumberConfirmation: "123456789" }),
    { accountNumberConfirmation: "Account numbers do not match." });
  assert.deepEqual(dmtBankFieldErrors(valid), {});
});

test("blocked and uncertain verification do not imply a completed request", () => {
  assert.match(verificationStatus({ attempt: { status: "BLOCKED" } }), /no fee was charged/);
  assert.match(verificationStatus({ attempt: { status: "UNKNOWN" } }), /cannot receive a payout/);
  assert.match(verificationStatus({ status: "NOT_VERIFIED" }), /Verification is required/);
  assert.match(verificationStatus({ status: "EVIDENCE_UNAVAILABLE", attempt: { status: "VERIFIED" } }), /unavailable/);
});

test("only a currently verified bank exposes payout preparation", () => {
  assert.equal(bankRowAction({ status: "VERIFIED" }), "Pay now");
  assert.equal(bankRowAction({ status: "NOT_VERIFIED" }), "Verify bank");
  for (const status of ["BLOCKED", "QUEUED", "PENDING", "SUBMITTED", "UNKNOWN", "FAILED", "VERIFIED"]) {
    const bank = { status: "NOT_VERIFIED", attempt: { status } };
    assert.equal(bankRowAction(bank), "Check status");
    assert.doesNotMatch(verificationStatus(bank), /^Verified$/);
  }
  assert.equal(bankRowAction({ status: "EVIDENCE_UNAVAILABLE" }), "Check status");
  assert.equal(bankRowAction({ status: "FAILED" }), null);
  const awaiting = { status: "NOT_VERIFIED", attempt: { status: "AWAITING_ACCEPTANCE" } };
  assert.equal(bankRowAction(awaiting), "Review verified details");
  assert.match(verificationStatus(awaiting), /Review/);
  assert.equal(bankRowAction({ status: "NOT_VERIFIED", attempt: { status: "DECLINED" } }), null);
});

test("pricing and refresh errors show allowlisted text without echoing bank details", () => {
  const error = code => ({ response: { data: { code, message: "sensitive input" } } });
  assert.match(dmtError(error("ACCOUNT_VERIFICATION_QUOTE_EXPIRED")), /expired/);
  assert.match(dmtError(error("ACCOUNT_VERIFICATION_QUOTE_CHANGED")), /pricing changed/);
  assert.match(dmtError(error("TRANSFER_PRICING_UNAVAILABLE")), /pricing is unavailable/);
  assert.match(dmtError(error("DMT_SCHEME_INACTIVE")), /inactive/);
  assert.doesNotMatch(dmtError(error("UNEXPECTED")), /sensitive input/);
  assert.match(dmtBankSaveError(error("PAYMENT_CAPABILITY_UNAVAILABLE")), /Retry with the same details/);
});

test("saved-bank data controls every action and status badge through confirmation", () => {
  const bank = { id: "7", ifsc: "TEST0000123", maskedAccount: "ending in 1234", status: "NOT_VERIFIED" };
  const afterSave = dmtBankRows({ verifiedBanks: [], otherBanks: [bank] })[0];
  assert.equal(bankRowAction(afterSave), "Verify bank");
  assert.equal(dmtStatusBadge(afterSave).label, "Unverified");
  const row = status => dmtBankRows({ otherBanks: [{ ...bank, attempt: { status } }] })[0];
  assert.equal(dmtStatusBadge(row("SUBMITTED")).tone, "Pending");
  assert.equal(bankRowAction(row("UNKNOWN")), "Check status");
  assert.equal(dmtStatusBadge(row("AWAITING_ACCEPTANCE")).label, "Awaiting confirmation");
  assert.equal(bankRowAction(row("DECLINED")), null);
  assert.equal(dmtStatusBadge(row("FAILED")).tone, "Failed");
  assert.notEqual(bankRowAction(dmtBankRows({ otherBanks: [{ ...bank, status: "VERIFIED" }] })[0]), "Pay now");
  assert.equal(bankRowAction(dmtBankRows({ verifiedBanks: [bank] })[0]), "Pay now");
});

test("the review renders separate charges and never fills in an absent price or a final total", () => {
  const review = { principalPaise: "10000", slabChargePaise: "2100", accountVerificationChargePaise: "400" };
  assert.equal(dmtReviewCharges(review).length, 2);
  const first = dmtReviewCharges({ ...review, firstPayout: true });
  assert.equal(first[2].amount, formatDmtPaise("400"));
  assert.match(first[2].label, /first successful payout/);
  assert.equal(dmtReviewCharges({ principalPaise: "10000" })[1].amount, "Unavailable");
});
