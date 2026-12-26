import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const source = path => readFileSync(new URL("../src/" + path, import.meta.url), "utf8");

test("navigation starts next page immediately and uses matching customer preload imports", () => {
  const workspace = source("layout/workspace/GlassWorkspace.jsx");
  assert.doesNotMatch(workspace, /mode="wait"/);
  assert.match(workspace, /duration: reduced \|\| overview \? 0 : 0\.38/);
  const routes = source("routes/AppRoutes.jsx");
  for (const loader of ["loadUserDashboard", "loadUserWallet", "loadUserReports", "loadUserServices", "loadUserKyc"])
    assert.ok(routes.includes("lazy(" + loader + ")"));
  const navigation = source("layout/workspace/WorkspaceNavigation.jsx");
  assert.match(navigation, /preloadCustomerPage\(to\)/);
  assert.match(navigation, /onPointerDown=\{preload\}/);
});

test("route load placeholders preserve distinct page structures and reduced motion", () => {
  const routes = source("routes/AppRoutes.jsx");
  for (const variant of ["dashboard", "wallet", "reports", "services", "form", "kyc", "invoice"])
    assert.ok(routes.includes('variant="' + variant + '"'));
  const skeleton = source("routes/RouteSkeleton.jsx");
  assert.match(skeleton, /variants\.has\(variant\)/);
  assert.match(skeleton, /aria-live="polite"/);
  assert.match(source("routes/iceGlassLoader.css"), /prefers-reduced-motion: reduce/);
});

test("dashboard read deadline does not modify the global payment timeout", () => {
  assert.match(source("myapp/dashboard/dashboardApi.js"), /timeout: 4000/);
  assert.match(source("api/axios.js"), /timeout: 15000/);
  assert.match(source("myapp/dashboard/dashboardRead.js"), /if \(signal\?\.aborted \|\| !isRetryableDashboardError\(error\)\)/);
});
