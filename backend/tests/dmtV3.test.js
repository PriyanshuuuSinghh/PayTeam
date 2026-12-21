import assert from "node:assert/strict";
import test from "node:test";
import { recipientController } from "../src/modules/payments/payout/v3/recipient.controller.js";
import { recipientRepository } from "../src/modules/payments/payout/v3/recipient.repository.js";

const recipientNumber = "0123456789";
const body = { recipientNumber, fullName: "  Asha Shah  " };
const saved = { recipientId: "52", recipientNumber, fullName: "Asha Shah" };

test("reject malformed input and attempts to supply an owner", async () => {
  const api = recipientController({});
  for (const input of [null, [], {}, { ...body, userId: 3 }, { ...body, fullName: " " },
    { ...body, recipientNumber: 1234567890 }, { ...body, recipientNumber: "123456789" },
    { ...body, recipientNumber: "1234567890123456" }, { ...body, fullName: "x".repeat(256) }]) {
    await assert.rejects(api.register({ body: input }, 2), { statusCode: 400 });
  }
  for (const id of ["0", "01", "18446744073709551616", "1 OR 1"]) {
    await assert.rejects(api.read({ params: { recipientId: id } }, 2), { statusCode: 400 });
  }
});

test("retry returns original contact and conflicting name cannot overwrite it", async () => {
  const api = recipientController(recipientRepository({
    async execute(sql, args) {
      if (sql.startsWith("INSERT")) {
        assert.equal(args[0], 2);
        throw Object.assign(new Error(), { code: "ER_DUP_ENTRY" });
      }
      assert.deepEqual(args, [2, recipientNumber]);
      return [[saved]];
    },
  }));
  assert.deepEqual(await api.register({ body }, 2), { ...saved, readOnly: false });
  await assert.rejects(api.register({ body: { ...body, fullName: "Other" } }, 2), { statusCode: 409 });
});

test("discovery preserves KYC restrictions and hides missing contacts", async () => {
  const api = recipientController({ byNumber: async () => saved, byId: async () => null });
  const req = { body: { recipientNumber }, financialKycReason: "AGREEMENT_REQUIRED" };
  assert.equal((await api.lookup(req, 2)).readOnly, true);
  await assert.rejects(api.read({ params: { recipientId: "52" } }, 3), { statusCode: 404 });
});

test("database errors do not become duplicate successes", async () => {
  const failure = new Error("offline");
  const repo = recipientRepository({ execute: async () => { throw failure; } });
  await assert.rejects(repo.register(2, body), failure);
});
