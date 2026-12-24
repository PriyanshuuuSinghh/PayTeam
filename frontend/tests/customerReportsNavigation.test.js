import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, existsSync } from "node:fs";
import { customerLinks } from "../src/menu-items/customer.js";
import { buildWorkspaceSearchItems } from "../src/layout/workspace/workspaceSearch.js";
import { customerReportPages, paymentReportPath } from "../src/myapp/reports/reportPages.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("customer transaction history is consolidated into reports without dead navigation or lost invoice routes", () => {
  const old = new Set(["/user/transactions", "/user/payments/transactions"]);
  assert.ok(customerLinks.some(({ to }) => to === "/user/reports"));
  assert.ok(!customerLinks.some(({ to }) => old.has(to)));
  const search = buildWorkspaceSearchItems({ admin: false, customerKycApproved: true, available: { bbps: true } });
  assert.ok(!search.some(({ to }) => old.has(to)));
  for (const { to } of customerReportPages) assert.ok(search.some(item => item.to === to));

  const routes = read("../src/routes/AppRoutes.jsx").replace(/\r\n/g, "\n");
  for (const path of old) {
    assert.ok(routes.includes('path="' + path + '"\n            element={<Navigate to="/user/reports" replace />}'));
  }
  assert.match(routes, /if \(!params\.get\("requestId"\) && params\.get\("history"\) === "1"\)\s*return <Navigate to="\/user\/reports\/pg" replace \/>;/);
  assert.match(routes, /path="\/user\/wallet"[\s\S]*?<CustomerFinancePage wallet \/>/);
  for (const path of ["/user/payments/invoice", "/user/payments/dmt/invoice", "/user/payments/bbps/invoice"]) {
    assert.ok(routes.includes('path="' + path + '"'));
  }
  assert.equal(existsSync(new URL("../src/myapp/transactions/TransactionHistoryPage.jsx", import.meta.url)), false);
  for (const path of ["../src/layout/workspace/GlassWorkspace.jsx", "../src/pages/user/UserDashboard.jsx", "../src/myapp/wallet/CustomerFinancePage.jsx"]) {
    assert.doesNotMatch(read(path), /\/user\/(?:payments\/)?transactions/);
  }

  assert.equal(paymentReportPath("/user/payments/invoice"), "/user/reports/pg");
  assert.equal(paymentReportPath("/user/payments/add-money"), "/user/reports/pg");
  assert.equal(paymentReportPath("/user/payments/dmt/invoice/"), "/user/reports/payout");
  assert.equal(paymentReportPath("/user/payments/bbps/invoice"), "/user/reports/bbps");
});
