import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdminQueryClient, refreshAdminQueries } from "../../../../src/features/admin/adminQueryClient.js";
import { affectsServiceAssignment, schemeReadKey } from "../../../../src/features/admin/services/schemeQueryKeys.js";
import { assignmentOutcomeUnknown, integrationLabel, serviceOptionsPath } from "../../../../src/features/admin/services/serviceCatalogueOptions.js";

test("service option search is scoped to a scheme and URL-encodes the term", () => {
  assert.equal(serviceOptionsPath("42", { offset: 8, search: "  A&B  " }),
    "/42/service-options?view=catalogue&limit=8&offset=8&search=A%26B");
  assert.equal(integrationLabel({ status: "unavailable" }), "Gateway unavailable");
  assert.equal(integrationLabel(null), "Gateway mapping unverified");
  assert.equal(integrationLabel({ status: "unavailable", pricingPreparationAllowed: true }), "Ready for pricing setup · checkout disabled");
  assert.equal(assignmentOutcomeUnknown(new Error("closed connection")), true);
  for (const status of [403, 404, 409]) assert.equal(assignmentOutcomeUnknown({ response: { status } }), false);
});

test("assignment refreshes the selected scheme's workspace and preserves pinned versions and unrelated caches", async () => {
  const client = createAdminQueryClient();
  const affected = ["/42/services?limit=10", "/42/services/uuid", "/42/versions", "/42/audit", "/42/service-options?search=A"];
  const preserved = ["/42/services/uuid?version=2", "/42/customers", "/2/service-options", "?limit=10"];
  try {
    for (const path of [...affected, ...preserved]) client.setQueryData(schemeReadKey(path), { items: [] });
    await refreshAdminQueries(client, { predicate: ({ queryKey }) => affectsServiceAssignment("42", queryKey) });
    for (const path of affected) assert.equal(client.getQueryState(schemeReadKey(path)).isInvalidated, true);
    for (const path of preserved) assert.equal(client.getQueryState(schemeReadKey(path)).isInvalidated, false);
  } finally {
    client.clear();
  }
});
