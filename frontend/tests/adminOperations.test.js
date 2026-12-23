import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { adminNavigationGroups } from "../src/menu-items/admin.js";
import {
  amount,
  date,
  filters,
  toPaise,
} from "../src/myapp/admin/operations/model.js";

test("admin sidebar has seventeen functional destinations and no removed pages", () => {
  const items = adminNavigationGroups.flatMap((group) => group.items);
  const destinations = items
    .flatMap((item) => item.children ?? [item])
    .map((item) => item.path);
  assert.equal(destinations.length, 17);
  assert.equal(new Set(destinations).size, destinations.length);
  assert.ok(!items.some((item) => item.unavailable));
  for (const path of [
    "refunds",
    "reconciliation",
    "support",
    "notifications",
    "settings",
  ])
    assert.ok(destinations.includes("/admin/" + path));
  assert.ok(
    !destinations.includes("/admin/withdrawals") &&
      !destinations.includes("/admin/roles") &&
      !destinations.includes("/admin/risk"),
  );
});
test("operations money formatting is exact even beyond the JavaScript safe integer range", () => {
  assert.equal(amount("123450"), "₹1,234.50");
  assert.equal(toPaise("1234.50"), "123450");
  assert.equal(toPaise("9999999999999999.99"), "999999999999999999");
  assert.equal(amount("999999999999999999"), "₹9,99,99,99,99,99,99,999.99");
  assert.equal(amount(null), "—");
  for (const input of ["-1", "1.001", "1e3", "1,000", "NaN", ""])
    assert.throws(() => toPaise(input));
});
test("date filters and displayed dates use IST", () => {
  const now = Date.parse("2026-12-21T19:00:00Z");
  assert.equal(filters(now).to, "2026-12-22");
  assert.match(date("2026-12-21 19:00:00"), /22 Dec 2026/);
});
test("new routes remain behind existing admin and user guards", async () => {
  const routes = await readFile(
    new URL("../src/routes/AppRoutes.jsx", import.meta.url),
    "utf8",
  );
  const admin = routes.slice(
    routes.indexOf("<Route element={<AdminProtectedRoute"),
  );
  const user = routes.slice(
    routes.indexOf("<Route element={<UserProtectedRoute"),
    routes.indexOf("<Route element={<AdminProtectedRoute"),
  );
  for (const path of [
    "refunds",
    "reconciliation",
    "support",
    "notifications",
    "settings",
  ])
    assert.match(admin, new RegExp(`path="${path}"`));
  assert.doesNotMatch(admin, /path="risk"/);
  assert.doesNotMatch(routes, /RiskPage/);
  assert.match(user, /path="\/user\/support"/);
  assert.match(user, /path="\/user\/notifications"/);
});

test("removed risk page is not exported and existing settings and notification pages remain", async () => {
  const systemPages = await readFile(
    new URL("../src/myapp/admin/operations/SystemPages.jsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(systemPages, /RiskPage|RiskReview|RiskForm|Risk & Fraud/);
  const settingsPage = await readFile(
    new URL(
      "../src/myapp/admin/operations/AdminSettingsPage.jsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(settingsPage, /export default function AdminSettingsPage/);
  assert.match(systemPages, /export function CustomerNotificationsPage/);
  assert.match(systemPages, /export \{ NotificationsPage \}/);
});
