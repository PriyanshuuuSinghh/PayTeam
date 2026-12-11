import { readFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

// A page that is both statically and dynamically imported can be emitted as a
// shared chunk, with a generated manifest key instead of its source path.
// Only route roots use this fallback; dependency keys must still resolve exactly.
export function resolveRouteRoot(manifest, source) {
  if (Object.hasOwn(manifest, source)) return source;
  const bySource = Object.entries(manifest).filter(([, chunk]) => chunk.src === source);
  if (bySource.length === 1) return bySource[0][0];
  if (bySource.length > 1) throw new Error(`Ambiguous build manifest entry: ${source}`);

  const name = basename(source, extname(source));
  const candidates = Object.entries(manifest).filter(([, chunk]) => {
    if (chunk.src || !/\.m?js$/.test(chunk.file ?? "")) return false;
    const file = basename(chunk.file);
    const stem = file.slice(0, -extname(file).length);
    return (
      stem === name ||
      (stem.startsWith(`${name}-`) && /^[A-Za-z0-9_-]+$/.test(stem.slice(name.length + 1)))
    );
  });
  if (candidates.length === 1) return candidates[0][0];
  if (candidates.length > 1) throw new Error(`Ambiguous build manifest entry: ${source}`);
  throw new Error(`Missing build manifest entry: ${source}`);
}

// Count the union of static dependencies for entry + route + layout. Other
// dynamic imports (e.g. MediaPipe camera initialization) are deliberately excluded.
export function collectRouteFiles(manifest, roots) {
  const seen = new Set(),
    files = new Set();
  function visit(key) {
    if (seen.has(key)) return;
    const chunk = manifest[key];
    if (!chunk) throw new Error(`Missing build manifest entry: ${key}`);
    seen.add(key);
    if (chunk.file && /\.(?:m?js|css)$/.test(chunk.file)) files.add(chunk.file);
    for (const file of chunk.css ?? []) files.add(file);
    for (const dependency of chunk.imports ?? []) visit(dependency);
  }
  roots.forEach((root) => visit(resolveRouteRoot(manifest, root)));
  return [...files].sort();
}

export function measureFiles(files, read) {
  const totals = { js: 0, jsGzip: 0, css: 0, cssGzip: 0 };
  for (const file of new Set(files)) {
    const kind = file.endsWith(".css") ? "css" : "js";
    const content = read(file);
    totals[kind] += content.length;
    totals[`${kind}Gzip`] += gzipSync(content).length;
  }
  return totals;
}

const routes = {
  "/login": ["src/pages/auth/LoginPage.jsx"],
  "/register": ["src/pages/auth/RegisterPage.jsx"],
  "/forgot-password": ["src/pages/auth/ForgotPasswordPage.jsx"],
  "/user/dashboard": ["src/layout/UserLayout.jsx", "src/pages/user/UserDashboard.jsx"],
  "/kyc": ["src/layout/UserLayout.jsx", "src/pages/user/UserKyc.jsx"],
  "/user/profile": ["src/layout/UserLayout.jsx", "src/pages/user/UserProfile.jsx"],
  "/user/settings": ["src/layout/UserLayout.jsx", "src/pages/user/UserSettings.jsx"],
  "/admin/dashboard": ["src/layout/AdminLayout.jsx"],
};

function report() {
  const dist = fileURLToPath(new URL("../dist/", import.meta.url));
  const manifest = JSON.parse(readFileSync(join(dist, ".vite", "manifest.json"), "utf8"));
  const entries = Object.keys(manifest).filter((key) => manifest[key].isEntry);
  if (!entries.length) throw new Error("No application entry found in the build manifest.");
  const kb = (bytes) => (bytes / 1000).toFixed(2);
  const row = (route, roots) => {
    const files = collectRouteFiles(manifest, roots);
    const m = measureFiles(files, (file) => readFileSync(join(dist, file)));
    return {
      route,
      files: files.length,
      "JS kB": kb(m.js),
      "JS gzip kB": kb(m.jsGzip),
      "CSS kB": kb(m.css),
      "CSS gzip kB": kb(m.cssGzip),
      "Total gzip kB": kb(m.jsGzip + m.cssGzip),
    };
  };
  console.table([
    row("Application entry", entries),
    ...Object.entries(routes).map(([route, roots]) => row(route, [...entries, ...roots])),
  ]);
  console.log(
    "Estimated unique static JS/CSS for a cold route load. Excludes fonts, images, later dynamic imports, API traffic and HTTP overhead. Actual network transfers depend on compression and caching.",
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    report();
  } catch (error) {
    console.error(
      `Bundle report: ${error.message}. Check the current dist/.vite/manifest.json and rebuild if it is missing or stale.`,
    );
    process.exitCode = 1;
  }
}
