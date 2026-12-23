import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("settings history renders actual audit fields, actor and IST timestamp with read-only markup", async () => {
  const server = await createServer({
    server: { middlewareMode: true, watch: null, ws: false },
    appType: "custom",
  });
  try {
    const { SettingsHistory } = await server.ssrLoadModule(
      "/src/myapp/admin/operations/SettingsHistory.jsx",
    );
    const render = (events) =>
      renderToStaticMarkup(createElement(SettingsHistory, { events }));
    const event = {
      id: "8",
      actorId: "35",
      action: "SUPPORT_SETTINGS_UPDATED",
      note: "supportEmail, supportHours",
      createdAt: "2026-12-22 19:00:00",
    };
    const markup = render([event]);
    assert.match(markup, /Customer support details updated/);
    assert.match(markup, /Support email/);
    assert.match(markup, /Support hours/);
    assert.doesNotMatch(markup, /Support phone/);
    assert.match(markup, /Changed by Admin #35/);
    assert.match(markup, /23 Dec 2026/);
    assert.match(markup, /IST/);
    assert.match(markup, /1 recorded change/);
    assert.doesNotMatch(markup, /<(button|input|textarea)\b/);
    assert.match(render([]), /No settings changes recorded yet/);
    assert.match(
      render([{ ...event, actorId: null, note: null }]),
      /Admin not available/,
    );
    assert.match(
      render(Array.from({ length: 100 }, (_, i) => ({ ...event, id: i }))),
      /latest 100 recorded changes/,
    );
  } finally {
    await server.close();
  }
});
