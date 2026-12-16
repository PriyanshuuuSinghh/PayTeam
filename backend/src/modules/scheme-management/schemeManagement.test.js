import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import "../auth/setupEnv.js";
import { getAuthConfig, JWT_AUDIENCE, JWT_ISSUER } from "../../config/auth.js";
import { errorHandler, notFound } from "../../middlewares/error.middleware.js";
import authModel from "../auth/auth.model.js";
import model from "./schemeManagement.model.js";
import pricingModel from "./schemePricing.model.js";
import * as service from "./schemeManagement.service.js";
import { requireDefaultScheme } from "./schemeResolution.js";
import { parsePricing } from "./schemePricing.validator.js";
import {
  parseAssignment,
  parseConfiguration,
  parseCreate,
  parseId,
  parsePagination,
  parseSchemeListQuery,
  parseUpdate,
  validateEmptyAction,
} from "./schemeManagement.validator.js";

test("scheme input validation restricts metadata and validates identifiers, pagination and draft changes", () => {
  const invalid = { statusCode: 400 };
  assert.equal(
    parseId("18446744073709551615", "scheme"),
    "18446744073709551615",
  );
  for (const value of ["0", "01", "-1", "18446744073709551616", "1 OR 1=1"]) {
    assert.throws(() => parseId(value, "scheme"), invalid);
  }
  assert.deepEqual(parsePagination({ limit: "100", offset: "0" }), {
    limit: 100,
    offset: 0,
  });
  assert.deepEqual(
    parseSchemeListQuery({
      search: " Default ",
      status: "active",
      limit: "20",
    }),
    { search: "Default", status: "active", limit: 20, offset: 0 },
  );
  assert.throws(() => parseSchemeListQuery({ status: "enabled" }), invalid);
  assert.throws(() => parsePagination({ limit: ["1", "2"] }), invalid);
  assert.throws(() => parsePagination({ offset: "100001" }), invalid);
  assert.deepEqual(parseCreate({ code: "SCHEME_1", name: " Name " }), {
    code: "SCHEME_1",
    name: "Name",
    description: null,
  });
  assert.deepEqual(parseCreate({ name: " Cafe\u0301 ", description: " " }), {
    code: undefined,
    name: "Café",
    description: null,
  });
  for (const name of ["\u200B", "Name\u0000", "𐐀".repeat(151)]) {
    assert.throws(() => parseCreate({ name }), {
      statusCode: 400,
      errors: [
        {
          field: "name",
          message:
            "Enter a scheme name of 1 to 150 characters without control characters.",
        },
      ],
    });
  }
  assert.equal(parseCreate({ name: "𐐀".repeat(150) }).name.length, 300);
  for (const body of [
    { code: "LEGACY-25", name: "Name" },
    { code: "lower", name: "Name" },
    { code: "X", name: "" },
    { code: "X", name: "Name", status: 1 },
    { code: "X", name: "Name", description: 1 },
  ]) {
    assert.throws(() => parseCreate(body), invalid);
  }
  assert.deepEqual(parseUpdate({ description: null }), { description: null });
  for (const body of [{}, { code: "NEW" }, { status: 1 }, { createdBy: "1" }]) {
    assert.throws(() => parseUpdate(body), invalid);
  }
  assert.equal(parseConfiguration({ status: 0 }), 0);
  assert.throws(() => parseConfiguration({ status: "1" }), invalid);
  assert.throws(() => validateEmptyAction({ status: "published" }), invalid);
});

test("live service status changes atomically without publishing a draft or changing pricing", async (t) => {
  const uuid = "db460b10-5c87-4f30-b492-e176f2b2c462";
  const audit = [];
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "5", status: 1 }));
  t.mock.method(model, "findServiceIdentity", async () => ({
    uuid,
    serviceId: "9",
    serviceCode: "DMT",
    catalogueStatus: 1,
  }));
  t.mock.method(model, "findLiveAvailability", async () => ({
    status: 1,
    revision: "7",
  }));
  t.mock.method(
    model,
    "setLiveAvailability",
    async (_connection, schemeId, serviceId, status, revision) => {
      assert.deepEqual(
        [schemeId, serviceId, status, revision],
        ["5", "9", 0, "7"],
      );
      return true;
    },
  );
  t.mock.method(model, "findWorkspaceVersions", () =>
    assert.fail("Status change must not touch pricing versions"),
  );
  t.mock.method(model, "appendAudit", async (_connection, event) =>
    audit.push(event),
  );
  assert.deepEqual(
    await service.setServiceAvailability(
      "5",
      uuid,
      { status: 0, revision: "7" },
      "1",
    ),
    { uuid, status: 0, revision: "8" },
  );
  assert.equal(audit[0].action, "LIVE_SERVICE_STATUS_CHANGED");
  assert.equal(audit[0].versionId, undefined);
  await assert.rejects(
    service.setServiceAvailability(
      "5",
      uuid,
      { status: 0, revision: "6" },
      "1",
    ),
    { code: "SCHEME_STATUS_STALE" },
  );
});

test("live activation requires published service pricing and a fresh revision", async (t) => {
  const uuid = "db460b10-5c87-4f30-b492-e176f2b2c462";
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "5", status: 1 }));
  t.mock.method(model, "findServiceIdentity", async () => ({
    uuid,
    serviceId: "9",
    serviceCode: "DMT",
    catalogueStatus: 1,
  }));
  t.mock.method(model, "findLiveAvailability", async () => ({
    status: 0,
    revision: "0",
  }));
  t.mock.method(model, "findWorkspaceVersions", async () => ({
    published: null,
  }));
  const update = t.mock.method(model, "setLiveAvailability", () =>
    assert.fail("Missing pricing must not activate DMT"),
  );
  await assert.rejects(
    service.setServiceAvailability(
      "5",
      uuid,
      { status: 1, revision: "0" },
      "1",
    ),
    { code: "SCHEME_PRICING_REQUIRED" },
  );
  await assert.rejects(
    service.setServiceAvailability(
      "5",
      uuid,
      { status: 1, revision: "1" },
      "1",
    ),
    { code: "SCHEME_STATUS_STALE" },
  );
  assert.equal(update.mock.callCount(), 0);
});

test("scheme creation validates the idempotency key before acquiring a connection", (t) => {
  const transaction = t.mock.method(model, "transaction", () =>
    assert.fail("Invalid fields must not reach the database"),
  );
  assert.throws(() => service.createScheme({ name: "Scheme" }, "1", "short"), {
    statusCode: 400,
    code: "SCHEME_CREATION_KEY_INVALID",
  });
  assert.throws(
    () =>
      service.createScheme(
        { name: "Scheme", code: "CLIENT_CODE" },
        "1",
        "abc12345",
      ),
    { statusCode: 400 },
  );
  assert.equal(transaction.mock.callCount(), 0);
});

test("Add Money configuration saves against a draft version and writes its before/after scheme audit event", async (t) => {
  const originalConfig = {
    enabled: true,
    effectiveFrom: "2026-11-01T00:00:00.000Z",
    effectiveTo: null,
    currency: "INR",
    roundingMode: "HALF_UP",
    gatewaySelection: "PRIORITY",
    gateways: [{ code: "PREMIUM_PG_3", eligible: true, priority: 1 }],
    rules: [],
  };
  const audit = [];
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findVersion", async () => ({
    id: "4",
    schemeId: "5",
    status: "draft",
  }));
  t.mock.method(model, "findMasterServiceByCode", async () => ({
    id: "10",
    status: 1,
  }));
  t.mock.method(model, "findPaymentGateway", async () => ({
    code: "PREMIUM_PG_3",
  }));
  t.mock.method(model, "findSchemeServiceByCode", async () => ({ status: 1 }));
  t.mock.method(model, "findAddMoneyConfiguration", async () => null);
  t.mock.method(model, "saveAddMoneyConfiguration", async () => ({
    id: "21",
    schemeVersionId: "4",
    serviceCode: "ADD_MONEY",
    revision: 1,
    enabled: 1,
    effectiveFrom: new Date(originalConfig.effectiveFrom),
    effectiveTo: null,
    currency: "INR",
    roundingMode: "HALF_UP",
    gatewaySelection: "PRIORITY",
    gateways: [
      {
        code: "PREMIUM_PG_3",
        eligible: 1,
        priority: 1,
        classification: "PREMIUM",
        providerEnabled: 0,
        callbackAuthConfirmed: 0,
        endpoint: "premium-pg-3",
      },
    ],
    rules: [],
  }));
  t.mock.method(model, "appendAudit", async (_connection, event) =>
    audit.push(event),
  );
  const saved = await service.setAddMoneyConfiguration(
    "5",
    "4",
    "ADD_MONEY",
    originalConfig,
    "1",
  );
  assert.equal(saved.revision, 1);
  assert.equal(saved.gateways[0].operationallyAvailable, false);
  assert.equal(audit[0].schemeId, "5");
  assert.equal(audit[0].versionId, "4");
  assert.equal(audit[0].actor, "1");
  assert.equal(audit[0].action, "ADD_MONEY_CONFIGURATION_UPDATED");
  assert.equal(audit[0].before, null);
  assert.equal(audit[0].after.rules.length, 0);
});

test("Add Money pricing cannot mutate a published scheme version", async (t) => {
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findVersion", async () => ({
    id: "4",
    schemeId: "5",
    status: "published",
  }));
  await assert.rejects(
    service.setAddMoneyConfiguration(
      "5",
      "4",
      "ADD_MONEY",
      {
        enabled: false,
        effectiveFrom: "2026-11-01T00:00:00.000Z",
        effectiveTo: null,
        currency: "INR",
        roundingMode: "HALF_UP",
        gatewaySelection: "PRIORITY",
        gateways: [{ code: "PREMIUM_PG_3", eligible: false, priority: 1 }],
        rules: [],
      },
      "1",
    ),
    { statusCode: 409, code: "SCHEME_VERSION_IMMUTABLE" },
  );
});

test("reviewed B2C publication rejects Add Money drafts without entering the Add Money publish workflow", async (t) => {
  const version = { id: "4", schemeId: "5", status: "draft" };
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "5" }));
  t.mock.method(model, "findVersion", async () => version);
  t.mock.method(model, "listPublicationDomains", async () => [
    { status: "draft", addMoney: 1, operatorPricing: 0 },
  ]);
  const publish = t.mock.method(model, "publishVersion", () =>
    assert.fail("Separate publication is required"),
  );
  assert.match(
    (await service.getPublicationReview("5", "4")).blocker,
    /Add Money/,
  );
  await assert.rejects(
    service.publishVersion("5", "4", "1", { reviewToken: "a".repeat(64) }),
    { statusCode: 409, code: "SCHEME_REVIEW_STALE" },
  );
  assert.equal(publish.mock.callCount(), 0);
});

test("publishing a scheme draft rejects overlapping Add Money pricing and audits a successful publication", async (t) => {
  const version = { id: "4", schemeId: "5", versionNumber: 2, status: "draft" };
  const audit = [];
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "5", status: 1 }));
  t.mock.method(model, "findVersion", async () => version);
  t.mock.method(model, "listPublicationDomains", async () => [
    { status: "draft", addMoney: 1, operatorPricing: 0 },
  ]);
  const overlap = t.mock.method(
    model,
    "findPublishedAddMoneyOverlap",
    async () => ({ serviceCode: "ADD_MONEY" }),
  );
  const publish = t.mock.method(model, "publishVersion", async () => ({
    ...version,
    status: "published",
    publishedAt: "2026-11-29T00:00:00.000Z",
  }));
  t.mock.method(model, "appendAudit", async (_connection, event) =>
    audit.push(event),
  );
  await assert.rejects(service.publishVersion("5", "4", "1"), {
    statusCode: 409,
    code: "ADD_MONEY_EFFECTIVE_DATE_CONFLICT",
  });
  assert.equal(publish.mock.callCount(), 0);
  overlap.mock.mockImplementation(async () => null);
  const published = await service.publishVersion("5", "4", "1");
  assert.equal(published.status, "published");
  assert.equal(publish.mock.callCount(), 1);
  assert.equal(audit[0].action, "SCHEME_VERSION_PUBLISHED");
  assert.equal(audit[0].schemeId, "5");
});

test("reviewed transfer pricing on an Add Money scheme keeps its effective-date publication rules", async (t) => {
  const version = { id: "4", schemeId: "5", status: "draft" };
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "5" }));
  t.mock.method(model, "findVersion", async () => version);
  t.mock.method(model, "listPublicationDomains", async () => [
    { ...version, addMoney: 1, transferPricing: 1, operatorPricing: 0 },
  ]);
  t.mock.method(model, "findLatestVersion", async () => ({
    id: "3",
    status: "published",
  }));
  t.mock.method(pricingModel, "versionConfiguration", async () => []);
  t.mock.method(pricingModel, "publicationRows", async () =>
    ["DMT_ACCOUNT_VERIFY", "DMT_PAYOUT_1", "DMT_PAYOUT_2", "DMT_PAYOUT_3"].map(
      (operatorCode) => ({
        serviceCode: "DMT",
        operatorCode,
        approved: 1,
        charge: { type: "flat", value: "1.00" },
        cashback: { type: "disabled" },
      }),
    ),
  );
  t.mock.method(model, "latestSchemeAudit", async () => ({ revision: "9" }));
  const overlap = t.mock.method(
    model,
    "findPublishedAddMoneyOverlap",
    async () => ({ serviceCode: "ADD_MONEY" }),
  );
  const publish = t.mock.method(model, "publishVersion", async () => ({
    ...version,
    status: "published",
  }));
  const audit = t.mock.method(model, "appendAudit", async () => {});
  assert.match(
    (await service.getPublicationReview("5", "4")).blocker,
    /overlap/,
  );
  overlap.mock.mockImplementation(async () => null);
  const review = await service.getPublicationReview("5", "4");
  assert.ok(review.token);
  await service.publishVersion("5", "4", "1", { reviewToken: review.token });
  assert.equal(publish.mock.callCount(), 1);
  assert.equal(
    audit.mock.calls[0].arguments[1].after.reviewToken,
    review.token,
  );
});

test("default lookup fails closed when the configured row is missing", async () => {
  const connection = {
    async execute(sql) {
      assert.match(sql, /scheme_default/);
      assert.match(sql, /FOR SHARE/);
      return [[]];
    },
  };
  await assert.rejects(requireDefaultScheme(connection), {
    statusCode: 503,
    code: "SERVICE_UNAVAILABLE",
  });
});

test("shared publication keeps operator pricing separate and rejects mixed publication history", async (t) => {
  const draft = { id: "4", status: "draft", operatorPricing: 1, addMoney: 0 };
  const published = { id: "4", status: "published" };
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "5" }));
  const findVersion = t.mock.method(model, "findVersion", async () => draft);
  const domains = t.mock.method(model, "listPublicationDomains", async () => [
    draft,
    { status: "published", addMoney: 1 },
  ]);
  const operatorPublish = t.mock.method(
    pricingModel,
    "publishVersion",
    async () => {
      findVersion.mock.mockImplementation(async () => published);
      return ["3"];
    },
  );
  const addMoneyPublish = t.mock.method(model, "publishVersion", async () =>
    assert.fail("Add Money publication is not authorized here"),
  );
  const audit = t.mock.method(model, "appendAudit", async () => {});
  const conflict = { statusCode: 409, code: "SCHEME_PUBLICATION_CONFLICT" };
  await assert.rejects(service.publishVersion("5", "4", "1"), conflict);
  domains.mock.mockImplementation(async () => [{ ...draft, addMoney: 1 }]);
  await assert.rejects(service.publishVersion("5", "4", "1"), conflict);
  domains.mock.mockImplementation(async () => [
    { ...draft, addMoney: 1, operatorPricing: 0 },
    { status: "published", operatorPricing: 1 },
  ]);
  await assert.rejects(service.publishVersion("5", "4", "1"), conflict);
  assert.equal(operatorPublish.mock.callCount(), 0);
  assert.equal(audit.mock.callCount(), 0);

  domains.mock.mockImplementation(async () => [draft]);
  t.mock.method(pricingModel, "publicationRows", async () => [
    {
      serviceId: "6",
      approved: 1,
      charge: { type: "disabled" },
      cashback: { type: "disabled" },
    },
  ]);
  t.mock.method(model, "findLatestVersion", async () => null);
  t.mock.method(pricingModel, "versionConfiguration", async () => []);
  assert.deepEqual(await service.publishVersion("5", "4", "1"), published);
  assert.equal(operatorPublish.mock.callCount(), 1);
  assert.equal(addMoneyPublish.mock.callCount(), 0);
  assert.equal(
    audit.mock.calls[0].arguments[1].action,
    "SCHEME_PRICING_PUBLISHED",
  );
});

test("operator pricing normalizes exact decimals and rejects ambiguous or incomplete rules", () => {
  const disabled = { type: "disabled" };
  assert.deepEqual(
    parsePricing({
      charge: { type: "flat", value: "1.2" },
      cashback: { type: "percentage", value: "0.125" },
    }),
    {
      charge: { type: "flat", value: "1.20" },
      cashback: { type: "percentage", value: "0.1250" },
      commission: disabled,
      instantCharge: null,
      coinsMultiplier: "0.0000",
    },
  );
  assert.deepEqual(
    parsePricing({
      charge: disabled,
      cashback: disabled,
      commission: { type: "percentage", value: "2" },
      instantCharge: { type: "flat", value: "1.25" },
      coinsMultiplier: "0.5",
    }),
    {
      charge: disabled,
      cashback: disabled,
      commission: { type: "percentage", value: "2.0000" },
      instantCharge: { type: "flat", value: "1.25" },
      coinsMultiplier: "0.5000",
    },
  );
  assert.deepEqual(
    parsePricing({
      charge: { type: "percentage", value: "1.5" },
      cashback: disabled,
      commission: { type: "disabled" },
      instantCharge: { type: "percentage", value: "0.25" },
      coinsMultiplier: "1.25",
    }),
    {
      charge: { type: "percentage", value: "1.5000" },
      cashback: disabled,
      commission: disabled,
      instantCharge: { type: "percentage", value: "0.2500" },
      coinsMultiplier: "1.2500",
    },
  );
  assert.deepEqual(
    parsePricing({
      charge: disabled,
      cashback: disabled,
      commission: { type: "disabled" },
      instantCharge: null,
    }).commission,
    disabled,
  );
  const slabs = {
    type: "slab",
    slabs: [
      { upTo: "900.01", type: "flat", value: "2" },
      { upTo: null, type: "percentage", value: "3" },
    ],
  };
  assert.equal(
    parsePricing({ charge: slabs, cashback: disabled }).charge.slabs[1].value,
    "3.0000",
  );
  for (const charge of [
    undefined,
    { type: "flat", value: 0 },
    { type: "flat", value: "-1" },
    { type: "flat", value: "1.001" },
    { type: "percentage", value: "100.0001" },
    { type: "disabled", value: "0" },
    {
      type: "slab",
      slabs: [
        { upTo: "1", type: "flat", value: "0" },
        { upTo: "1", type: "flat", value: "0" },
        slabs.slabs[1],
      ],
    },
    {
      type: "slab",
      slabs: [slabs.slabs[0], { ...slabs.slabs[1], upTo: "1000" }],
    },
  ]) {
    assert.throws(() => parsePricing({ charge, cashback: disabled }), {
      statusCode: 400,
    });
  }
  for (const commission of [
    { type: "slab", slabs: [] },
    { type: "flat", value: "-1" },
    { type: "percentage", value: "100.0001" },
    { type: "disabled", value: "0" },
  ]) {
    assert.throws(
      () =>
        parsePricing({
          charge: disabled,
          cashback: disabled,
          commission,
          instantCharge: null,
        }),
      { statusCode: 400 },
    );
  }
  for (const instantCharge of [
    { type: "slab", slabs: [] },
    { type: "flat", value: "-1" },
    { type: "percentage", value: "100.0001" },
    { type: "disabled", value: "0" },
  ]) {
    assert.throws(
      () =>
        parsePricing({
          charge: disabled,
          cashback: disabled,
          commission: disabled,
          instantCharge,
        }),
      { statusCode: 400 },
    );
  }
  for (const coinsMultiplier of [
    "-1",
    "1.00001",
    "1e2",
    1,
    "100000000000000",
  ]) {
    assert.throws(
      () =>
        parsePricing({ charge: disabled, cashback: disabled, coinsMultiplier }),
      { statusCode: 400 },
    );
  }
});

test("customer scheme assignment accepts bounded, unique decimal-string identifiers", () => {
  const invalid = { statusCode: 400 };
  assert.deepEqual(parseAssignment({ schemeId: "9" }, "2"), {
    schemeId: "9",
    customerIds: ["2"],
  });
  assert.deepEqual(
    parseAssignment({ schemeId: "9", customerIds: ["2", "4"] }),
    { schemeId: "9", customerIds: ["2", "4"] },
  );
  for (const customerIds of [
    [],
    ["2", "2"],
    [2],
    ["01"],
    ["18446744073709551616"],
    Array.from({ length: 101 }, (_, i) => String(i + 1)),
  ]) {
    assert.throws(
      () => parseAssignment({ schemeId: "9", customerIds }),
      invalid,
    );
  }
  assert.throws(() => parseAssignment({ schemeId: 9 }, "2"), invalid);
  assert.throws(
    () => parseAssignment({ schemeId: "9", administratorId: "1" }, "2"),
    invalid,
  );
});

test("scheme admin routes enforce existing authentication and the feature flag", async (t) => {
  const original = process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED;
  t.after(() => {
    if (original === undefined)
      delete process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED;
    else process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED = original;
  });
  delete process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED;
  const { default: disabled } =
    await import("../admin/admin.routes.js?schemes-disabled");
  process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED = "true";
  const { default: enabled } = await import("../admin/admin.routes.js");
  const app = express();
  app.use(express.json());
  app.use("/off/api/admin", disabled);
  app.use("/api/admin", enabled);
  app.use(notFound, errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  t.mock.method(
    authModel,
    "getAdminAccess",
    async (id) => ({ 1: "admin", 2: "active", 3: "inactive" })[id],
  );
  const db = t.mock.method(model, "transaction", async () =>
    assert.fail("Unexpected write"),
  );

  function request(
    path,
    { id, method = "GET", body, prefix = "", expiresIn = "1h" } = {},
  ) {
    const headers = { "Content-Type": "application/json" };
    if (id) {
      const token = jwt.sign({ ver: 0 }, getAuthConfig().secret, {
        subject: id,
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        expiresIn,
      });
      headers.Authorization = `Bearer ${token}`;
    }
    return fetch(
      `http://127.0.0.1:${server.address().port}${prefix}/api/admin/schemes${path}`,
      {
        method,
        headers,
        body: JSON.stringify(body),
      },
    );
  }

  const disabledResponse = await request("", { id: "1", prefix: "/off" });
  assert.equal(disabledResponse.status, 404);
  const disabledBody = await disabledResponse.json();
  assert.equal(disabledBody.success, false);
  assert.match(
    disabledBody.message,
    /Route not found: GET \/off\/api\/admin\/schemes/,
  );
  assert.equal("code" in disabledBody, false);
  for (const [method, path] of [
    ["GET", ""],
    ["POST", ""],
    ["PATCH", "/1"],
    ["GET", "/1/versions"],
    ["POST", "/1/versions"],
    ["GET", "/1/versions/1"],
    ["POST", "/1/versions/1/clone"],
    ["POST", "/1/versions/1/publish"],
    ["GET", "/1/versions/1/add-money/ADD_MONEY"],
    ["POST", "/1/services/1/pricing-preview"],
    ["PUT", "/1/versions/1/add-money/ADD_MONEY"],
    ["POST", "/customers/1/add-money-calculation"],
    ["GET", "/1/versions/1/services"],
    ["PUT", "/1/versions/1/services/1"],
    ["POST", "/1/activate"],
    ["POST", "/1/deactivate"],
    ["PUT", "/1/default"],
    ["GET", "/customers/1/resolution"],
    ["GET", "/assignment-options"],
    ["GET", "/customers/1/assignment-history"],
    ["GET", "/1/customers"],
    ["GET", "/1/audit"],
    ["GET", "/1/services"],
    ["GET", "/1/services/sync"],
    ["POST", "/1/services/sync"],
    ["PUT", "/customers/1/assignment"],
    ["PUT", "/customers/assignments"],
    ["POST", "/pricing/preview"],
    ["GET", "/1/versions/1/services/1/operators"],
    ["PUT", "/1/versions/1/services/1/operators/1/pricing"],
  ]) {
    assert.equal((await request(path, { method })).status, 401);
    assert.equal((await request(path, { method, id: "2" })).status, 403);
  }
  assert.equal((await request("", { id: "3" })).status, 401);
  assert.equal((await request("", { id: "1", expiresIn: -1 })).status, 401);
  assert.equal(
    (await request("/18446744073709551616", { id: "1" })).status,
    400,
  );
  assert.equal(
    (await request("/1", { method: "PATCH", id: "1", body: { status: 1 } }))
      .status,
    400,
  );
  assert.equal(
    (
      await request("/1/versions", {
        method: "POST",
        id: "1",
        body: { status: "published" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request("/1/versions/1/publish", {
        method: "POST",
        id: "1",
        body: { force: true },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request("/1/versions/1/publish", {
        method: "POST",
        id: "1",
        body: { unexpected: true },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request("/customers/assignments", {
        method: "PUT",
        id: "1",
        body: { schemeId: "1", customerIds: [] },
      })
    ).status,
    400,
  );
  t.mock.method(model, "findScheme", async (id) => ({ id }));
  t.mock.method(model, "findWorkspaceVersions", async () => ({
    selected: null,
    published: null,
  }));
  const services = t.mock.method(model, "listServiceIdentities", async () => {
    throw Object.assign(new Error("Private database details"), {
      code: "ER_NO_SUCH_TABLE",
      sqlMessage: "Table 'payteam_kyc.scheme_service_identities' doesn't exist",
    });
  });
  for (const id of ["1", "2"]) {
    const response = await request(`/${id}/services?limit=10&offset=0`, {
      id: "1",
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      success: false,
      message: "Service temporarily unavailable",
      code: "SCHEME_SERVICE_SCHEMA_NOT_READY",
    });
  }
  assert.equal(services.mock.callCount(), 2);
  services.mock.mockImplementation(async () => {
    throw Object.assign(new Error("Database connection failed"), {
      code: "ECONNREFUSED",
    });
  });
  const outage = await request("/1/services?limit=10&offset=0", { id: "1" });
  assert.equal(outage.status, 503);
  assert.equal((await outage.json()).code, "SERVICE_UNAVAILABLE");
  assert.equal(db.mock.callCount(), 0);
});

test("disabled Premium 3 can enable and publish independent operator rates without confirming payment modes", async (t) => {
  const previousFlag = process.env.NIXASOFT_PREMIUM_PG3_ENABLED;
  process.env.NIXASOFT_PREMIUM_PG3_ENABLED = "false";
  t.after(() => {
    if (previousFlag === undefined)
      delete process.env.NIXASOFT_PREMIUM_PG3_ENABLED;
    else process.env.NIXASOFT_PREMIUM_PG3_ENABLED = previousFlag;
  });
  const draft = { id: "4", schemeId: "5", status: "draft" };
  const published = { ...draft, status: "published" };
  const disabledRule = { type: "disabled" };
  const makePricing = (service, instant, coins) => ({
    charge: { type: "percentage", value: service },
    instantCharge: { type: "percentage", value: instant },
    commission: disabledRule,
    cashback: disabledRule,
    coinsMultiplier: coins,
  });
  const visa = makePricing("1.5000", "0.5000", "1.0000");
  const upi = makePricing("2.0000", "1.0000", "0.5000");
  const gateway = {
    code: "PREMIUM_PG_3",
    endpoint: "premium-pg-3",
    enabled: 0,
  };
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "5" }));
  const version = t.mock.method(model, "findVersion", async () => draft);
  t.mock.method(model, "findMasterService", async () => ({
    id: "6",
    code: "Diamond 4",
    status: 1,
  }));
  const gatewayLookup = t.mock.method(
    model,
    "findPaymentGateway",
    async () => gateway,
  );
  t.mock.method(model, "findLinkedService", async () => ({ status: 0 }));
  t.mock.method(model, "ensureServiceIdentity", async () => {});
  t.mock.method(model, "appendAudit", async () => {});
  const save = t.mock.method(model, "saveLinkedService", async () => ({
    status: 1,
  }));
  const list = t.mock.method(pricingModel, "listOperators", async () => [
    { code: "VISA", approved: true, pricing: visa },
    { code: "UPI", approved: true, pricing: null },
  ]);
  await assert.rejects(
    service.configureService("5", "4", "6", { status: 1 }, "1"),
    { statusCode: 409 },
  );
  assert.equal(save.mock.callCount(), 0);
  list.mock.mockImplementation(async () => [
    { code: "VISA", approved: true, pricing: visa },
    { code: "UPI", approved: true, pricing: upi },
  ]);
  gatewayLookup.mock.mockImplementation(async () => ({
    ...gateway,
    enabled: 1,
  }));
  await assert.rejects(
    service.configureService("5", "4", "6", { status: 1 }, "1"),
    { statusCode: 409, code: "SERVICE_INTEGRATION_UNAVAILABLE" },
  );
  assert.equal(save.mock.callCount(), 0);
  gatewayLookup.mock.mockImplementation(async () => gateway);
  assert.deepEqual(
    await service.configureService("5", "4", "6", { status: 1 }, "1"),
    { status: 1 },
  );
  assert.equal(save.mock.callCount(), 1);

  t.mock.method(model, "listPublicationDomains", async () => [
    { status: "draft", operatorPricing: 1, addMoney: 0 },
  ]);
  t.mock.method(model, "findLatestVersion", async () => null);
  t.mock.method(pricingModel, "versionConfiguration", async () => []);
  t.mock.method(pricingModel, "publicationRows", async () => [
    {
      serviceId: "6",
      serviceCode: "Diamond 4",
      serviceName: "Nixa Premium 3",
      operatorCode: "VISA",
      approved: 1,
      ...visa,
    },
    {
      serviceId: "6",
      serviceCode: "Diamond 4",
      serviceName: "Nixa Premium 3",
      operatorCode: "UPI",
      approved: 1,
      ...upi,
    },
  ]);
  const publish = t.mock.method(pricingModel, "publishVersion", async () => {
    version.mock.mockImplementation(async () => published);
    return [];
  });
  assert.deepEqual(await service.publishVersion("5", "4", "1"), published);
  assert.equal(publish.mock.callCount(), 1);
});

test("inactive Silver 1 is assignable for pricing with database checkout disabled even if transport is enabled", async (t) => {
  const previous = process.env.NIXASOFT_SILVER_PG_1_ENABLED;
  process.env.NIXASOFT_SILVER_PG_1_ENABLED = "true";
  t.after(() => {
    if (previous === undefined) delete process.env.NIXASOFT_SILVER_PG_1_ENABLED;
    else process.env.NIXASOFT_SILVER_PG_1_ENABLED = previous;
  });
  t.mock.method(model, "findScheme", async () => ({ id: "5" }));
  t.mock.method(model, "listEligibleServices", async () => ({
    items: [
      {
        id: "7",
        serviceCode: "Silver 1",
        catalogueStatus: 0,
        assignedUuid: null,
      },
    ],
    pagination: { total: 1 },
  }));
  const gateway = {
    code: "SILVER_PG_1",
    endpoint: "nixa-silver-1",
    enabled: 0,
  };
  const lookup = t.mock.method(model, "listPaymentGateways", async () => [
    gateway,
  ]);
  const result = await service.listEligibleServices("5", { view: "catalogue" });
  assert.equal(result.items[0].canAssign, true);
  assert.equal(result.items[0].canPrepareCatalogue, true);
  lookup.mock.mockImplementation(async () => [{ ...gateway, enabled: 1 }]);
  assert.equal(
    (await service.listEligibleServices("5", { view: "catalogue" })).items[0]
      .canAssign,
    false,
  );
});

test("every registered pay-in service can be disabled immediately without publishing a pricing version", async (t) => {
  const uuid = "db460b10-5c87-4f30-b492-e176f2b2c462";
  let code = "Silver 1";
  let status = 0;
  let revision = "0";
  const audit = [];
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "5", status: 1 }));
  t.mock.method(model, "findServiceIdentity", async () => ({
    uuid,
    serviceId: "9",
    serviceCode: code,
    catalogueStatus: 1,
  }));
  t.mock.method(model, "findLiveAvailability", async () => ({
    status,
    revision,
  }));
  t.mock.method(model, "findWorkspaceVersions", async () => ({
    published: { id: "4" },
  }));
  t.mock.method(model, "findLinkedService", async () => ({ status: 1 }));
  t.mock.method(
    model,
    "setLiveAvailability",
    async (_connection, schemeId, serviceId, next, expected) => {
      assert.deepEqual(
        [schemeId, serviceId, next, expected],
        ["5", "9", 0, "0"],
      );
      status = next;
      revision = "1";
      return true;
    },
  );
  t.mock.method(model, "appendAudit", async (_connection, event) =>
    audit.push(event),
  );
  t.mock.method(model, "saveLinkedService", () =>
    assert.fail("A live switch must not edit versioned pricing"),
  );
  for (code of ["Silver 1", "Diamond 3", "Silver 2", "Silver 5", "Diamond 4"]) {
    status = 0;
    revision = "0";
    assert.deepEqual(
      await service.setServiceAvailability(
        "5",
        uuid,
        { status: 0, revision: "0" },
        "1",
      ),
      { uuid, status: 0, revision: "1" },
    );
    assert.equal(audit.at(-1).before.status, 1);
    await assert.rejects(
      service.setServiceAvailability(
        "5",
        uuid,
        { status: 1, revision: "0" },
        "1",
      ),
      { code: "SCHEME_STATUS_STALE" },
    );
  }
});
test("pay-in activation rejects missing published pricing and unsupported services", async (t) => {
  const uuid = "db460b10-5c87-4f30-b492-e176f2b2c462";
  let serviceCode = "Silver 5";
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "5", status: 1 }));
  t.mock.method(model, "findServiceIdentity", async () => ({
    uuid,
    serviceId: "9",
    serviceCode,
    catalogueStatus: 1,
  }));
  t.mock.method(model, "findLiveAvailability", async () => ({
    status: 0,
    revision: "1",
  }));
  t.mock.method(model, "findWorkspaceVersions", async () => ({
    published: null,
  }));
  const update = t.mock.method(model, "setLiveAvailability", () =>
    assert.fail("Invalid activation must not write"),
  );
  await assert.rejects(
    service.setServiceAvailability(
      "5",
      uuid,
      { status: 1, revision: "1" },
      "1",
    ),
    { code: "SCHEME_PRICING_REQUIRED" },
  );
  serviceCode = "ADD_MONEY";
  await assert.rejects(
    service.setServiceAvailability(
      "5",
      uuid,
      { status: 1, revision: "1" },
      "1",
    ),
    { statusCode: 409 },
  );
  assert.equal(update.mock.callCount(), 0);
});

test("published and configured pay-in pricing can be activated without creating a draft", async (t) => {
  const settings = {
    APP_ENV: "test",
    NODE_ENV: "test",
    NIXASOFT_SILVER_PG_5_ENABLED: "true",
    NIXASOFT_SILVER_PG_5_API_TOKEN: "unit-test-token",
    NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.test",
    NIXASOFT_ADD_MONEY_REDIRECT_URL: "https://merchant.test/invoice",
    NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "Silver-5",
    PAYTEAM_SILVER_PG5_ROUTES_ENABLED: "true",
    PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "true",
    PAYTEAM_PG5_MIN_AMOUNT: "10",
    PAYTEAM_PG5_MAX_AMOUNT: "1000",
    PAYTEAM_PG5_T1_MIN_DELAY_HOURS: "24",
    PAYTEAM_PG5_PROVIDER_MODE_MAP: '{"synthetic-upi":"UPI"}',
    PAYTEAM_PG5_UNIFORM_OPERATOR_CODES: "",
  };
  const previous = Object.fromEntries(
    Object.keys(settings).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const uuid = "db460b10-5c87-4f30-b492-e176f2b2c462";
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "5", status: 1 }));
  t.mock.method(model, "findServiceIdentity", async () => ({
    uuid,
    serviceId: "9",
    serviceCode: "Silver 5",
    catalogueStatus: 1,
  }));
  t.mock.method(model, "findLiveAvailability", async () => ({
    status: 0,
    revision: "1",
  }));
  t.mock.method(model, "findWorkspaceVersions", async () => ({
    published: { id: "4" },
  }));
  t.mock.method(model, "findLinkedService", async () => ({ status: 1 }));
  const gateway = {
    code: "SILVER_PG_5",
    endpoint: "nixa-silver-5",
    enabled: 1,
    callbackAuthConfirmed: 1,
  };
  const lookup = t.mock.method(
    model,
    "findPaymentGateway",
    async () => gateway,
  );
  const operators = t.mock.method(pricingModel, "listOperators", async () => [
    { code: "UPI", approved: true, pricing: null },
  ]);
  const update = t.mock.method(model, "setLiveAvailability", async () => true);
  t.mock.method(model, "appendAudit", async () => {});
  t.mock.method(model, "saveLinkedService", () =>
    assert.fail("Live activation must not rewrite pricing"),
  );
  await assert.rejects(
    service.setServiceAvailability(
      "5",
      uuid,
      { status: 1, revision: "1" },
      "1",
    ),
    { statusCode: 409 },
  );
  assert.equal(update.mock.callCount(), 0);
  operators.mock.mockImplementation(async () => [
    {
      code: "UPI",
      approved: true,
      pricing: {
        charge: { type: "flat", value: "2.00" },
        cashback: { type: "disabled" },
        commission: { type: "disabled" },
        instantCharge: { type: "disabled" },
        coinsMultiplier: "0.0000",
      },
    },
  ]);
  lookup.mock.mockImplementation(async () => ({ ...gateway, enabled: 0 }));
  await assert.rejects(
    service.setServiceAvailability(
      "5",
      uuid,
      { status: 1, revision: "1" },
      "1",
    ),
    { code: "SERVICE_INTEGRATION_UNAVAILABLE" },
  );
  assert.equal(update.mock.callCount(), 0);
  lookup.mock.mockImplementation(async () => gateway);
  assert.deepEqual(
    await service.setServiceAvailability(
      "5",
      uuid,
      { status: 1, revision: "1" },
      "1",
    ),
    { uuid, status: 1, revision: "2" },
  );
  assert.equal(update.mock.callCount(), 1);
});

test("a pay-in identity missing its migration-035 availability row can be toggled safely", async (t) => {
  const uuid = "db460b10-5c87-4f30-b492-e176f2b2c462";
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "5", status: 1 }));
  t.mock.method(model, "findServiceIdentity", async () => ({
    uuid,
    serviceId: "9",
    serviceCode: "Silver 1",
    catalogueStatus: 1,
  }));
  t.mock.method(model, "findLiveAvailability", async () => null);
  t.mock.method(model, "findWorkspaceVersions", async () => ({
    published: { id: "4" },
  }));
  t.mock.method(model, "findLinkedService", async () => ({ status: 1 }));
  const init = t.mock.method(
    model,
    "initializePayinAvailability",
    async (_c, scheme, svc, status, actor) => {
      assert.deepEqual([scheme, svc, status, actor], ["5", "9", 1, "1"]);
    },
  );
  const update = t.mock.method(
    model,
    "setLiveAvailability",
    async (_c, scheme, svc, status, revision) => {
      assert.equal(init.mock.callCount(), 1);
      assert.deepEqual([scheme, svc, status, revision], ["5", "9", 0, "0"]);
      return true;
    },
  );
  t.mock.method(model, "appendAudit", async () => {});
  await assert.rejects(
    service.setServiceAvailability(
      "5",
      uuid,
      { status: 0, revision: "3" },
      "1",
    ),
    { code: "SCHEME_STATUS_STALE" },
  );
  assert.equal(init.mock.callCount(), 0);
  assert.deepEqual(
    await service.setServiceAvailability(
      "5",
      uuid,
      { status: 0, revision: "0" },
      "1",
    ),
    { uuid, status: 0, revision: "1" },
  );
  assert.equal(update.mock.callCount(), 1);
});


test("new scheme copies the current published default and initializes disabled service identities", async (t) => {
  const db = { execute: async () => [[{ id: "7" }]] };
  const draft = { id: "30", versionNumber: 1, status: "draft" };
  t.mock.method(model, "transaction", async (work) => work(db));
  t.mock.method(model, "insertScheme", async () => ({ id: "8", status: 0, name: "Custom" }));
  t.mock.method(model, "findScheme", async (id) => ({ id, status: 1 }));
  t.mock.method(model, "findLatestVersion", async (id, status) => {
    assert.deepEqual([id, status], ["7", "published"]);
    return { id: "20" };
  });
  t.mock.method(model, "listPublicationDomains", async () => [{ status: "published", addMoney: 0 }]);
  t.mock.method(model, "hasLinkedServices", async () => true);
  t.mock.method(model, "insertDraft", async () => draft);
  const services = t.mock.method(model, "initializeServices", async () => {});
  const prices = t.mock.method(pricingModel, "clonePricing", async () => {});
  t.mock.method(model, "cloneAddMoneyConfigurations", async () => {});
  const availability = t.mock.method(model, "initializeClonedAvailability", async () => 2);
  t.mock.method(model, "appendAudit", async () => {});
  const created = await service.createScheme({ name: "Custom" }, "1", "request-123");
  assert.equal(created.status, 0);
  assert.equal(created.initialVersion, draft);
  assert.deepEqual(services.mock.calls[0].arguments, [db, "30", "20"]);
  assert.deepEqual(prices.mock.calls[0].arguments, [db, "20", "30"]);
  assert.deepEqual(availability.mock.calls[0].arguments, [db, "8", "30", "1"]);
});

test("new scheme rejects an unpublished default instead of creating empty pricing", async (t) => {
  const db = { execute: async () => [[{ id: "7" }]] };
  t.mock.method(model, "transaction", async (work) => work(db));
  t.mock.method(model, "insertScheme", async () => ({ id: "8", status: 0 }));
  t.mock.method(model, "findScheme", async () => ({ id: "7", status: 1 }));
  t.mock.method(model, "findLatestVersion", async () => null);
  t.mock.method(model, "appendAudit", async () => {});
  const draft = t.mock.method(model, "insertDraft", () => assert.fail("No source version"));
  await assert.rejects(service.createScheme({ name: "Custom" }, "1", "request-123"), { code: "SCHEME_TEMPLATE_REQUIRED" });
  assert.equal(draft.mock.callCount(), 0);
});


test("new custom schemes cannot manually add services or create empty drafts", async (t) => {
  const db = {};
  t.mock.method(model, "transaction", async (work) => work(db));
  t.mock.method(model, "findScheme", async () => ({ id: "8", isDefault: 0 }));
  t.mock.method(model, "createdFromTemplate", async () => true);
  const insert = t.mock.method(model, "insertDraft", () => assert.fail("Manual draft forbidden"));
  const add = t.mock.method(model, "ensureServiceIdentity", () => assert.fail("Manual service forbidden"));
  await assert.rejects(service.addSchemeService("8", { serviceId: "9" }, "1"), { code: "SCHEME_TEMPLATE_CATALOGUE_LOCKED" });
  await assert.rejects(service.createDraft("8", "1", {}), { code: "SCHEME_TEMPLATE_CATALOGUE_LOCKED" });
  assert.equal(insert.mock.callCount(), 0);
  assert.equal(add.mock.callCount(), 0);
});


test("standard pay-in workspace only exposes the five supported methods and rejects obsolete operator writes", async (t) => {
  const uuid = "db460b10-5c87-4f30-b492-e176f2b2c462";
  const draft = { id: "4", versionNumber: 1, status: "draft" };
  const standard = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];
  const operators = [...standard, "CFG_CREDIT", "CFG_DEBIT", "CFG_BANK"].map((code, index) => ({
    id: String(index + 1), code, name: code, approved: index >= 5,
    configurable: true, pricing: null,
  }));
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "8", isDefault: 1 }));
  t.mock.method(model, "findVersion", async () => draft);
  t.mock.method(model, "findServiceIdentity", async () => ({
    uuid, serviceId: "9", serviceCode: "Diamond 3", catalogueStatus: 1,
  }));
  t.mock.method(model, "findWorkspaceVersions", async () => ({ selected: draft, published: null }));
  t.mock.method(model, "listLinkedServiceStatuses", async () => [{ versionId: "4", status: 0 }]);
  t.mock.method(model, "findPaymentGateway", async () => null);
  t.mock.method(model, "latestSchemeAudit", async () => ({ revision: "1" }));
  t.mock.method(pricingModel, "listOperators", async () => operators);
  t.mock.method(pricingModel, "findOperator", async () => ({
    serviceCode: "Diamond 3", code: "CFG_CREDIT", approved: 1,
  }));
  const write = t.mock.method(pricingModel, "savePricing", () => assert.fail("Obsolete price must not be written"));
  const workspace = await service.getSchemeService("8", uuid);
  assert.deepEqual(workspace.operators.map((operator) => operator.code), standard);
  assert.equal(workspace.standardPayin, true);
  assert.deepEqual(workspace.pendingOperatorCodes, standard);
  assert.equal(workspace.pendingOperatorTransition, true);
  const pricing = { charge: { type: "flat", value: "2.00" }, cashback: { type: "disabled" }, instantCharge: null, coinsMultiplier: "0" };
  await assert.rejects(service.savePricingWorkspace("8", uuid, {
    revision: workspace.revision, rows: [{ operatorId: "6", ...pricing }],
  }, "1"), { code: "SCHEME_WORKSPACE_STALE" });
  await assert.rejects(service.configurePricing("8", "4", "9", "6", pricing, "1"), { code: "SCHEME_OPERATOR_UNSUPPORTED" });
  assert.equal(write.mock.callCount(), 0);
  // Historical versions are not rewritten or stripped of their original records.
  const historical = await service.getSchemeService("8", uuid, "4");
  assert.deepEqual(historical.operators.map((operator) => operator.code), operators.map((operator) => operator.code));
});


test("scheme sync copies only missing services into an existing draft without activating them", async (t) => {
  const db = { execute: async () => [[{ id: "1" }]] };
  const draft = { id: "12", versionNumber: 2, status: "draft" };
  const published = { id: "11", versionNumber: 1, status: "published" };
  const source = { id: "20", status: "published" };
  const serviceRow = { serviceId: "9", serviceCode: "DMT", name: "DMT" };
  const imported = [];
  t.mock.method(model, "transaction", async (work) => work(db));
  t.mock.method(model, "findScheme", async (id) => ({ id, status: 1 }));
  t.mock.method(model, "findLatestVersion", async () => source);
  t.mock.method(model, "findWorkspaceVersions", async () => ({ selected: draft, published }));
  t.mock.method(model, "listPublicationDomains", async (_db, id) =>
    id === "1" ? [{ status: "published", addMoney: 0 }] :
      [{ status: "published", addMoney: 0 }, { status: "draft", addMoney: 0 }],
  );
  t.mock.method(model, "listMissingTemplateServices", async (_db, id, version) => {
    assert.deepEqual([id, version], ["8", "20"]);
    return imported.length ? [] : [serviceRow];
  });
  t.mock.method(model, "insertDraft", () => assert.fail("Reuse existing draft"));
  t.mock.method(model, "ensureServiceIdentity", async (_db, id, serviceId) => {
    assert.deepEqual([id, serviceId], ["8", "9"]);
    return { serviceId, uuid: "new-identity" };
  });
  t.mock.method(model, "findLinkedService", async () => null);
  t.mock.method(model, "saveLinkedService", async (_db, id, serviceId, status, exists) => {
    assert.deepEqual([id, serviceId, status, exists], ["12", "9", 0, false]);
  });
  t.mock.method(model, "appendAudit", async (_db, event) => {
    assert.equal(event.action, "SCHEME_SERVICE_SYNCED");
  });
  t.mock.method(model, "setLiveAvailability", () => assert.fail("Never activate imported services"));
  t.mock.method(pricingModel, "clonePricing", async (_db, from, to, serviceId) => {
    assert.deepEqual([from, to, serviceId], ["20", "12", "9"]);
    imported.push(serviceId);
  });
  assert.deepEqual(await service.synchronizeServices("8", {}), { services: [serviceRow], draftId: "12" });
  assert.deepEqual(imported, []);
  assert.deepEqual(await service.synchronizeServices("8", {}, "1"), { services: [serviceRow], draftId: "12" });
  assert.deepEqual(await service.synchronizeServices("8", {}, "1"), { services: [], draftId: "12" });
  assert.deepEqual(imported, ["9"]);
  assert.deepEqual(await service.synchronizeServices("1", {}, "1"), { services: [], draftId: null });
  assert.throws(() => service.synchronizeServices("8", { status: 1 }, "1"), { statusCode: 400 });
});

test("sync rejects ambiguous legacy pricing before changing a scheme", async (t) => {
  const db = { execute: async () => [[{ id: "1" }]] };
  t.mock.method(model, "transaction", async (work) => work(db));
  t.mock.method(model, "findScheme", async (id) => ({ id, status: 1 }));
  t.mock.method(model, "findLatestVersion", async () => ({ id: "20", status: "published" }));
  t.mock.method(model, "findWorkspaceVersions", async () => ({ selected: null, published: null }));
  t.mock.method(model, "listPublicationDomains", async (_db, id) =>
    id === "1" ? [{ status: "published", addMoney: 1 }] : [],
  );
  t.mock.method(model, "listMissingTemplateServices", () => assert.fail("No writes or imports"));
  await assert.rejects(service.synchronizeServices("8", {}, "1"), { code: "SCHEME_TEMPLATE_UNSUPPORTED" });
});


test("sync creates a draft from the target publication before copying missing default prices", async (t) => {
  const db = { execute: async () => [[{ id: "1" }]] };
  const published = { id: "11", versionNumber: 1, status: "published" };
  const draft = { id: "12", versionNumber: 2, status: "draft" };
  t.mock.method(model, "transaction", async (work) => work(db));
  t.mock.method(model, "findScheme", async (id) => ({ id, status: 1 }));
  t.mock.method(model, "findLatestVersion", async () => ({ id: "20", status: "published" }));
  t.mock.method(model, "findWorkspaceVersions", async () => ({ selected: null, published }));
  t.mock.method(model, "listPublicationDomains", async () => [{ status: "published", addMoney: 0 }]);
  t.mock.method(model, "listMissingTemplateServices", async () => [{ serviceId: "9", serviceCode: "DMT" }]);
  t.mock.method(model, "insertDraft", async () => draft);
  const initialize = t.mock.method(model, "initializeServices", async () => {});
  const prices = t.mock.method(pricingModel, "clonePricing", async () => {});
  t.mock.method(model, "cloneAddMoneyConfigurations", async () => {});
  t.mock.method(model, "appendAudit", async () => {});
  t.mock.method(model, "ensureServiceIdentity", async () => ({ serviceId: "9", uuid: "new-identity" }));
  t.mock.method(model, "findLinkedService", async () => null);
  t.mock.method(model, "saveLinkedService", async () => {});
  assert.equal((await service.synchronizeServices("8", {}, "1")).draftId, "12");
  assert.deepEqual(initialize.mock.calls[0].arguments, [db, "12", "11"]);
  assert.deepEqual(prices.mock.calls.map((call) => call.arguments), [
    [db, "11", "12"],
    [db, "20", "12", "9"],
  ]);
});

test("template synchronization uses scoped inserts and excludes existing identities and links", async () => {
  const calls = [];
  const connection = { execute: async (sql, params) => { calls.push({ sql, params }); return [[]]; } };
  await model.listMissingTemplateServices(connection, "8", "20");
  assert.match(calls[0].sql, /service.status=1/);
  assert.match(calls[0].sql, /scheme_operator_pricing/);
  assert.match(calls[0].sql, /NOT EXISTS[\s\S]*scheme_service_identities/);
  assert.match(calls[0].sql, /NOT EXISTS[\s\S]*scheme_versions/);
  assert.deepEqual(calls[0].params.slice(-2), ["8", "8"]);
  assert.equal(calls[0].params[0], "20");
  await pricingModel.clonePricing(connection, "20", "12", "9");
  assert.match(calls[1].sql, /INSERT INTO scheme_operator_pricing/);
  assert.match(calls[1].sql, /AND p.service_id =/);
  assert.doesNotMatch(calls[1].sql, /ON DUPLICATE KEY UPDATE|REPLACE INTO/);
  assert.deepEqual(calls[1].params, ["12", "20", "9"]);
});


test("publication review accepts obsolete commission on a disabled service and leaves storage unchanged until publication", async (t) => {
  const draft = { id: "4", schemeId: "5", status: "draft" };
  const legacy = {
    serviceId: "9", serviceName: "Silver 5", operatorId: "3",
    operatorName: "VISA", status: 0, charge: { type: "flat", value: "1.00" },
    cashback: { type: "disabled" }, commission: { type: "percentage", value: "0.0000" },
    instantCharge: null, coinsMultiplier: "1.0000",
  };
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "5" }));
  t.mock.method(model, "findVersion", async () => draft);
  t.mock.method(model, "listPublicationDomains", async () => [{ status: "draft", addMoney: 0 }]);
  t.mock.method(model, "findLatestVersion", async () => null);
  t.mock.method(model, "hasLinkedServices", async () => true);
  t.mock.method(model, "latestSchemeAudit", async () => ({ revision: "9" }));
  t.mock.method(pricingModel, "versionConfiguration", async (_db, id) => id ? [legacy] : []);
  t.mock.method(pricingModel, "publicationRows", async () => []);
  const publish = t.mock.method(pricingModel, "publishVersion", () => assert.fail("Review must not write"));
  const review = await service.getPublicationReview("5", "4");
  assert.ok(review.token);
  assert.equal(review.changes[0].changes.find((row) => row.operatorId).to.commission.type, "disabled");
  assert.equal(legacy.commission.type, "percentage");
  assert.equal(publish.mock.callCount(), 0);
});

test("pricing clone and publication clear legacy commission only in the destination draft", async () => {
  const calls = [];
  const connection = { execute: async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes("SELECT id FROM scheme_versions")) return [[{ id: "4" }]];
    return sql.includes("SELECT CAST(id AS CHAR)") ? [[{ id: "3" }]] : [{ affectedRows: 1 }];
  } };
  await pricingModel.clonePricing(connection, "20", "4", "9");
  assert.match(calls[0].sql, /JSON_OBJECT\('type', 'disabled'\)/);
  assert.deepEqual(calls[0].params, ["4", "20", "9"]);
  assert.deepEqual(await pricingModel.publishVersion(connection, "5", "4", "1"), ["3"]);
  assert.match(calls[1].sql, /status = 'draft' FOR UPDATE/);
  assert.deepEqual(calls[1].params, ["5", "4"]);
  assert.match(calls[2].sql, /WHERE scheme_version_id =/);
  assert.deepEqual(calls[2].params, ["4"]);
});


test("manual operator creation is not exposed by the scheme service or pricing model", () => {
  assert.equal(service.addSchemeServiceOperator, undefined);
  assert.equal(pricingModel.ensureConfigurationOperator, undefined);
  assert.equal(pricingModel.approvePg5Mapping, undefined);
});
