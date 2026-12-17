import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assignmentOutcomeUnknown,
  integrationLabel,
  serviceOptionsQuery,
} from "../src/myapp/schemes/utils/serviceCatalogueOptions.js";

test("service option search URL-encodes the term and preserves pagination", () => {
  assert.equal(
    serviceOptionsQuery({ offset: 8, search: "  A&B  " }).toString(),
    "view=catalogue&limit=8&offset=8&search=A%26B",
  );
  assert.equal(
    integrationLabel({ status: "unavailable" }),
    "Gateway unavailable",
  );
  assert.equal(integrationLabel(null), "Gateway mapping unverified");
  assert.equal(
    integrationLabel({
      status: "unavailable",
      pricingPreparationAllowed: true,
    }),
    "Ready for pricing setup · checkout disabled",
  );
  assert.equal(assignmentOutcomeUnknown(new Error("closed connection")), true);
  for (const status of [403, 404, 409])
    assert.equal(assignmentOutcomeUnknown({ response: { status } }), false);
});
