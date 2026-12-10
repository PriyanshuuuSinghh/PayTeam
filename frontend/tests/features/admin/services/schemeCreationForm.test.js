import assert from "node:assert/strict";
import test from "node:test";
import { createAdminQueryClient, refreshAdminQueries } from "../../../../src/features/admin/adminQueryClient.js";
import { affectsSchemeCreation, schemeReadKey } from "../../../../src/features/admin/services/schemeQueryKeys.js";
import { schemeCreationFailure, validateSchemeCreation } from "../../../../src/features/admin/services/schemeCreationForm.js";

test("normalizes form values and validates by Unicode characters", () => {
  assert.deepEqual(validateSchemeCreation(" Cafe\u0301 ", "  "), {
    fields: { name: "Café", description: null }, errors: {},
  });
  assert.deepEqual(validateSchemeCreation("𐐀".repeat(150), "a".repeat(500)).errors, {});
  assert.deepEqual(Object.keys(validateSchemeCreation("𐐀".repeat(151), "b".repeat(501)).errors), ["name", "description"]);
  assert.ok(validateSchemeCreation("  ", "").errors.name);
});

test("ambiguous failures preserve the retry intent and validation errors identify their fields", () => {
  assert.equal(schemeCreationFailure(new Error("Network error")).retry, true);
  assert.equal(schemeCreationFailure({ response: { status: 503 } }).retry, true);
  assert.deepEqual(schemeCreationFailure({
    response: { status: 409, data: { errors: [{ field: "name", message: "Duplicate name" }] } },
  }), { fields: { name: "Duplicate name" }, message: "" });
  assert.equal(schemeCreationFailure({ response: { status: 403, data: { message: "Denied" } } }).message, "Denied");
});

test("creation invalidates cached list views that can contain a new inactive scheme", async () => {
  const client = createAdminQueryClient();
  const list = schemeReadKey("?limit=10&offset=30&status=all&search=Hotel");
  const inactive = schemeReadKey("?status=inactive");
  const active = schemeReadKey("?status=active");
  const services = schemeReadKey("/2/services?limit=10");
  const assignments = ["scheme-assignment-options", 0];
  try {
    for (const key of [list, inactive, active, services, assignments]) client.setQueryData(key, { items: [] });
    await refreshAdminQueries(client, { predicate: ({ queryKey }) => affectsSchemeCreation(queryKey) });
    for (const key of [list, inactive]) assert.equal(client.getQueryState(key).isInvalidated, true);
    for (const key of [active, services, assignments]) assert.equal(client.getQueryState(key).isInvalidated, false);
  } finally {
    client.clear();
  }
});
