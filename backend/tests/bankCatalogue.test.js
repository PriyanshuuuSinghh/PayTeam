import assert from "node:assert/strict";
import test from "node:test";
import { createBankCatalogue, importBankCatalogue } from "../src/modules/payments/payout/beneficiaries/bankCatalogue.js";

const source = [
  {
    id: "004",
    name: "Alpha Bank",
    ifsc: "TEST0000123",
    status: 1,
    created_at: "invalid",
  },
  { id: "005", name: "Alpha Bank", ifsc: "test0000123", status: "active" },
  { id: "006", name: "Other Bank", ifsc: "NA", status: 1 },
  { id: "007", name: "Inactive Bank", ifsc: "TEST0000123", status: 0 },
  { id: "008", name: "Bad IFSC", ifsc: "TEST", status: 1 },
];

test("import preserves distinct source IDs and excludes inactive, NA and malformed IFSCs", () => {
  const snapshot = importBankCatalogue(source);
  assert.deepEqual(snapshot.counts, {
    source: 5,
    selectable: 2,
    inactive: 1,
    unusableIfsc: 2,
  });
  assert.deepEqual(
    snapshot.banks,
    ["004", "005"].map((id) => ({
      id,
      name: "Alpha Bank",
      ifsc: "TEST0000123",
    })),
  );
  assert.throws(
    () => importBankCatalogue([...source, source[0]]),
    /Duplicate bank source ID/,
  );
  assert.throws(
    () => importBankCatalogue([{ ...source[0], status: "unknown" }]),
    /Invalid bank source status/,
  );
});

test("catalogue search is case-insensitive, bounded and rejects unselectable IDs", () => {
  const catalogue = createBankCatalogue(importBankCatalogue(source));
  const first = catalogue.list({ q: "aLpHa", limit: "1" });
  const second = catalogue.list({ q: "test0000123", limit: "1", offset: "1" });
  assert.equal(first.total, 2);
  assert.equal(first.items[0].id, "004");
  assert.equal(second.items[0].id, "005");
  for (const id of ["006", "007", "999"])
    assert.throws(() => catalogue.requireBank(id), {
      code: "DMT_BANK_UNAVAILABLE",
    });
  for (const query of [
    { limit: "51" },
    { q: ["alpha"] },
    { offset: "-1" },
    { q: "a".repeat(81) },
  ]) {
    assert.throws(() => catalogue.list(query), { statusCode: 400 });
  }
});
