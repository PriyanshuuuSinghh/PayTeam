import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("customer dashboard uses admin-inspired glass styling without changing shared wallet artwork or motion", () => {
  const css = read("../src/components/workspace/customer-dashboard-appearance.css");
  const layout = read("../src/layout/UserLayout.jsx");
  const admin = read("../src/myapp/admin/components/operationsOverview.css");

  // Load the dashboard-specific appearance after the existing customer styles.
  assert.match(
    layout,
    /import "\.\.\/components\/workspace\/customer-dashboard\.css";\s*import "\.\.\/components\/workspace\/customer-dashboard-appearance\.css";/,
  );
  for (const [adminSurface, customerSurface] of [
    ["linear-gradient(145deg, #fafffff0, #eaf3fcda 58%, #dfecfbdc)", "linear-gradient(145deg, #faffffc2, #eaf3fc94 58%, #dfecfb9e)"],
    ["linear-gradient(145deg, #314b70dd, #1f3558dd)", "linear-gradient(145deg, #314b70cc, #1f3558bd)"],
    ["linear-gradient(145deg, #fff, #d6e9ff)", "linear-gradient(145deg, #ffffffd9, #d6e9ffa6)"],
  ]) {
    assert.ok(admin.includes(adminSurface), "admin surfaces remain unchanged");
    assert.ok(css.includes(customerSurface), "customer surface preserves the admin palette with more translucency");
  }
  // Every appearance selector targets only a refined customer dashboard.
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = rules.match(/[^{}]+\{/g).map((part) => part.trim());
  for (const selector of selectors.filter((part) => !part.startsWith("@"))) {
    assert.match(selector, /^\.gw:not\(\.gw-admin-shell\)(?:\[data-theme="dark"\])? \.ptg-refined-dashboard/);
  }
  assert.doesNotMatch(css, /@keyframes|animation:|\.ptg-wallet-ribbon\b|\.reel\b/);
  assert.match(css, /@container ptg-dashboard \(max-width: 650px\)/);
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\), \(prefers-contrast: more\), \(forced-colors: active\)/);
  assert.match(css, /--customer-card: var\(--payteam-surface\);/);
});

test("Quick Services uses four desktop columns and two narrow-screen columns", () => {
  const css = read("../src/components/workspace/customer-dashboard-appearance.css");
  assert.match(css, /\.ptg-quick-service-grid\s*\{\s*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(css, /@container ptg-dashboard \(max-width: 650px\)[\s\S]*?\.ptg-quick-service-grid\s*\{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.ptg-quick-service-grid \.ptg-service\s*\{\s*display: grid;/);
});

test("Quick Services adds only a small tile backdrop and honors accessibility preferences", () => {
  const css = read("../src/components/workspace/customer-dashboard-appearance.css");
  assert.match(css, /--customer-tile-backdrop: blur\(3px\) saturate\(1\.1\);/);
  assert.match(css, /\.ptg-quick-service-grid \.ptg-service\s*\{[^}]*-webkit-backdrop-filter: var\(--customer-tile-backdrop\);[^}]*backdrop-filter: var\(--customer-tile-backdrop\);/);
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\), \(prefers-contrast: more\), \(forced-colors: active\)\s*\{[^}]*--customer-tile-backdrop: none;[^}]*}/);
  assert.match(css, /--customer-tile-disabled: var\(--payteam-surface\);/);
  assert.match(css, /\.ptg-quick-service-grid \.ptg-service\[data-service-state="unavailable"\]\s*\{[^}]*background: var\(--customer-tile-disabled\);/);
});

test("classic Quick Services tiles use raised glass and unboxed, service-coloured icons in both themes", () => {
  const css = read("../src/components/workspace/customer-dashboard-appearance.css");
  assert.match(css, /\.ptg-quick-service-grid \.ptg-service\s*\{[^}]*min-height: 98px;[^}]*border-radius: 17px;/);
  assert.match(css, /\.ptg-quick-service-grid \.ptg-service\[data-service-state\] \.ptg-service-icon\s*\{[^}]*border: 0;[^}]*background: none;[^}]*box-shadow: none;/);
  for (const color of ["aqua", "green", "violet", "amber"]) {
    assert.ok(css.includes(`data-service-color="${color}"`));
    assert.ok(css.includes(`--customer-service-icon: var(--customer-service-${color});`));
    assert.equal((css.match(new RegExp(`--customer-service-${color}: #(?:[0-9a-f]{6});`, "g")) || []).length, 2);
  }
  assert.match(css, /\.ptg-quick-service-grid \.ptg-service\[data-service-state="available"\]\s*\{[^}]*background: var\(--customer-tile-active\);[^}]*box-shadow: var\(--customer-tile-active-shadow\);/);
  assert.match(css, /--customer-tile-active-shadow: none;/);
  assert.match(css, /--customer-tile-icon-shadow: none;/);
  assert.match(css, /--customer-tile-disabled-shadow: none;/);
});
