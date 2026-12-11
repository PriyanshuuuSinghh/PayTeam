import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { collectRouteFiles, measureFiles, resolveRouteRoot } from "./report-route-bundles.mjs";

const manifest = {
  entry: { file: "entry.js", imports: ["shared"], css: ["global.css"], dynamicImports: ["kyc"] },
  layout: { file: "layout.js", imports: ["shared"], css: ["layout.css"] },
  page: { file: "page.js", imports: ["shared", "layout"], css: ["layout.css"] },
  shared: { file: "shared.js", imports: ["entry"] },
  kyc: { file: "kyc.js", dynamicImports: ["vision"] },
  vision: { file: "vision.js" },
};

test("route graph counts shared files once and excludes unrelated dynamic imports", () => {
  assert.deepEqual(collectRouteFiles(manifest, ["entry", "layout", "page"]), [
    "entry.js",
    "global.css",
    "layout.css",
    "layout.js",
    "page.js",
    "shared.js",
  ]);
  assert.deepEqual(collectRouteFiles(manifest, ["entry", "kyc"]), [
    "entry.js",
    "global.css",
    "kyc.js",
    "shared.js",
  ]);
});

test("missing manifest entries fail instead of underreporting", () => {
  assert.throws(() => collectRouteFiles(manifest, ["missing"]), /Missing build manifest entry/);
});

test("report computes separate raw and gzip totals without duplicate counting", () => {
  const assets = {
    "one.js": Buffer.from("const a = 1;"),
    "one.css": Buffer.from("body { margin: 0; }"),
  };
  assert.deepEqual(
    measureFiles(["one.js", "one.js", "one.css"], (file) => assets[file]),
    {
      js: assets["one.js"].length,
      jsGzip: gzipSync(assets["one.js"]).length,
      css: assets["one.css"].length,
      cssGzip: gzipSync(assets["one.css"]).length,
    },
  );
});

test("route roots can resolve a uniquely named shared page chunk", () => {
  const chunks = {
    ...manifest,
    "_UserProfile-BJkq5CJl.js": { file: "assets/UserProfile-BJkq5CJl.js", imports: ["shared"] },
    "_UserProfileExtra-x.js": { file: "assets/UserProfileExtra-x.js" },
  };
  const source = "src/pages/user/UserProfile.jsx";
  assert.equal(resolveRouteRoot(chunks, source), "_UserProfile-BJkq5CJl.js");
  assert.deepEqual(collectRouteFiles(chunks, ["entry", source]), [
    "assets/UserProfile-BJkq5CJl.js",
    "entry.js",
    "global.css",
    "shared.js",
  ]);
});

test("exact source metadata takes precedence over generated file names", () => {
  const source = "src/pages/user/UserSettings.jsx";
  assert.equal(
    resolveRouteRoot(
      {
        custom: { src: source, file: "assets/custom.js" },
        other: { file: "assets/UserSettings-x.js" },
      },
      source,
    ),
    "custom",
  );
});

test("shared chunk fallback refuses ambiguous names or conflicting source metadata", () => {
  const source = "src/pages/user/UserProfile.jsx";
  assert.throws(
    () =>
      resolveRouteRoot(
        { a: { file: "assets/UserProfile-a.js" }, b: { file: "assets/UserProfile-b.js" } },
        source,
      ),
    /Ambiguous/,
  );
  assert.throws(
    () =>
      resolveRouteRoot(
        { a: { src: "src/other/UserProfile.jsx", file: "assets/UserProfile-a.js" } },
        source,
      ),
    /Missing/,
  );
});

test("a missing static dependency is not silently resolved as a route alias", () => {
  assert.throws(
    () =>
      collectRouteFiles(
        {
          entry: { file: "entry.js", imports: ["UserProfile.jsx"] },
          shared: { file: "assets/UserProfile-x.js" },
        },
        ["entry"],
      ),
    /Missing/,
  );
});
