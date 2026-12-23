import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

// Render the actual production JSX using the existing Vite compiler, without a
// live backend, browser, or new runtime dependency.
test("notification cards render actual recipient counts, badges and bounded progress", async () => {
  const server = await createServer({
    server: { middlewareMode: true, watch: null, ws: false },
    appType: "custom",
  });
  try {
    const { NotificationCard } = await server.ssrLoadModule(
      "/src/myapp/admin/operations/NotificationCard.jsx",
    );
    const render = (row) =>
      renderToStaticMarkup(
        createElement(NotificationCard, { row, onView() {} }),
      );
    const row = {
      id: "108",
      title: "Scheduled maintenance",
      audience: "ALL_ACTIVE",
      severity: "IMPORTANT",
      readCount: "82",
      recipients: "100",
    };
    const important = render(row);
    assert.match(important, /<button type="button"/);
    assert.match(important, /Scheduled maintenance/);
    assert.match(important, /All active customers/);
    assert.match(important, /data-severity="IMPORTANT">Important/);
    assert.match(important, /82 of 100 recipients read/);
    assert.match(important, /<strong>82%<\/strong>/);
    assert.match(important, /style="width:82%"/);
    const targeted = render({
      ...row,
      severity: "URGENT",
      audience: "CUSTOMER",
      customerId: "35",
      readCount: 0,
      recipients: 1,
    });
    assert.match(targeted, /Customer #35/);
    assert.match(targeted, /data-severity="URGENT">Urgent/);
    assert.match(targeted, /style="width:0%"/);
    const info = render({ ...row, severity: "INFO", readCount: 100 });
    assert.match(info, /data-severity="INFO">Information/);
    assert.match(info, /style="width:100%"/);
    const invalid = render({ ...row, readCount: null });
    assert.match(invalid, /Read count unavailable/);
    assert.doesNotMatch(invalid, /notification-read-fill/);
  } finally {
    await server.close();
  }
});
