import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { MemoryRouter } from "react-router-dom";
import { Provider } from "react-redux";
import { normalizeThemePreference, resolveTheme } from "../src/context/themePreference.js";

test("theme preference preserves legacy choices and follows system only when selected", () => {
  assert.equal(normalizeThemePreference(null), "light");
  assert.equal(normalizeThemePreference("invalid"), "light");
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("dark", false), "dark");
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");
});

test("customer settings shows the approved directory, actual activity content and theme options without fake preferences", async () => {
  const server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" });
  try {
    const { default: Settings, LoginHistoryContent, SessionContent, AppearanceContent, formatLoginTime } = await server.ssrLoadModule("/src/myapp/profile/CustomerSettingsView.jsx");
    const { ThemeContext } = await server.ssrLoadModule("/src/context/ThemeContext.jsx");
    const { store } = await server.ssrLoadModule("/src/store/index.js");
    const noop = () => {};
    const render = (Component, props) => renderToStaticMarkup(createElement(Component, props));
    const html = renderToStaticMarkup(createElement(Provider, { store },
      createElement(ThemeContext.Provider, { value: { theme: "dark", themePreference: "system", setThemePreference: noop } },
        createElement(MemoryRouter, null, createElement(Settings)))));
    for (const title of ["Password &amp; security", "Preferences", "Account activity", "Legal information", "Change password", "Password recovery", "Appearance", "System", "Login history", "Current session", "Privacy policy", "Terms &amp; conditions"]) {
      assert.ok(html.includes(title), title);
    }
    assert.doesNotMatch(html, /Notification preferences|<dialog|type="password"/);
    const history = render(LoginHistoryContent, { resource: { data: { total: 12, page: 2, pageCount: 2, rows: [{ id: "1", createdAt: "2026-12-23T20:00:00Z", deviceType: "Desktop", browser: "Edge", operatingSystem: "Windows", ipAddress: "203.0.113.2", status: "failed" }] } }, setPage: noop });
    assert.match(history, /24 Dec 2026/);
    assert.match(history, /203\.0\.113\.2/);
    assert.match(history, /Failed/);
    assert.match(history, /Page 2 of 2/);
    assert.match(render(LoginHistoryContent, { resource: { data: { total: 0, page: 1, pageCount: 1, rows: [] } }, setPage: noop }), /No login history available/);
    assert.match(render(LoginHistoryContent, { resource: { error: new Error("failed"), refresh: noop } }), /Try again/);
    assert.match(render(LoginHistoryContent, { resource: { loading: true }, setPage: noop }), /Loading/);
    assert.equal(formatLoginTime(null), "Not available");
    const session = render(SessionContent, { resource: { data: { deviceType: "Mobile", browser: "Safari", operatingSystem: "iOS", ipAddress: "::1" } }, logout: noop });
    for (const value of ["Mobile", "Safari", "iOS", "::1", "Sign out of this session"]) assert.ok(session.includes(value), value);
    const appearance = render(AppearanceContent, { preference: "system", setPreference: noop, close: noop });
    assert.match(appearance, /Light/);
    assert.match(appearance, /Dark/);
    assert.match(appearance, /System/);
    assert.match(appearance, /Save changes/);
  } finally { await server.close(); }
});
