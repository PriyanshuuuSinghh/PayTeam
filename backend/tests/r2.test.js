import { test } from "node:test";
import assert from "node:assert/strict";
import { getR2Config } from "../src/config/r2.js";

const env = {
  CLOUDFLARE_R2_ACCESS_KEY_ID: "synthetic-key",
  CLOUDFLARE_R2_SECRET_ACCESS_KEY: "synthetic-secret",
  CLOUDFLARE_R2_ENDPOINT: "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
  CLOUDFLARE_R2_BUCKET_NAME: "payteam-test",
  CLOUDFLARE_R2_KYC_APPROVED: "true",
};

test("R2 configuration fails closed until approved; synthetic diagnostics are allowed", () => {
  const pending = { ...env, CLOUDFLARE_R2_KYC_APPROVED: "false" };
  assert.throws(() => getR2Config(pending), /approval/);
  assert.equal(getR2Config(pending, { requirePrivate: false }).bucket, "payteam-test");
  assert.equal(getR2Config(env).endpoint, env.CLOUDFLARE_R2_ENDPOINT);
});

test("R2 rejects missing credentials and unsafe endpoints", () => {
  assert.throws(() => getR2Config({ ...env, CLOUDFLARE_R2_SECRET_ACCESS_KEY: "" }), /Missing R2/);
  for (const endpoint of [
    "http://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
    "https://example.com",
    env.CLOUDFLARE_R2_ENDPOINT + "/bucket",
    env.CLOUDFLARE_R2_ENDPOINT + "?key=secret",
    env.CLOUDFLARE_R2_ENDPOINT + ":1234",
  ]) {
    assert.throws(() => getR2Config({ ...env, CLOUDFLARE_R2_ENDPOINT: endpoint }), /Invalid Cloudflare/);
  }
});
