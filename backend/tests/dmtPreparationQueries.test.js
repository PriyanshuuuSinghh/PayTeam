import assert from "node:assert/strict";
import test from "node:test";
import { readDmtPreparation } from "../src/modules/payments/payout/transfer/preview.repository.js";
import { createPayoutTransferRepository } from "../src/modules/payments/payout/transfer/payoutTransfer.repository.js";
import { currentPayoutTerms } from "../src/modules/payments/payout/transfer/payoutTerms.js";
import { configuredDmtPayoutPolicy } from "../src/modules/payments/payout/transfer/dmtPayoutPolicy.js";
import { hashIdempotencyPayload } from "../src/modules/payments/paymentIdempotency.js";

const input = {
  userId: "2",
  recipientId: "3",
  beneficiaryId: "4",
  amount: "100.00",
  mode: "IMPS",
};
const provider = "idto_digilocker_v1_prod_provider_trust";
const policy = configuredDmtPayoutPolicy(
  {
    NIXASOFT_DMT_PAYOUT_ENABLED: "true",
    DMT_PAYOUT_ALLOWED_MODES: "IMPS",
    DMT_PAYOUT_POLICY_REVISION: "fixture-v1",
  },
  "IMPS",
);
const previewId = "00000000-0000-4000-a000-000000000001";
const stopAfterChecks = new Error("fixture stops at the internal quote insert");
const flat = (value) => ({ type: "flat", value });
const disabled = { type: "disabled" };

function fixture() {
  const state = {
    fee: "15",
    evidence: "6",
    schemeVersion: "9",
    active: true,
    approved: true,
    used: false,
    expired: false,
  };
  const reads = [];
  let stored;
  const connection = {
    async execute(sql, args) {
      const q = sql.replace(/\s+/g, " ");
      const row = (value) => [[value]].filter(Boolean);
      if (
        q.includes("FROM users u JOIN roles r") &&
        q.includes("decision.reason")
      ) {
        reads.push("kyc");
        return state.approved
          ? row({
              review: "reviewed-v1:2:7:" + provider + ":draft-1",
              sessionProvider: provider,
              terms: "PAYTEAM_CUSTOMER_AGREEMENT",
              acceptedVersion: "draft-1",
              status: "active",
              role: "US",
              kycStatus: "approved",
              kycId: "7",
              kycReviewedAt: "2026-01-01",
            })
          : [[]];
      }
      if (q.includes("FROM users AS u")) {
        reads.push("scheme");
        return row({ userId: "2", assignedSchemeId: "8", assignedStatus: 1 });
      }
      if (q.includes("FROM payout_beneficiaries b")) {
        reads.push("beneficiary");
        assert.match(q, /FOR SHARE/);
        return state.active
          ? row({
              id: "4",
              status: "ACTIVE",
              gateway: "PAYTEAM_LOCAL_BANK",
              provider_beneficiary_reference: "bank-ref",
              display_name: "Fixture Name",
              masked_account_reference: "ending in 1234",
              verification_status: "VERIFIED",
              created_at: "2026-01-01",
              recipientId: "3",
            })
          : [[]];
      }
      if (q.includes("FROM dmt_destination_verification_evidence")) {
        reads.push("evidence");
        return state.evidence ? row({ id: state.evidence }) : [[]];
      }
      if (q.includes("FROM schemes s JOIN scheme_versions")) {
        reads.push("published");
        return row({
          id: state.schemeVersion,
          schemeId: "8",
          versionNumber: 1,
          serviceId: "11",
          serviceStatus: 1,
        });
      }
      if (q.includes("pricing.instant_charge AS instantCharge")) {
        reads.push("operators");
        return [
          [
            "DMT_ACCOUNT_VERIFY",
            "DMT_PAYOUT_1",
            "DMT_PAYOUT_2",
            "DMT_PAYOUT_3",
          ].map((code, i) => ({
            id: String(i + 12),
            code,
            approved: 1,
            charge: flat(state.fee),
            cashback: disabled,
            commission: disabled,
            instantCharge: i ? flat("1") : null,
            coinsMultiplier: "0.0000",
          })),
        ];
      }
      if (q.includes("FROM user_wallets"))
        return row({ mainbalance: "1000.00" });
      if (q.includes("FROM payouts") && q.includes("idempotency_key"))
        return [[]];
      if (q.includes("FROM dmt_dev_unfunded_payouts")) return [[]];
      if (q.includes("FROM payout_quotes WHERE confirmed_preview_id"))
        return state.used ? row({ used: 1 }) : [[]];
      if (
        q.includes("FROM payout_quotes") &&
        q.includes("snapshot, fingerprint")
      ) {
        reads.push("preview");
        return row({ ...stored, expired: Number(state.expired) });
      }
      if (q.includes("INSERT INTO payout_quotes")) {
        reads.push("internal-quote");
        const accepted = JSON.parse(args[1]);
        assert.equal(accepted.fundingMode, "WALLET");
        assert.equal(accepted.totalDebitPaise, "10000");
        assert.equal(accepted.principalPaise, "8400");
        assert.equal(accepted.feePaise, "1600");
        throw stopAfterChecks;
      }
      assert.fail("Unexpected SQL: " + q);
    },
  };
  async function prepare() {
    const context = await readDmtPreparation(connection, input);
    const fingerprint = hashIdempotencyPayload({
      id: previewId,
      snapshot: context.snapshot,
    });
    stored = {
      beneficiaryId: input.beneficiaryId,
      schemeId: context.snapshot.schemeId,
      schemeVersionId: context.snapshot.schemeVersionId,
      snapshot: context.snapshot,
      fingerprint,
    };
    reads.length = 0;
    const repo = createPayoutTransferRepository({
      db: connection,
      transaction: (work) => work(connection),
      payoutPolicy: policy,
    });
    return () =>
      repo.confirmDmtPayout({
        userId: input.userId,
        previewId,
        fingerprint,
        idempotencyKey: "fixture-confirmation",
        dispatchDetails: {},
      });
  }
  return { state, connection, reads, prepare };
}

test("DMT confirmation reads locked preparation inputs once before writing payable snapshot", async () => {
  const f = fixture();
  const confirm = await f.prepare();
  await assert.rejects(confirm(), (error) => error === stopAfterChecks);
  assert.deepEqual(f.reads, [
    "preview",
    "kyc",
    "scheme",
    "beneficiary",
    "evidence",
    "published",
    "operators",
    "internal-quote",
  ]);
});

test("DMT confirmation rejects newly invalid KYC, unavailable beneficiary, changed evidence, pricing, scheme, expiry and duplicate preview", async () => {
  for (const [change, code] of [
    [{ approved: false }, "FINANCIAL_KYC_REQUIRED"],
    [{ active: false }, "NOT_FOUND"],
    [{ evidence: null }, "DMT_BANK_UNVERIFIED"],
    [{ evidence: "99" }, "DMT_PREVIEW_CHANGED"],
    [{ fee: "16" }, "DMT_PREVIEW_CHANGED"],
    [{ schemeVersion: "10" }, "DMT_PREVIEW_CHANGED"],
    [{ expired: true }, "DMT_PREVIEW_EXPIRED"],
    [{ used: true }, "PAYOUT_QUOTE_USED"],
  ]) {
    const f = fixture();
    const confirm = await f.prepare();
    Object.assign(f.state, change);
    await assert.rejects(confirm(), { code });
    assert.ok(!f.reads.includes("internal-quote"), JSON.stringify(change));
  }
});

test("locked preparation yields identical payable snapshot to independent terms and cannot cross connection or amount", async () => {
  const f = fixture();
  const context = await readDmtPreparation(f.connection, input);
  const args = {
    userId: input.userId,
    beneficiaryId: input.beneficiaryId,
    principalPaise: "10000",
  };
  const expected = await currentPayoutTerms(f.connection, args, policy);
  f.reads.length = 0;
  assert.deepEqual(
    await currentPayoutTerms(f.connection, args, policy, context),
    expected,
  );
  assert.deepEqual(f.reads, []);
  await assert.rejects(currentPayoutTerms({}, args, policy, context), {
    code: "PAYOUT_POLICY_BLOCKED",
  });
  await assert.rejects(
    currentPayoutTerms(
      f.connection,
      { ...args, principalPaise: "10001" },
      policy,
      context,
    ),
    { code: "PAYOUT_POLICY_BLOCKED" },
  );
});
