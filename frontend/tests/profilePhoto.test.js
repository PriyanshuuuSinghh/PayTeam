import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("selfie images preserve initials, use private URLs and opt into lazy loading only where needed", async () => {
  const server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" });
  try {
    const { default: Photo } = await server.ssrLoadModule("/src/components/common/ProfilePhotoImage.jsx");
    const render = props => renderToStaticMarkup(createElement("span", null, "PT", createElement(Photo, props)));
    assert.equal(render({ url: null }), "<span>PT</span>");
    const html = render({ url: "https://example.test/photo", lazy: true });
    assert.match(html, /<span>PT<img/);
    assert.match(html, /loading="lazy"/);
    assert.match(html, /referrerPolicy="no-referrer"/i);
    assert.match(html, /alt=""/);
    assert.doesNotMatch(render({ url: "https://example.test/photo" }), /loading="lazy"/);
  } finally {
    await server.close();
  }
});

test("photo consumers stay session-scoped and share the bounded renewal image", () => {
  const hook = read("../src/myapp/profile/useOwnProfileSelfie.js");
  assert.match(hook, /api\.get\("\/auth\/customer-profile\/selfie", \{ signal \}\)/);
  assert.match(hook, /key: \["own-profile-selfie", sessionTag\]/);
  assert.match(hook, /enabled: Boolean\(sessionTag\) && enabled/);
  const menu = read("../src/components/workspace/CustomerAccountMenu.jsx");
  assert.match(menu, /useOwnProfileSelfie\(sessionTag, !admin && open\)/);
  assert.match(menu, /<ProfilePhotoImage key=\{sessionTag\}/);
  const profile = read("../src/pages/user/UserProfile.jsx");
  assert.match(profile, /useOwnProfileSelfie\(sessionTag, customerProfile\)/);
  const directory = read("../src/myapp/admin/components/AdminUserTable.jsx");
  assert.match(directory, /selfieUrl === undefined \|\| renew/);
  assert.match(directory, /<ProfilePhotoImage key=\{userId\}[^>]*lazy/);
  const adminProfile = read("../src/myapp/admin/components/AdminCustomerProfile.jsx");
  assert.match(adminProfile, /<ProfilePhotoImage key=\{profile.id\}[^>]*onRetry=\{selfieQuery.refresh\}/);
  const component = read("../src/components/common/ProfilePhotoImage.jsx");
  assert.match(component, /if \(!retried.current && onRetry\)/);
  assert.match(component, /setFailedUrl\(url\)/);
  assert.match(component, /onLoad=\{\(\) => \{ retried.current = false; \}\}/);
});
