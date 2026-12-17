import assert from "node:assert/strict";
import test from "node:test";
import {
  schemeCreationFailure,
  validateSchemeCreation,
} from "../src/myapp/schemes/utils/schemeCreationForm.js";

test("normalizes form values and validates by Unicode characters", () => {
  assert.deepEqual(validateSchemeCreation(" Cafe\u0301 ", "  "), {
    fields: { name: "Café", description: null },
    errors: {},
  });
  assert.deepEqual(
    validateSchemeCreation("𐐀".repeat(150), "a".repeat(500)).errors,
    {},
  );
  assert.deepEqual(
    Object.keys(
      validateSchemeCreation("𐐀".repeat(151), "b".repeat(501)).errors,
    ),
    ["name", "description"],
  );
  assert.ok(validateSchemeCreation("  ", "").errors.name);
});

test("ambiguous failures preserve the retry intent and validation errors identify their fields", () => {
  assert.equal(schemeCreationFailure(new Error("Network error")).retry, true);
  assert.equal(
    schemeCreationFailure({ response: { status: 503 } }).retry,
    true,
  );
  assert.deepEqual(
    schemeCreationFailure({
      response: {
        status: 409,
        data: { errors: [{ field: "name", message: "Duplicate name" }] },
      },
    }),
    { fields: { name: "Duplicate name" }, message: "" },
  );
  assert.equal(
    schemeCreationFailure({
      response: { status: 403, data: { message: "Denied" } },
    }).message,
    "Denied",
  );
});
