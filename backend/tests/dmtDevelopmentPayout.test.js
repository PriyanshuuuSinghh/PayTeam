import assert from "node:assert/strict";
import test from "node:test";
import {
  createDevelopmentPayoutService,
  developmentPayoutSettings,
} from "../src/modules/payments/payout/dmtDevelopmentPayout.js";
import { encryptAccountNumber } from "../src/modules/kyc/bank-details/bankAccountEncryption.js";
import { recipientNumberFingerprint } from "../src/modules/payments/payout/recipientAccess.js";
import { payoutQuoteFingerprint } from "../src/modules/payments/payout/payoutTerms.js";
import { hashIdempotencyPayload } from "../src/modules/payments/paymentIdempotency.js";

const env = {
  APP_ENV: "development",
  NIXASOFT_DMT_PAYOUT_ENABLED: "true",
  DMT_DEV_UNFUNDED_PAYOUT_ENABLED: "true",
};

test("unfunded provider payouts require explicit development configuration and have no app budgets", () => {
  assert.equal(
    developmentPayoutSettings({
      ...env,
      DMT_DEV_UNFUNDED_PAYOUT_ENABLED: "false",
    }),
    null,
  );
  assert.deepEqual(developmentPayoutSettings(env), { enabled: true });
  assert.deepEqual(
    developmentPayoutSettings({ ...env, DMT_DEV_UNFUNDED_PAYOUT_USER_IDS: "" }),
    developmentPayoutSettings(env),
  );
  for (const bad of [
    { APP_ENV: "production" },
    { APP_ENV: "test" },
    { NODE_ENV: "production" },
    { NIXASOFT_DMT_PAYOUT_ENABLED: "false" },
  ])
    assert.throws(() => developmentPayoutSettings({ ...env, ...bad }));
});

test("development receipt stays explicitly unfunded, payer-scoped and has no wallet operations", async () => {
  const sql = [];
  const db = {
    async execute(query, parameters) {
      sql.push(query);
        assert.match(query, /WHERE id=CAST\(\? AS UNSIGNED\) AND user_id=CAST\(\? AS UNSIGNED\)/);
      assert.deepEqual(parameters, ["5", "17"]);
      return [
        [
          {
            id: "5",
            requestId: "request-5",
            principalPaise: "8500",
            feePaise: "1500",
            status: "PENDING",
            reconciliationRequired: 0,
            providerReference: null,
            utr: null,
          },
        ],
      ];
    },
  };
  const service = createDevelopmentPayoutService({
    db,
    env,
    provider: {
      initiate: async () => {
        throw new Error("must not call provider");
      },
    },
    policyForMode: () => null,
  });
  assert.deepEqual(await service.read({ userId: "17", payoutId: "5" }), {
    payoutId: "5",
    request_id: "request-5",
    amount: "85.00",
    totalDebit: "100.00",
    currency: "INR",
    status: "PENDING",
    reconciliation_required: false,
    developmentUnfunded: true,
    providerReference: null,
    utr: null,
  });
  assert.equal(sql.length, 1);
  assert.doesNotMatch(sql[0], /wallet|ledger|reservation/i);
});

test("development confirmation rejects a wallet quote before provider submission", async () => {
  const quoteId = "00000000-0000-4000-a000-000000000000";
  const snapshot = {
    fundingMode: "WALLET",
    recipientId: "4",
    transferMode: "IMPS",
    enteredAmountPaise: "10000",
    schemeId: "1",
    schemeVersionId: "2",
  };
  const fingerprint = payoutQuoteFingerprint(quoteId, snapshot);
  const statements = [];
  const connection = {
    async execute(sql) {
      statements.push(sql);
      if (/FROM users/.test(sql)) return [[{ id: "18" }]];
      if (/FROM dmt_dev_unfunded_payouts/.test(sql)) return [[]];
      if (/FROM payouts/.test(sql)) return [[]];
      if (/FROM payout_quotes/.test(sql))
        return [
          [
            {
              beneficiaryId: "7",
              schemeId: "1",
              schemeVersionId: "2",
              snapshot: JSON.stringify(snapshot),
              fingerprint,
              expired: 0,
            },
          ],
        ];
      throw new Error("Unexpected query");
    },
    async beginTransaction() {},
    async rollback() {},
    async commit() {},
    release() {},
  };
  const service = createDevelopmentPayoutService({
    db: { getConnection: async () => connection },
    env,
    provider: {
      async initiate() {
        assert.fail("wallet quote cannot reach provider");
      },
    },
    policyForMode: (mode) => ({ mode }),
  });
  await assert.rejects(
    service.confirm({
      userId: "18",
      quoteId,
      fingerprint,
      idempotencyKey: "wrong-mode-test",
      mode: "IMPS",
      dispatchDetails: {},
    }),
    { code: "PAYOUT_QUOTE_CHANGED" },
  );
  assert.ok(
    statements.every((sql) => !/wallet|ledger|reservation|INSERT/i.test(sql)),
  );
});

test("a funded DMT request key cannot be reused for a development payout", async () => {
  const statements = [];
  const connection = {
    async execute(sql) {
      statements.push(sql);
      if (/FROM users/.test(sql)) return [[{ id: "18" }]];
      if (/FROM dmt_dev_unfunded_payouts/.test(sql)) return [[]];
      if (/FROM payouts/.test(sql)) return [[{ 1: 1 }]];
      throw new Error("Unexpected query");
    },
    async beginTransaction() {},
    async rollback() {},
    async commit() {},
    release() {},
  };
  const service = createDevelopmentPayoutService({
    db: { getConnection: async () => connection },
    env,
    provider: {
      async initiate() {
        assert.fail("duplicate key cannot reach provider");
      },
    },
    policyForMode: (mode) => ({ mode }),
  });
  await assert.rejects(
    service.confirm({
      userId: "18",
      quoteId: "00000000-0000-4000-a000-000000000000",
      fingerprint: "a".repeat(64),
      idempotencyKey: "shared-request-key",
      mode: "IMPS",
      dispatchDetails: {},
    }),
    { code: "IDEMPOTENCY_KEY_REUSED" },
  );
  assert.ok(statements.every((sql) => !/INSERT/i.test(sql)));
});

test("one real-provider development submission uses the accepted bank and replays without a second call or wallet write", async () => {
  const previousKey = process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
  process.env.BANK_ACCOUNT_ENCRYPTION_KEY = Buffer.alloc(32, 13).toString(
    "base64",
  );
  try {
    const terms = {
      recipientId: "4",
      verificationEvidenceId: "8",
      transferMode: "IMPS",
      enteredAmountPaise: "13500",
      principalPaise: "12000",
      feePaise: "1500",
      totalDebitPaise: "13500",
      schemeId: "1",
      schemeVersionId: "2",
    };
    const snapshot = { ...terms, fundingMode: "DEVELOPMENT_TEST" };
    const quoteId = "00000000-0000-4000-a000-000000000000";
    const fingerprint = payoutQuoteFingerprint(quoteId, snapshot);
    const request = {
      userId: "18",
      quoteId,
      fingerprint,
      idempotencyKey: "office-test-one",
      mode: "IMPS",
      dispatchDetails: {
        mobileNumber: "7005081183",
        emailId: "test@example.com",
        latitude: "22.307159",
        longitude: "73.181221",
      },
    };
    const queries = [];
    let row;
    const execute = async (sql, args) => {
      queries.push(sql);
      if (/SELECT id FROM users/.test(sql)) {
        assert.deepEqual(args, ["18"]);
        return [[{ id: "18" }]];
      }
      if (/FROM payouts\s+WHERE user_id/.test(sql)) return [[]];
      if (/FROM payout_quotes/.test(sql))
        return [
          [
            {
              beneficiaryId: "7",
              schemeId: "1",
              schemeVersionId: "2",
              snapshot: JSON.stringify(snapshot),
              fingerprint,
              expired: 0,
            },
          ],
        ];
      if (/FROM payouts WHERE quote_id/.test(sql)) return [[]];
      if (/SELECT 1 FROM dmt_dev_unfunded_payouts WHERE quote_id/.test(sql))
        return [[]];
      if (/INSERT INTO dmt_payout_request_claims/.test(sql))
        return [{ affectedRows: 1 }];
      if (/COUNT\(\*\) AS count/.test(sql)) {
        assert.doesNotMatch(sql, /user_id/);
        assert.equal(args, undefined);
        return [[{ count: "0", amount: "0" }]];
      }
      if (/FROM dmt_saved_recipient_numbers/.test(sql))
        return [
          [
            {
              number_fingerprint: recipientNumberFingerprint(
                "18",
                "+917005081183",
              ),
            },
          ],
        ];
      if (/FROM payout_beneficiaries/.test(sql))
        return [
          [
            {
              id: "7",
              recipientId: "4",
              gateway: "PAYTEAM_LOCAL_BANK",
              verification_status: "VERIFIED",
              bank_catalogue_name: "PUNJAB NATIONAL BANK",
              bank_ifsc_code: "PUNB0244200",
              bank_account_ciphertext: encryptAccountNumber("7211000100211350"),
            },
          ],
        ];
      if (/FROM dmt_verification_acceptances/.test(sql))
        return [[{ account_holder_name: "Priyanshu Kumar Singh" }]];
      if (/INSERT INTO dmt_dev_unfunded_payouts/.test(sql)) {
        row = {
          id: "5",
          userId: "18",
          beneficiaryId: "7",
          quoteId,
          quoteFingerprint: fingerprint,
          requestId: args[4],
          payloadHash: args[6],
          principalPaise: args[7],
          feePaise: args[8],
          status: "PENDING",
          dispatchState: "READY",
          reconciliationRequired: 0,
          providerReference: null,
          utr: null,
        };
        return [{ insertId: 5, affectedRows: 1 }];
      }
      if (/UPDATE dmt_dev_unfunded_payouts SET command_ciphertext/.test(sql)) {
        row.commandCiphertext = args[0];
        return [{ affectedRows: 1 }];
      }
      if (
        /UPDATE dmt_dev_unfunded_payouts SET dispatch_state='SUBMITTING'/.test(
          sql,
        )
      ) {
        row.dispatchState = "SUBMITTING";
        return [{ affectedRows: 1 }];
      }
      if (/UPDATE dmt_dev_unfunded_payouts SET status=\?/.test(sql)) {
        row.status = args[0];
        row.dispatchState = args[1];
        row.providerReference = args[3];
        return [{ affectedRows: 1 }];
      }
      if (/INSERT INTO dmt_dev_unfunded_payout_events/.test(sql))
        return [{ affectedRows: 1 }];
      if (/FROM dmt_dev_unfunded_payouts/.test(sql)) {
        if (
          /idempotency_key=\?/.test(sql) &&
          (!row ||
            row.payloadHash !==
              hashIdempotencyPayload({
                operation: "PAYOUT",
                quoteId,
                fingerprint,
              }))
        )
          return [[]];
        return [[row].filter(Boolean)];
      }
      throw new Error(`Unrecognized test query: ${sql}`);
    };
    const connection = {
      execute,
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release() {},
    };
    const calls = [];
    const service = createDevelopmentPayoutService({
      db: { execute, getConnection: async () => connection },
      env,
      provider: {
        async initiate(command) {
          calls.push(command);
          return {
            requestId: command.requestId,
            status: "PENDING",
            providerReference: "NEXA12345",
          };
        },
      },
      policyForMode: (mode) => ({ mode }),
      currentTerms: async () => terms,
      recipientEvidence: async () => "8",
    });
    const first = await service.confirm(request);
    const replay = await service.confirm(request);
    assert.equal(first.status, "PENDING");
    assert.deepEqual(replay, first);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].accountNumber, "7211000100211350");
    assert.equal(calls[0].beneficiaryName, "Priyanshu Kumar Singh");
    assert.equal(calls[0].ifscCode, "PUNB0244200");
    assert.equal(calls[0].amount, "120.00");
    assert.equal(first.totalDebit, "135.00");
    assert.ok(row.commandCiphertext);
    assert.ok(
      queries.every(
        (query) => !/dmt_dev_unfunded_budget|INTERVAL 1 DAY/.test(query),
      ),
    );
    assert.ok(
      queries.every((query) => !/wallet|ledger|reservation/i.test(query)),
    );
  } finally {
    if (previousKey === undefined)
      delete process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.BANK_ACCOUNT_ENCRYPTION_KEY = previousKey;
  }
});

test("dashboard reconciliation finalizes once with an admin audit and rejects conflicting outcomes", async () => {
  const row = {
    id: "5",
    userId: "17",
    requestId: "00000000-0000-4000-a000-000000000001",
    principalPaise: "10000",
    feePaise: "1500",
    status: "PENDING",
    dispatchState: "WAITING",
    reconciliationRequired: 0,
    providerReference: "NEXA12345",
    utr: null,
    evidenceReference: null,
  };
  const events = [];
  const statements = [];
  const execute = async (sql, parameters) => {
    statements.push(sql);
    if (/FROM dmt_dev_unfunded_payouts WHERE request_id/.test(sql))
      return [[{ ...row }]];
    if (/UPDATE dmt_dev_unfunded_payouts SET status/.test(sql)) {
      row.status = parameters[0];
      row.dispatchState = "CLOSED";
      row.evidenceReference = parameters[1];
      row.utr = parameters[2];
      return [{ affectedRows: 1 }];
    }
    if (/INSERT INTO dmt_dev_unfunded_payout_events/.test(sql)) {
      events.push(parameters);
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected query: ${sql}`);
  };
  const connection = {
    execute,
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release() {},
  };
  const service = createDevelopmentPayoutService({
    db: { getConnection: async () => connection },
    env,
    provider: { initiate: () => assert.fail("reconciliation cannot dispatch") },
    policyForMode: () => null,
  });
  const input = {
    adminId: "1",
    requestId: row.requestId,
    amount: "100.00",
    status: "SUCCESS",
    evidenceReference: "nixasoft-dashboard-123",
    utr: "BANKUTR123",
  };
  assert.equal((await service.reconcile(input)).status, "SUCCESS");
  assert.equal((await service.reconcile(input)).status, "SUCCESS");
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], [
    "5",
    "1",
    "PENDING",
    "SUCCESS",
    "nixasoft-dashboard-123",
  ]);
  await assert.rejects(service.reconcile({ ...input, status: "FAILED" }), {
    code: "PAYOUT_OUTCOME_CONFLICT",
  });
  assert.ok(statements.every((sql) => !/wallet|ledger|reservation/i.test(sql)));
});
