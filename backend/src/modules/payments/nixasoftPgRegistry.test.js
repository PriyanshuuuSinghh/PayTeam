import assert from "node:assert/strict";
import { test } from "node:test";
import { GATEWAY_CODES, createNixasoftPgRegistry } from "./nixasoftPgRegistry.js";
import { PROVIDERS } from "./nixasoftPgs.provider.js";

test("registry exposes all nine documented NixaSoft gateways", () => {
  assert.equal(GATEWAY_CODES.length, 9);
  assert.deepEqual([...GATEWAY_CODES].sort(), Object.keys(PROVIDERS).sort());
});

test("registry resolves each gateway to its own endpoint and never silently falls back", () => {
  const registry = createNixasoftPgRegistry({ env: {} });
  for (const code of GATEWAY_CODES) {
    const provider = registry.resolve(code);
    assert.equal(provider.pg, code);
    assert.ok(provider.endpoint.endsWith(`/${PROVIDERS[code].suffix}`));
  }
  assert.throws(() => registry.resolve("UNKNOWN_PG"), { code: "PAYMENT_GATEWAY_UNSUPPORTED" });
});

test("each provider remains disabled until its own environment flag is enabled", () => {
  const registry = createNixasoftPgRegistry({ env: {} });
  for (const code of GATEWAY_CODES) {
    assert.throws(() => registry.resolve(code).assertReady(), { code: "PROVIDER_DISABLED" });
  }
});
