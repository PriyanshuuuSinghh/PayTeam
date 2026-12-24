import "../src/modules/auth/setupEnv.js";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import {
  encryptAccountNumber,
  fingerprintPayoutBankDestination,
} from "../src/modules/kyc/bank-details/bankAccountEncryption.js";
import { createAccountVerificationWorkflow } from "../src/modules/payments/payout/beneficiaries/verification/accountVerificationWorkflow.js";
import { verificationDestinationFingerprint } from "../src/modules/payments/payout/recipients/recipientAccess.js";

const decision = { userId: "23", beneficiaryId: "7", attemptId: "8", decision: "accept" };
const verified = { status: "VERIFIED" };

function fixture(t) {
  process.env.BANK_ACCOUNT_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  t.after(() => { delete process.env.BANK_ACCOUNT_ENCRYPTION_KEY; });
  const catalogue = { id: "1", name: "Test Bank", holder: "Test Recipient" };
  const account = "000009999982";
  const bank = {
    id: "7", recipientId: "5", gateway: "PAYTEAM_LOCAL_BANK", status: "ACTIVE",
    verification_status: "NOT_VERIFIED", bank_ifsc_code: "TEST0000123",
    bank_catalogue_id: catalogue.id, bank_catalogue_name: catalogue.name,
    display_name: catalogue.holder, bank_account_ciphertext: encryptAccountNumber(account),
    provider_beneficiary_reference: fingerprintPayoutBankDestination(
      "23", "5", "TEST0000123", account, catalogue,
    ),
  };
  const source = {
    userId: "23", beneficiaryId: "7", recipientId: "5", quoteId: null,
    catalogueBankId: catalogue.id, ifscCode: bank.bank_ifsc_code,
    destinationFingerprint: verificationDestinationFingerprint(bank),
  };
  const proof = { evidenceId: null, expired: 0 };
  const wallet = { balance: "100.00" };
  const writes = [];
  // Model the transaction's wallet row lock until the decision finishes.
  let unlocked = Promise.resolve();
  async function transaction(run) {
    let release;
    try {
      return await run({ async execute(sql, args) {
        if (sql.startsWith("SELECT 1 FROM dmt_account_verification_attempts"))
          return args.join() === "8,23,7" ? [[{}]] : [[]];
        if (sql.includes("FROM user_wallets")) {
          assert.match(sql, /FOR UPDATE/);
          const previous = unlocked;
          unlocked = new Promise(resolve => { release = resolve; });
          await previous;
          return [[{ ...wallet }]];
        }
        if (sql.includes("FROM dmt_verification_jobs"))
          return [[{ state: "VERIFIED", evidenceReference: "test-proof" }]];
        if (sql.startsWith("SELECT evidence_id")) return [[{ ...proof }]];
        if (sql.startsWith("SELECT 1 AS newer")) return [[]];
        if (sql.includes("LEFT JOIN dmt_account_verification_quotes")) return [[source]];
        if (sql.includes("FROM payout_beneficiaries")) return [[{ ...bank }]];
        if (sql.includes("FROM dmt_destination_verification_evidence")) {
          assert.deepEqual(args, ["7", "23", "5", source.destinationFingerprint]);
          return [[{ id: "9" }]];
        }
        if (sql.includes("FROM dmt_verification_fee_events"))
          return [[{ amount: "400", schemeVersionId: "2", waivedDev: 0 }]];
        const table = /^(?:UPDATE|INSERT INTO) (\w+)/.exec(sql)?.[1];
        assert.ok(table, sql);
        writes.push({ table, args });
        if (table === "user_wallets") wallet.balance = args[0];
        if (sql.includes("SET evidence_id=")) proof.evidenceId = "9";
        if (table === "payout_beneficiaries") bank.verification_status = "VERIFIED";
        return [{ affectedRows: 1 }];
      } });
    } finally {
      release?.();
    }
  }
  const adapter = { submit: assert.fail, status: assert.fail };
  const workflow = execution => createAccountVerificationWorkflow({
    transaction, execution,
    requireVerificationScheme: async (_, payer) => assert.equal(payer, "23"),
  }).decideDmtVerification;
  return {
    disabled: workflow(null), enabled: workflow({ adapter, eligible: () => true }),
    writes, wallet, proof, bank,
  };
}

test("eligible payer cannot accept a pending offer with execution disabled", async t => {
  const { disabled, wallet, proof, writes } = fixture(t);
  assert.equal(await disabled({ ...decision, userId: "24" }), null);
  await assert.rejects(disabled(decision), { code: "NOT_CONFIGURED", statusCode: 503 });
  assert.equal(wallet.balance, "100.00");
  assert.equal(proof.evidenceId, null);
  assert.deepEqual(writes, []);
  assert.deepEqual(await disabled({ ...decision, decision: "decline" }), { status: "DECLINED" });
});

test("concurrent and duplicate accepts charge once and durable replay survives shutdown", async t => {
  const { enabled, disabled, wallet, proof, writes, bank } = fixture(t);
  assert.deepEqual(await Promise.all([enabled(decision), enabled(decision)]), [verified, verified]);
  assert.equal(proof.evidenceId, "9");
  proof.expired = 1;
  const count = writes.length;
  assert.deepEqual(await enabled(decision), verified);
  assert.deepEqual(await disabled(decision), verified);
  bank.bank_account_ciphertext = encryptAccountNumber("000009999983");
  await assert.rejects(disabled(decision), { code: "PAYMENT_CAPABILITY_UNAVAILABLE" });
  assert.equal(writes.length, count);
  assert.equal(wallet.balance, "96.00");
  const entries = name => writes.filter(write => write.table === name);
  assert.equal(entries("user_wallets").length, 1);
  assert.equal(entries("dmt_verification_fee_events").length, 1);
  assert.equal(entries("dmt_destination_verification_evidence").length, 1);
  assert.deepEqual(entries("wallet_ledger_entries").map(row => row.args), [
    ["23", "4.00", "100.00", "96.00", "8", "dmt-verification:8"],
  ]);
});
