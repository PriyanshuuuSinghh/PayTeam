import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dashboardPresentation, DASHBOARD_REVEAL_WINDOW_MS, startDashboardRevealDeadline } from "../src/myapp/dashboard/dashboardPresentation.js";
import { combineDashboardReads } from "../src/myapp/dashboard/dashboardRead.js";

test("first reveal groups independently arriving sections, but ready data is never artificially delayed", () => {
  assert.equal(DASHBOARD_REVEAL_WINDOW_MS, 1000);
  const first = dashboardPresentation({ approved: true, analyticsPending: true });
  assert.deepEqual(first, { hold: true, balancesLoading: true, analyticsLoading: true, servicesLoading: false });
  assert.equal(dashboardPresentation({ approved: true }).hold, false);
});

test("after the reveal window only the slow section stays in skeleton state", () => {
  assert.deepEqual(dashboardPresentation({ approved: true, released: true, analyticsPending: true }), {
    hold: false, balancesLoading: false, analyticsLoading: true, servicesLoading: false,
  });
});

test("authorization denial or unapproved KYC cannot present loading as an approved snapshot", () => {
  for (const input of [{ approved: false }, { approved: true, denied: true }]) {
    assert.deepEqual(dashboardPresentation({ ...input, analyticsPending: true, balancesPending: true }), {
      hold: false, balancesLoading: false, analyticsLoading: false, servicesLoading: false,
    });
  }
});

test("background refresh retains confirmed values and does not reopen the initial reveal gate", () => {
  const summary = combineDashboardReads({ fetching: true, data: { balance: "10.00" } }, { fetching: true, data: { monthSpent: "4.00" } });
  assert.equal(summary.fetching, true);
  assert.equal(summary.balancesPending, false);
  assert.equal(summary.analyticsPending, false);
  assert.equal(dashboardPresentation({ approved: true, released: true, ...summary }).hold, false);
});

test("a failed section is not mistaken for a still-loading section", () => {
  const summary = combineDashboardReads({ data: { balance: "10.00" } }, { failed: true, fetching: false });
  assert.equal(summary.analyticsPending, false);
  assert.equal(dashboardPresentation({ approved: true, ...summary }).hold, false);
});


test("dashboard refresh is attached to the customer toolbar immediately before profile", () => {
  const header = readFileSync(new URL("../src/layout/workspace/WorkspaceHeader.jsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/pages/user/UserDashboard.jsx", import.meta.url), "utf8");
  assert.match(header, /<DashboardRefreshButton summary=\{dashboardRefresh\} \/>\}\s*<CustomerAccountMenu/);
  assert.doesNotMatch(page, /Welcome back|className="ptg-dashboard-heading"|aria-label=\{\s*refresh.failed/);
});

test("dashboard preserves the original digit reels and chart reveals with reduced-motion support", () => {
  const page = readFileSync(new URL("../src/pages/user/UserDashboard.jsx", import.meta.url), "utf8");
  const wallet = readFileSync(new URL("../src/myapp/wallet/CustomerWalletCard.jsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/components/workspace/customer-dashboard.css", import.meta.url), "utf8");
  for (const component of [page, wallet])
    assert.match(component, /<Odometer value=\{formatted\} rollOnChange \/>/);
  assert.match(css, /animation: ptg-dashboard-roll 1050ms/);
  assert.match(css, /animation: ptg-line-in 925ms 0\.14s/);
  const ring = readFileSync(new URL("../src/myapp/dashboard/spendingRing.js", import.meta.url), "utf8");
  assert.match(ring, /SPENDING_RING_DURATION_MS = 950/);
  assert.match(ring, /SPENDING_RING_DELAY_MS = 160/);
  assert.doesNotMatch(css, /animation: ptg-dashboard-bars-in|animation: ptg-dashboard-value-in/);
  assert.match(css, /\.ptg-coordinated-dashboard :is\(\.reel, \.ptg-line-reveal\)\s*\{\s*animation: none !important/);
});

test("pending service availability does not hide ready financial data", () => {
  assert.deepEqual(dashboardPresentation({ approved: true, servicesPending: true }), {
    hold: false, balancesLoading: false, analyticsLoading: false, servicesLoading: true,
  });
});


test("cold financial reads reveal together on completion within the visit deadline", () => {
  // 200ms: balance has settled; analytics is still pending.
  const first = combineDashboardReads(
    { data: { balance: "10.00" }, fetching: false },
    { fetching: true },
  );
  assert.equal(dashboardPresentation({ approved: true, ...first }).hold, true);
  // 800ms: both are ready, services may still be pending.
  const complete = combineDashboardReads(
    { data: { balance: "10.00" } },
    { data: { monthSpent: "4.00" } },
  );
  assert.deepEqual(dashboardPresentation({ approved: true, ...complete, servicesPending: true }), {
    hold: false, balancesLoading: false, analyticsLoading: false, servicesLoading: true,
  });
});

test("one absolute deadline bounds even two pending or hung financial reads", () => {
  let callback, delay, cancelled = false, released = false;
  const stop = startDashboardRevealDeadline(
    () => { released = true; },
    (fn, ms) => { callback = fn; delay = ms; return 23; },
    id => { assert.equal(id, 23); cancelled = true; },
  );
  assert.equal(delay, 1000);
  assert.equal(dashboardPresentation({ approved: true, balancesPending: true, analyticsPending: true, released }).hold, true);
  callback();
  assert.deepEqual(dashboardPresentation({ approved: true, balancesPending: true, analyticsPending: true, released }), {
    hold: false, balancesLoading: true, analyticsLoading: true, servicesLoading: false,
  });
  assert.deepEqual(dashboardPresentation({ approved: true, analyticsPending: true, released }), {
    hold: false, balancesLoading: false, analyticsLoading: true, servicesLoading: false,
  });
  stop();
  assert.equal(cancelled, true);
});

test("a retained section bypasses the cold gate while its sibling is revalidated", () => {
  const summary = combineDashboardReads(
    { data: { balance: "10.00" }, fetching: true, retainedSnapshot: true },
    { fetching: true },
  );
  assert.equal(summary.retainedSnapshot, true);
  assert.deepEqual(dashboardPresentation({ approved: true, ...summary }), {
    hold: false, balancesLoading: false, analyticsLoading: true, servicesLoading: false,
  });
  const denied = combineDashboardReads(
    { data: { balance: "10.00" }, retainedSnapshot: true },
    { failed: true, error: { response: { status: 403 } } },
  );
  assert.equal(denied.retainedSnapshot, false);
  assert.equal(denied.data, undefined);
});

test("the layout starts one deadline from read enablement, independent of page lazy-loading and services", () => {
  const layout = readFileSync(new URL("../src/layout/UserLayout.jsx", import.meta.url), "utf8");
  const hook = readFileSync(new URL("../src/myapp/dashboard/useDashboardReveal.js", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/pages/user/UserDashboard.jsx", import.meta.url), "utf8");
  const reads = readFileSync(new URL("../src/hooks/useReadApi.js", import.meta.url), "utf8");
  assert.match(layout, /useDashboardReveal\(\{\s*enabled: dashboardEnabled/);
  assert.match(layout, /\.\.\.dashboardSummary, revealReleased, refresh: refreshDashboard/);
  assert.match(hook, /startDashboardRevealDeadline\(\(\) => setReleasedScope\(scope\)\);\s*\}, \[active, scope\]\)/);
  assert.doesNotMatch(page, /useDashboardPresentation|setTimeout/);
  assert.match(page, /released: summary\.revealReleased/);
  assert.match(reads, /fromRetained: Boolean\(/);
  assert.match(reads, /retainedSnapshot,\s*refresh: retry/);
});
