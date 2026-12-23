import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("Settings support form renders persisted values and prevents saving an unchanged draft; appearance reflects the existing theme", async () => {
  const server = await createServer({
    server: { middlewareMode: true, watch: null, ws: false },
    appType: "custom",
  });
  try {
    const { SettingsForm, AppearanceSettings } = await server.ssrLoadModule(
      "/src/myapp/admin/operations/AdminSettingsPage.jsx",
    );
    const { ThemeContext } = await server.ssrLoadModule(
      "/src/context/ThemeContext.jsx",
    );
    const record = {
      revision: 3,
      supportEmail: "help@fixture.invalid",
      supportPhone: "+91 1234567890",
      supportHours: "Mon–Fri",
      supportNotice: "Contact support",
      updatedAt: "2026-12-23 04:30:00",
    };
    const markup = renderToStaticMarkup(
      createElement(SettingsForm, {
        record,
        replace() {},
        notice: "",
        setNotice() {},
        refresh() {},
      }),
    );
    assert.match(markup, /Customer support details/);
    for (const value of [
      record.supportEmail,
      record.supportPhone,
      record.supportHours,
      record.supportNotice,
    ]) {
      assert.ok(markup.includes(value));
    }
    assert.match(markup, /<button[^>]*disabled=""[^>]*>Save changes<\/button>/);
    assert.doesNotMatch(markup, /DB_PASSWORD|Settings history/);
    const appearance = (theme) =>
      renderToStaticMarkup(
        createElement(
          ThemeContext.Provider,
          {
            value: { theme, toggleTheme() {} },
          },
          createElement(AppearanceSettings),
        ),
      );
    for (const theme of ["light", "dark"]) {
      const html = appearance(theme);
      assert.match(html, /Light theme/);
      assert.match(html, /Dark theme/);
      assert.equal((html.match(/aria-pressed="true"/g) || []).length, 1);
      assert.match(
        html,
        new RegExp(
          `aria-pressed="true"><span class="settings-theme-preview" data-preview-theme="${theme}"`,
        ),
      );
    }
  } finally {
    await server.close();
  }
});
