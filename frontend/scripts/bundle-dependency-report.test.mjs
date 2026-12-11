import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { analyzeBundle, bundleDependencyReport, moduleGroup } from "./bundle-dependency-report.mjs";

test("groups npm packages on Windows, POSIX and nested node_modules paths", () => {
  assert.equal(
    moduleGroup("C:\\project\\node_modules\\@base-ui\\react\\index.js?x"),
    "@base-ui/react",
  );
  assert.equal(
    moduleGroup("/app/node_modules/motion/node_modules/framer-motion/index.js"),
    "framer-motion",
  );
  assert.equal(moduleGroup("/app/node_modules/.pnpm/zod@4/node_modules/zod/index.js"), "zod");
  assert.equal(moduleGroup("node_modules/react/index.js"), "react");
});

test("source and virtual modules do not reveal absolute paths", () => {
  assert.equal(moduleGroup("C:\\Users\\example\\src\\App.jsx"), "PayTeam source");
  assert.equal(
    moduleGroup("\0C:/Users/example/node_modules/react/index.js"),
    "Build runtime / virtual",
  );
  assert.equal(moduleGroup("/home/example/private.js"), "Other / build runtime");
});

test("reports actual chunk bytes and aggregates rendered contributions, including repeated copies", () => {
  const code = "const value = '₹';";
  const bundle = {
    a: {
      type: "chunk",
      fileName: "a.js",
      isEntry: true,
      code,
      modules: {
        "/app/node_modules/react/a.js": { renderedLength: 20 },
        "/app/node_modules/react/b.js": { renderedLength: 10 },
        "/app/src/App.jsx": { renderedLength: 4 },
      },
    },
    b: {
      type: "chunk",
      fileName: "b.js",
      code: "x",
      modules: { "/app/node_modules/react/a.js": { renderedLength: 20 } },
    },
    css: { type: "asset", fileName: "style.css", source: "body{}" },
  };
  const before = JSON.stringify(bundle);
  const result = analyzeBundle(bundle);
  assert.equal(result.chunks.length, 2);
  assert.equal(result.chunks[0].bytes, Buffer.byteLength(code));
  assert.equal(result.chunks[0].gzipBytes, gzipSync(code).length);
  assert.deepEqual(result.groups[0], { group: "react", renderedBytes: 50, modules: 3, missing: 0 });
  assert.equal(JSON.stringify(bundle), before);
});

test("missing sizes remain explicit and zero-length modules are valid", () => {
  const result = analyzeBundle({
    a: {
      type: "chunk",
      fileName: "a.js",
      code: "x",
      modules: {
        "/app/node_modules/zod/a.js": {},
        "/app/node_modules/zod/b.js": { renderedLength: 0 },
      },
    },
  });
  assert.deepEqual(result.groups[0], { group: "zod", renderedBytes: 0, modules: 2, missing: 1 });
  assert.equal(bundleDependencyReport().apply, "build");
});
