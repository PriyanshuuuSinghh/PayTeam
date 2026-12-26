import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import helmet from "helmet";
import { frontendHandler } from "../src/frontend.js";
import { getAppConfig } from "../src/config/env.js";

test("host port overrides local configuration and rejects invalid values", () => {
  assert.equal(getAppConfig({}).port, 3000);
  assert.equal(getAppConfig({ APP_PORT: "3200" }).port, 3200);
  assert.equal(getAppConfig({ PORT: "10000", APP_PORT: "3200" }).port, 10000);
  assert.throws(() => getAppConfig({ PORT: "65536" }), /PORT/);
});

test("serve browser routes and files without swallowing API errors", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "payteam-ui-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => frontendHandler(root), /index.html/);
  writeFileSync(path.join(root, "index.html"), "shell");
  writeFileSync(path.join(root, "app.js"), "asset");
  mkdirSync(path.join(root, "assets"));
  mkdirSync(path.join(root, ".vite"));
  writeFileSync(path.join(root, "assets", "app-AbCd1234.js"), "hashed asset");
  writeFileSync(path.join(root, "assets", "public-AbCd1234.js"), "unversioned asset");
  writeFileSync(path.join(root, ".vite", "manifest.json"), JSON.stringify({
    "src/main.jsx": { file: "assets/app-AbCd1234.js", isEntry: true },
  }));
  const app = express();
  app.use(helmet());
  app.get("/api/health", (_req, res) => res.json({ success: true }));
  app.use(frontendHandler(root));
  app.use((_req, res) => res.status(404).json({ success: false }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (url, accept = "text/html", method = "GET") =>
    fetch("http://127.0.0.1:" + server.address().port + url, {
      headers: { accept },
      method,
    });
  const defaults = (await request("/api/health")).headers.get(
    "content-security-policy",
  );
  assert.equal(
    (await request("/app.js")).headers.get("content-security-policy"),
    defaults,
  );
  assert.doesNotMatch(defaults, /wasm-unsafe-eval|blob:/);
  for (const url of ["/", "/index.html", "/admin/users", "/kyc?step=2"]) {
    const response = await request(url);
    const policy = response.headers.get("content-security-policy").split(";");
    assert.ok(policy.includes("script-src 'self' 'wasm-unsafe-eval'"));
    assert.ok(policy.includes("img-src 'self' data: blob: https://inspay.in/uploads/brands/"));
    assert.ok(policy.includes("media-src 'self' blob:"));
    for (const directive of defaults.split(";")) {
      if (!/^(script-src|img-src) /.test(directive))
        assert.ok(policy.includes(directive));
    }
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("cache-control"), "no-cache");
    assert.equal(await response.text(), "shell");
  }
  assert.equal(await (await request("/app.js", "*/*")).text(), "asset");
  assert.equal((await request("/assets/app-AbCd1234.js", "*/*")).headers.get("cache-control"),
    "public, max-age=31536000, immutable");
  assert.doesNotMatch((await request("/assets/public-AbCd1234.js", "*/*")).headers.get("cache-control"), /immutable/);
  assert.doesNotMatch((await request("/app.js", "*/*")).headers.get("cache-control"), /immutable/);
  assert.deepEqual(await (await request("/api/health")).json(), {
    success: true,
  });
  for (const args of [
    ["/api"],
    ["/API/missing"],
    ["/api/kyc/digilocker/callback"],
    ["/missing.js"],
    ["/assets/missing"],
    ["/.env"],
    ["/admin", "application/json"],
    ["/admin", "*/*"],
    ["/admin", "text/html", "POST"],
  ]) {
    const response = await request(...args);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { success: false });
  }
});
