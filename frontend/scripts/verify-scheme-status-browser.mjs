import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

const browser = process.env.BROWSER_BIN;
assert.ok(browser, "Set BROWSER_BIN to an installed Chromium browser");
const dist = new URL("../dist/", import.meta.url);
const index = await readFile(new URL("index.html", dist), "utf8");
const page = "/admin/schemes/1/services";
const list = "/api" + page;
const workspace = list + "/00000000-0000-4000-8000-000000000001";
const version = "/api/admin/schemes/1/versions/2";
const types = { ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };

async function journey(expectedPath) {
  const wait = async (check, label) => {
    for (let i = 0; i < 200; i++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(label);
  };
  const row = () => document.querySelector('button[aria-label^="DMT published status"]');
  const find = (label) =>
    [...document.querySelectorAll("button")].find((button) => button.textContent.trim() === label);
  const click = async (label) => {
    await wait(() => find(label) && !find(label).disabled, label);
    find(label).click();
  };
  const visibleText = (text) => document.body.innerText.includes(text);
  const closed = () => !document.querySelector("dialog[open]");
  try {
    await wait(() => row()?.textContent.includes("Inactive"), "Initial status");
    row().focus();
    row().click();
    await click("Cancel");
    if (document.activeElement !== row() || location.pathname !== expectedPath)
      throw new Error("Cancel must return focus in Manage Scheme");
    row().click();
    await click("Save enable to draft");
    await wait(() => visibleText("Missing DMT operator rate"), "Missing pricing error");
    await click("Cancel");
    row().click();
    await click("Save enable to draft");
    await wait(() => visibleText("The scheme changed"), "Stale revision error");
    await click("Reload status");
    await click("Save enable to draft");
    await wait(() => closed() && visibleText("Draft: Active"), "Draft status");
    if (!row().textContent.includes("Inactive")) throw new Error("Draft changed published badge");
    await click("Review and Publish");
    await click("Confirm publication");
    await wait(
      () => visibleText("Another administrator changed this draft"),
      "Publication failure reason",
    );
    if (!row().textContent.includes("Inactive"))
      throw new Error("Failed publication changed badge");
    await click("Reload review");
    await click("Confirm publication");
    await wait(
      () => closed() && row()?.textContent.includes("Active"),
      "Refetched published badge",
    );
    row().click();
    await click("Save disable to draft");
    await wait(() => closed() && visibleText("Draft: Inactive"), "Draft disable");
    if (
      !row().textContent.includes("Active") ||
      !visibleText("Configure") ||
      location.pathname !== expectedPath
    ) {
      throw new Error("Disable changed published status or navigated away");
    }
    return "pass";
  } catch (error) {
    return error.message;
  }
}

for (const width of [1280, 390]) {
  let published = 0,
    draft = null,
    saves = 0,
    publishes = 0;
  const service = {
    name: "DMT",
    serviceCode: "DMT",
    uuid: workspace.split("/").at(-1),
    catalogueStatus: 1,
  };
  let report;
  const done = new Promise((resolve) => {
    report = resolve;
  });
  const script =
    "<script>(" +
    journey.toString() +
    ")(" +
    JSON.stringify(page) +
    ').then(body=>fetch("/__result",{method:"POST",body}));</script>';
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://127.0.0.1").pathname;
      let body = "";
      for await (const part of req) body += part;
      if (path === "/__result") {
        res.end();
        report(body);
        return;
      }
      if (path === "/__viewport") {
        res.setHeader("Content-Type", "text/html");
        res.end(
          '<!doctype html><iframe title="PayTeam fixture" src="' +
            page +
            '" style="border:0;width:' +
            width +
            'px;height:900px"></iframe>',
        );
        return;
      }
      if (path.startsWith("/assets/")) {
        res.setHeader("Content-Type", types[extname(path)] ?? "application/octet-stream");
        res.end(await readFile(new URL("." + path, dist)));
        return;
      }
      if (!path.startsWith("/api/")) {
        res.setHeader("Content-Type", "text/html");
        res.end(index.replace("</body>", script + "</body>"));
        return;
      }
      let result;
      const current = () => ({ ...service, revision: "rev-" + saves, status: draft ?? published });
      if (path === "/api/auth/me") {
        result = {
          data: { id: "1", name: "Fixture Admin", role_id: 1 },
          session: { tag: "fixture-admin", expiresAt: Date.now() + 300000 },
        };
      } else if (path === list && req.method === "GET") {
        result = {
          data: {
            scheme: { id: "1", name: "Fixture Scheme" },
            draft: draft === null ? null : { id: "2", versionNumber: 2 },
            items: [{ ...service, draftStatus: draft, publishedStatus: published }],
          },
        };
      } else if (path === workspace && req.method === "GET") {
        result = { data: current() };
      } else if (path === workspace + "/pricing-draft" && req.method === "PUT") {
        const input = JSON.parse(body);
        assert.deepEqual(input, { revision: "rev-" + saves, rows: [], status: published ? 0 : 1 });
        saves++;
        if (saves <= 2) {
          res.statusCode = 409;
          result = {
            message:
              saves === 1
                ? "Missing DMT operator rate"
                : "The scheme changed. Reload saved status.",
          };
        } else {
          draft = input.status;
          result = { data: current() };
        }
      } else if (path === version + "/publication-review" && req.method === "GET") {
        result = {
          data: {
            token: "review-" + publishes,
            changes: [
              { serviceId: "30", serviceName: "DMT", changes: [{ from: published, to: draft }] },
            ],
          },
        };
      } else if (path === version + "/publish" && req.method === "POST") {
        assert.deepEqual(JSON.parse(body), { reviewToken: "review-" + publishes });
        if (publishes++ === 0) {
          res.statusCode = 409;
          result = { message: "Another administrator changed this draft" };
        } else {
          published = draft;
          draft = null;
          result = { data: { status: "published" } };
        }
      } else {
        res.statusCode = 404;
        result = {};
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(result));
    } catch (error) {
      res.statusCode = 500;
      res.end();
      report(error.message);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const profile = await mkdtemp(join(tmpdir(), "payteam-status-browser-"));
  const chrome = spawn(
    browser,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      "--user-data-dir=" + profile,
      "--window-size=" + width + ",900",
      "http://127.0.0.1:" + server.address().port + "/__viewport",
    ],
    { windowsHide: true, stdio: "ignore" },
  );
  const timer = setTimeout(() => report("Browser fixture timed out"), 35000);
  try {
    const result = await Promise.race([
      done,
      once(chrome, "exit").then(([code]) => "Browser exited " + code),
    ]);
    assert.equal(result, "pass");
    assert.deepEqual(
      { saves, publishes, published, draft },
      { saves: 4, publishes: 2, published: 1, draft: 0 },
    );
    console.log("Manage Scheme status journey passed at " + width + "px");
  } finally {
    clearTimeout(timer);
    chrome.kill();
    server.closeAllConnections();
    server.close();
  }
}
