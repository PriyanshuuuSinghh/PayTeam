import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { backgroundFallback, selectWorkspaceBackground } from "../src/components/common/backgroundPresets.js";
import { dockScale, applyDockScales } from "../src/layout/workspace/dockMotion.js";
import { mountBackgroundMotion } from "../src/components/common/backgroundMotion.js";

test("all workspace routes retain their prior background presets", () => {
  assert.equal(selectWorkspaceBackground("/user/kyc/bank", { kyc: true }), "kyc");
  assert.equal(selectWorkspaceBackground("/admin/kyc", { admin: true }), "admin");
  assert.equal(selectWorkspaceBackground("/admin/dashboard", { admin: true }), "admin");
  assert.equal(selectWorkspaceBackground("/user/dashboard"), "customer");
  for (const path of ["/admin/analytics", "/admin/reports/pg", "/admin/wallet", "/user/payments/invoice", "/user/transactions"])
    assert.equal(selectWorkspaceBackground(path), "quiet");
});

test("every background variant has a local image and accessible matching fallback", () => {
  for (const preset of ["auth", "kyc", "customer", "admin", "quiet"])
    for (const theme of ["light", "dark"]) {
      const fallback = backgroundFallback(preset, theme);
      assert.match(fallback, /^radial-gradient/);
      assert.ok(fallback.endsWith(theme === "dark" ? "#13233b" : "#d8e6f9"));
      for (const orientation of ["wide", "tall"]) {
        const image = readFileSync(new URL(
          `../public/decorations/background-${preset}-${theme}-${orientation}.webp`, import.meta.url
        ));
        assert.equal(image.toString("ascii", 0, 4), "RIFF");
        assert.equal(image.toString("ascii", 8, 12), "WEBP");
        const clip = readFileSync(new URL(
          `../public/decorations/background-${preset}-${theme}-${orientation}.webm`, import.meta.url
        ));
        assert.equal(clip.subarray(0, 4).toString("hex"), "1a45dfa3");
        assert.ok(clip.length < 150_000);
      }
    }
});

test("shared decorations render locally and do not create a drawing surface", async () => {
  const server = await createServer({
    server: { middlewareMode: true, watch: null, ws: false }, appType: "custom",
  });
  try {
    const { default: Background } = await server.ssrLoadModule("/src/components/common/WorkspaceBackground.jsx");
    const { default: Sculpture } = await server.ssrLoadModule("/src/myapp/admin/components/WalletSculpture.jsx");
    const markup = renderToStaticMarkup(createElement(Background, { preset: "admin", theme: "dark" }));
    assert.match(markup, /aria-hidden="true"/);
    assert.match(markup, /background-admin-dark-tall\.webp/);
    assert.match(markup, /background-admin-dark-wide\.webp/);
    assert.doesNotMatch(markup, /<canvas\b/);
    assert.match(markup, /<video[^>]*preload="none"/);
    assert.doesNotMatch(markup, /<video[^>]*src=/);
    const { default: CustomerRibbon } = await server.ssrLoadModule("/src/myapp/dashboard/WalletRibbon.jsx");
    assert.equal(Sculpture, CustomerRibbon);
    const sculpture = renderToStaticMarkup(createElement(Sculpture));
    assert.equal(sculpture, renderToStaticMarkup(createElement(CustomerRibbon)));
    assert.match(sculpture, /class="ptg-wallet-ribbon"/);
    assert.match(sculpture, /customer-wallet-ribbon\.webp/);
    assert.match(sculpture, /aria-hidden="true"/);
    assert.doesNotMatch(sculpture, /<canvas\b|<video\b/);
    const artwork = readFileSync(new URL("../public/decorations/customer-wallet-ribbon.webp", import.meta.url));
    assert.equal(artwork.subarray(0, 4).toString("ascii"), "RIFF");
    assert.equal(artwork.subarray(8, 12).toString("ascii"), "WEBP");
    assert.ok(artwork.length < 150_000);
    assert.equal(existsSync(new URL("../public/decorations/admin-wallet-glass.webp", import.meta.url)), false);
    assert.equal(existsSync(new URL("../public/decorations/wallet-ring.webm", import.meta.url)), false);
    assert.equal(existsSync(new URL("../public/decorations/wallet-ring-poster.webp", import.meta.url)), false);
  } finally {
    await server.close();
  }
});

test("dock retains the original scaling curve and skips identical style writes", () => {
  const rect = { top: 50, height: 20 };
  assert.equal(dockScale(60, rect), "1.2000");
  assert.equal(dockScale(145, rect), "1.0000");
  assert.equal(dockScale(0, rect), (1 + .2 * Math.pow(1 - 60 / 85, 1.8)).toFixed(4));
  const changes = [];
  const icon = { style: {
    setProperty: (...args) => changes.push(args),
    removeProperty: (...args) => changes.push(args),
  }};
  let previous = applyDockScales(new Map(), [[icon, "1.2000"]]);
  previous = applyDockScales(previous, [[icon, "1.2000"]]);
  assert.deepEqual(changes, [["--pt-dock-scale", "1.2000"]]);
  previous = applyDockScales(previous, [[icon, "1.1000"]]);
  assert.equal(changes.length, 2);
  previous = applyDockScales(previous, []);
  assert.deepEqual(changes.slice(-2), [["--pt-dock-scale"], ["--pt-dock-shift"]]);
  assert.equal(previous.size, 0);
});

test("background motion changes source only at orientation changes and pauses for accessibility and hidden tabs", () => {
  const saved = Object.fromEntries(["window", "document"].map(
    key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]
  ));
  const queries = new Map();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  let plays = 0, loads = 0;
  const sources = [];
  const video = Object.assign(new EventTarget(), {
    paused: true, dataset: {}, readyState: 4,
    play() { plays++; this.paused = false; this.dispatchEvent(new Event("playing")); return Promise.resolve(); },
    pause() { this.paused = true; },
    removeAttribute() {},
    load() { loads++; },
  });
  // Object.assign copies accessor values, so define the instrumentation directly.
  Object.defineProperty(video, "src", { set(value) { sources.push(value); }, configurable: true });
  const win = { matchMedia(query) {
    if (!queries.has(query)) queries.set(query, Object.assign(new EventTarget(), { matches: false }));
    return queries.get(query);
  }};
  Object.defineProperty(globalThis, "window", { configurable: true, value: win });
  Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
  function change(query, matches) {
    const media = queries.get(query);
    media.matches = matches;
    media.dispatchEvent(new Event("change"));
  }
  let dispose;
  try {
    dispose = mountBackgroundMotion(video, "/decorations/background-admin-light");
    assert.deepEqual(sources, ["/decorations/background-admin-light-wide.webm"]);
    assert.equal(video.dataset.ready, "true");
    change("(orientation: portrait)", false);
    assert.equal(plays, 1);
    change("(orientation: portrait)", true);
    assert.deepEqual(sources, ["/decorations/background-admin-light-wide.webm", "/decorations/background-admin-light-tall.webm"]);
    assert.equal(plays, 2);
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    assert.equal(video.paused, true);
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    assert.equal(plays, 3);
    change("(prefers-reduced-motion: reduce)", true);
    assert.equal(video.dataset.ready, undefined);
    assert.equal(video.paused, true);
    change("(prefers-reduced-motion: reduce)", false);
    assert.equal(plays, 4);
    assert.equal(sources.length, 2);
    video.dispatchEvent(new Event("error"));
    assert.equal(video.dataset.ready, undefined);
    doc.dispatchEvent(new Event("visibilitychange"));
    assert.equal(plays, 4);
    dispose();
    dispose = null;
    assert.equal(loads, 1);
    change("(orientation: portrait)", false);
    assert.equal(sources.length, 2);
  } finally {
    dispose?.();
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test("admin and customer wallets share the original ribbon animation and accessibility rules", () => {
  const css = readFileSync(new URL("../src/components/common/walletArtwork.css", import.meta.url), "utf8");
  assert.match(css, /:is\(\.ptg-refined-dashboard, \.pt-fin-dashboard\) \.ptg-wallet-ribbon\s*\{/);
  assert.match(css, /animation: ptg-wallet-ribbon-drift 5s ease-in-out infinite alternate;/);
  assert.match(css, /width: clamp\(250px, 31cqi, 420px\);/);
  assert.match(css, /right: -5%;/);
  assert.match(css, /opacity: \.46;/);
  assert.match(css, /from \{ transform: translate\(0, -50%\) rotate\(-12deg\); \}/);
  assert.match(css, /to \{ transform: translate\(-5%, -54%\) rotate\(7deg\); \}/);
  assert.match(css, /\.ptg-wallet-ribbon\s*\{[^}]*animation-play-state: paused;/s);
  assert.match(css, /\.ptg-wallet-ribbon\[data-moving="true"\]\s*\{\s*animation-play-state: running;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*animation: none;/);
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\), \(forced-colors: active\)\s*\{[^}]*display: none;/);
  const admin = readFileSync(new URL("../src/myapp/admin/components/WalletSculpture.jsx", import.meta.url), "utf8");
  const customer = readFileSync(new URL("../src/myapp/dashboard/WalletRibbon.jsx", import.meta.url), "utf8");
  assert.match(admin, /export \{ default \} from "\.\.\/\.\.\/dashboard\/WalletRibbon\.jsx";/);
  assert.match(customer, /components\/common\/walletArtworkMotion\.js/);
  assert.match(customer, /mountWalletArtworkMotion\(ref\.current\)/);
  assert.match(customer, /components\/common\/walletArtwork\.css/);
  const adminCss = readFileSync(new URL("../src/myapp/admin/components/operationsOverview.css", import.meta.url), "utf8");
  assert.match(adminCss, /\.wallet-top > \.ptg-wallet-ribbon\s*\{\s*z-index: -1;/);
  const customerCss = readFileSync(new URL("../src/components/workspace/customer-dashboard.css", import.meta.url), "utf8");
  for (const pageCss of [adminCss, customerCss]) {
    assert.doesNotMatch(pageCss, /@keyframes (?:pt-fin-wallet-glass-drift|ptg-wallet-ribbon-drift)/);
  }
  // The customerDashboardPresentation lifecycle test exercises the shared motion controller.
});

test("application source no longer contains the removed rendering implementation", () => {
  function walk(root) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const path = new URL(entry.name + (entry.isDirectory() ? "/" : ""), root);
      if (entry.isDirectory()) walk(path);
      else if (/\.(css|js|jsx|mjs)$/.test(entry.name))
        assert.doesNotMatch(readFileSync(path, "utf8"), /velaris|webgl|pt-live-gradient-host/i, path.pathname);
    }
  }
  walk(new URL("../src/", import.meta.url));
  walk(new URL("../../backend/src/", import.meta.url));
});

test("merged search preserves BBPS availability, KYC and admin-only navigation", async () => {
  const { buildWorkspaceSearchItems, filterWorkspaceSearchItems } = await import("../src/layout/workspace/workspaceSearch.js");
  const current = (options, term) => filterWorkspaceSearchItems(buildWorkspaceSearchItems(options), term);
  assert.equal(current({ admin: false, customerKycApproved: true, available: { bbps: false } }, "bbps").some(row => row.to === "/user/payments/bbps"), false);
  const [service] = current({ admin: false, customerKycApproved: true, available: { bbps: true } }, "bbps").filter(row => row.to === "/user/payments/bbps");
  assert.equal(service.locked, false);
  assert.equal(current({ admin: false, customerKycApproved: false, available: { bbps: true } }, "bbps").find(row => row.to === "/user/services#service-BBPS").locked, true);
  assert.equal(current({ admin: false, customerKycApproved: true }, "kyc").some(row => row.to === "/kyc"), false);
  assert.equal(current({ admin: false, customerKycApproved: false }, "kyc").some(row => row.to === "/kyc"), true);
  assert.ok(current({ admin: true }, "notifications").some(row => row.to === "/admin/notifications"));
  assert.ok(!current({ admin: false }, "notifications").some(row => row.to === "/admin/notifications"));
  const rows = [{ label: "X", to: "/same" }, { label: "Alpha", to: "/same" }, { label: "Alpha duplicate", to: "/same" }];
  assert.deepEqual(filterWorkspaceSearchItems(rows, "alpha"), [rows[1]]);
});

test("frontend source modules resolve unambiguously on case-insensitive filesystems", () => {
  const modules = new Map();
  function walk(root) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const path = new URL(entry.name + (entry.isDirectory() ? "/" : ""), root);
      if (entry.isDirectory()) walk(path);
      else if (/\.(?:[cm]?[jt]s|[jt]sx|json)$/i.test(entry.name)) {
        const stem = path.pathname.replace(/\.[^.]+$/, "").toLowerCase();
        assert.ok(!modules.has(stem),
          `Ambiguous extensionless module: ${modules.get(stem)} and ${path.pathname}`);
        modules.set(stem, path.pathname);
      }
    }
  }
  walk(new URL("../src/", import.meta.url));
});

test("Vite development transforms resolve the actual background component for both shells", async () => {
  const server = await createServer({
    server: { middlewareMode: true, watch: null, ws: false }, appType: "custom",
  });
  try {
    for (const shell of ["/src/pages/auth/AuthShell.jsx", "/src/layout/workspace/GlassWorkspace.jsx"]) {
      const transformed = await server.transformRequest(shell);
      assert.ok(transformed?.code, shell);
      assert.match(transformed.code, /\/src\/components\/common\/WorkspaceBackground\.jsx/);
      assert.doesNotMatch(transformed.code, /\/src\/components\/common\/workspaceBackground\.js(?=["?\x27])/i);
    }
  } finally {
    await server.close();
  }
});
