import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

test("Scheme Manager requests preserve paths, precision, cancellation and write confirmation", async (t) => {
  const fixture = "virtual:scheme-api-transport";
  const vite = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("../../../", import.meta.url)),
    server: { middlewareMode: true, watch: null, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [
      {
        name: "scheme-api-test-transport",
        enforce: "pre",
        resolveId(id) {
          if (id === fixture || id.endsWith("/api/axios"))
            return "\0" + fixture;
        },
        load(id) {
          if (id !== "\0" + fixture) return;
          return `
          export const calls = [];
          let response;
          export function respond(data) { response = data; }
          function record(method, url, body, config) {
            calls.push({ method, url, body, config });
            return Promise.resolve({ data: response });
          }
          export default {
            get: (url, config) => record("GET", url, undefined, config),
            post: (url, body, config) => record("POST", url, body, config),
            put: (url, body) => record("PUT", url, body),
            request: ({ method, url, data }) => record(method, url, data),
          };
        `;
        },
      },
    ],
  });
  t.after(() => vite.close());
  const api = await vite.ssrLoadModule("/src/myapp/schemes/schemeApi.js");
  const transport = await vite.ssrLoadModule(fixture);
  const signal = new AbortController().signal;
  const id = "18446744073709551615";
  const serviceId = "71";
  const uuid = "57d2fc7c-b97c-4f20-8d5a-8576cd6a78aa";
  const root = "/admin/schemes";
  const schemePath = root + "/" + id;
  const resourcePath = schemePath + "/services/" + uuid;
  const fields = { name: "QA Scheme", description: "Test fixture" };
  const pricing = {
    revision: "revision-1",
    rows: [
      {
        operatorId: "90",
        charge: { type: "flat", value: "1234567890.12" },
        instantCharge: null,
        coinsMultiplier: "0.0050",
      },
    ],
  };

  async function check(
    invoke,
    expected,
    envelope = { success: true, data: { items: [] } },
  ) {
    transport.respond(envelope);
    assert.deepEqual(await invoke(), envelope.data);
    const { method, url, body, config } = expected;
    assert.deepEqual(transport.calls.splice(0), [
      { method, url, body, config },
    ]);
  }

  await check(
    () =>
      api.getSchemes(
        { limit: 10, offset: 20, search: "A&B", status: "active" },
        signal,
      ),
    {
      method: "GET",
      url: root + "?limit=10&offset=20&status=active&search=A%26B",
      config: { signal },
    },
  );
  await check(
    () =>
      api.getSchemeServiceOptions(id, { search: " A&B ", offset: 8 }, signal),
    {
      method: "GET",
      url:
        schemePath +
        "/service-options?view=catalogue&limit=8&offset=8&search=A%26B",
      config: { signal },
    },
  );
  await check(() => api.getMissingSchemeServices(id, signal), {
    method: "GET",
    url: schemePath + "/services/sync",
    config: { signal },
  });
  await check(() => api.syncSchemeServices(id), {
    method: "POST",
    url: schemePath + "/services/sync",
    body: {},
  });
  await check(() => api.getSchemeService(id, uuid, "99", signal), {
    method: "GET",
    url: resourcePath + "?version=99",
    config: { signal },
  });
  await check(() => api.getSchemeAssignmentOptions(20, signal), {
    method: "GET",
    url: root + "/assignment-options",
    config: { signal, params: { offset: 20 } },
  });
  await check(() => api.getAssignmentCustomer("90", signal), {
    method: "GET",
    url: "/users/90",
    config: { signal },
  });
  await check(
    () => api.createScheme(fields, "same-key"),
    {
      method: "POST",
      url: root,
      body: fields,
      config: { headers: { "Idempotency-Key": "same-key" } },
    },
    { success: true, data: { id } },
  );
  await check(
    () => api.addSchemeService(id, serviceId),
    { method: "POST", url: schemePath + "/services", body: { serviceId } },
    { success: true, data: { serviceId, uuid } },
  );
  await check(() => api.savePricingDraft(id, uuid, pricing), {
    method: "PUT",
    url: resourcePath + "/pricing-draft",
    body: pricing,
  });
  await check(() => api.publishSchemeVersion(id, "99", "review-token"), {
    method: "POST",
    url: schemePath + "/versions/99/publish",
    body: { reviewToken: "review-token" },
  });

  transport.respond({ success: true, data: { changed: true } });
  assert.equal(await api.assignCustomerSchemes(["90"], id), 1);
  transport.respond({ success: true, data: { changedCount: 2 } });
  assert.equal(await api.assignCustomerSchemes(["90", "91"], id), 2);
  assert.deepEqual(transport.calls.splice(0), [
    {
      method: "PUT",
      url: root + "/customers/90/assignment",
      body: { schemeId: id },
      config: undefined,
    },
    {
      method: "PUT",
      url: root + "/customers/assignments",
      body: { customerIds: ["90", "91"], schemeId: id },
      config: undefined,
    },
  ]);

  transport.respond({ success: true, data: { id: 42 } });
  await assert.rejects(
    api.createScheme(fields, "same-key"),
    /could not be confirmed/,
  );
  transport.respond({ success: true, data: { serviceId: "different", uuid } });
  await assert.rejects(
    api.addSchemeService(id, serviceId),
    /could not be confirmed/,
  );
});
