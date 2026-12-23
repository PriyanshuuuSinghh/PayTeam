import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assignmentOutcomeUnknown,
  integrationLabel,
  serviceAvailabilityLabel,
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

test("availability separates scheme permission, registration and provider configuration", () => {
  const item = {
    catalogueStatus: "1", publishedStatus: 1, liveStatus: 1,
    integration: { gatewayCode: "SILVER_PG_5", status: "unavailable", reason: "routes_disabled" },
  };
  assert.equal(serviceAvailabilityLabel(item, true), "Pay-in routes disabled");
  assert.equal(serviceAvailabilityLabel({ ...item, liveStatus: 0 }, true), "Disabled in this scheme");
  assert.equal(serviceAvailabilityLabel(item, false), "Scheme inactive");
  item.serviceCode = "BBPS";
  item.integration = { fetchStatus: "configured", paymentConfigured: false };
  assert.match(serviceAvailabilityLabel(item, true), /Bill fetch configured · Payments disabled/);
  assert.equal(serviceAvailabilityLabel({ ...item, catalogueStatus: 0 }, true), "Catalogue inactive. Scheme permission alone cannot enable checkout.");
});
