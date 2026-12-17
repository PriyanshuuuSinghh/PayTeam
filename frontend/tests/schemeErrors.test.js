import assert from "node:assert/strict";
import test from "node:test";
import { schemeManagerError } from "../src/myapp/schemes/utils/schemeErrors.js";

test("an unmounted Scheme Manager route reports the backend feature-flag cause", () => {
  const message = schemeManagerError({
    response: {
      status: 404,
      data: {
        success: false,
        message: "Route not found: GET /api/admin/schemes",
      },
    },
  });
  assert.match(message, /Route not found: GET \/api\/admin\/schemes/);
  assert.match(message, /ADMIN_SCHEME_MANAGEMENT_ENABLED/);
});

test("structured Scheme Manager errors keep the backend's specific response", () => {
  assert.equal(
    schemeManagerError({
      response: {
        status: 503,
        data: {
          code: "SCHEME_SERVICE_SCHEMA_NOT_READY",
          message: "Service temporarily unavailable",
        },
      },
    }),
    "Scheme services are unavailable until the database schema upgrade is applied.",
  );
  assert.equal(
    schemeManagerError({
      response: {
        status: 403,
        data: { code: "FORBIDDEN", message: "Admin access required" },
      },
    }),
    "Admin access required",
  );
});
