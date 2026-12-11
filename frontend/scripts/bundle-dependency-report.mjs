import { gzipSync } from "node:zlib";

// Only report package names and project/runtime buckets, never absolute paths.
export function moduleGroup(id) {
  if (id.startsWith("\0") || id.startsWith("virtual:")) return "Build runtime / virtual";
  const normalized = `/${id.replaceAll("\\", "/").split("?")[0]}`;
  const marker = "/node_modules/";
  const offset = normalized.lastIndexOf(marker);
  if (offset !== -1) {
    const [first, second] = normalized.slice(offset + marker.length).split("/");
    const name = first?.startsWith("@") && second ? `${first}/${second}` : first;
    if (name && /^(?:@[\w.-]+\/)?[\w.-]+$/.test(name)) return name;
    return "Other dependencies";
  }
  return normalized.includes("/src/") ? "PayTeam source" : "Other / build runtime";
}

function add(groups, name, bytes, modules = 1, missing = 0) {
  const current = groups.get(name) ?? { group: name, renderedBytes: 0, modules: 0, missing: 0 };
  current.renderedBytes += bytes;
  current.modules += modules;
  current.missing += missing;
  groups.set(name, current);
}

const ranked = (groups) =>
  [...groups.values()].sort(
    (a, b) => b.renderedBytes - a.renderedBytes || a.group.localeCompare(b.group),
  );

export function analyzeBundle(bundle) {
  const totals = new Map();
  const chunks = [];
  for (const chunk of Object.values(bundle)) {
    if (chunk.type !== "chunk") continue;
    const groups = new Map();
    for (const [id, module] of Object.entries(chunk.modules ?? {})) {
      // Rolldown's module sizes are not final minified/compressed byte counts.
      const length = module?.renderedLength;
      const valid = Number.isFinite(length) && length >= 0;
      add(groups, moduleGroup(id), valid ? length : 0, 1, valid ? 0 : 1);
    }
    const contributors = ranked(groups);
    for (const group of contributors)
      add(totals, group.group, group.renderedBytes, group.modules, group.missing);
    chunks.push({
      file: chunk.fileName,
      entry: Boolean(chunk.isEntry),
      bytes: Buffer.byteLength(chunk.code),
      gzipBytes: gzipSync(chunk.code).length,
      groups: contributors,
    });
  }
  chunks.sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file));
  return { chunks, groups: ranked(totals) };
}

const kb = (bytes) => (bytes / 1000).toFixed(2);

export function bundleDependencyReport() {
  return {
    name: "payteam-bundle-dependency-report",
    apply: "build",
    // Read output only; do not emit files, change code, or enable sourcemaps.
    writeBundle(_options, bundle) {
      const report = analyzeBundle(bundle);
      console.log(
        "\nPayTeam dependency report: final chunk sizes and approximate retained module sizes",
      );
      console.table(
        report.chunks
          .filter((chunk) => chunk.entry || chunk.bytes >= 20000)
          .map((chunk) => ({
            chunk: chunk.file,
            "JS kB": kb(chunk.bytes),
            "Gzip kB": kb(chunk.gzipBytes),
            "Top contributors (rendered kB)": chunk.groups
              .slice(0, 6)
              .map((g) => `${g.group}: ${kb(g.renderedBytes)}`)
              .join(", "),
          })),
      );
      console.log("Package/source totals across ALL emitted JS chunks (including lazy chunks):");
      console.table(
        report.groups
          .slice(0, 25)
          .map((g) => ({
            group: g.group,
            "Rendered kB": kb(g.renderedBytes),
            modules: g.modules,
            "Missing sizes": g.missing,
          })),
      );
      if (!report.groups.some((g) => g.renderedBytes > 0) || report.groups.some((g) => g.missing)) {
        console.warn(
          "Some module-size metadata is unavailable. Do not infer precise package savings from this report.",
        );
      }
      console.log(
        "Rendered module sizes are approximate, before final chunk minification; they do not add up to final compressed bytes. Use report-route-bundles.mjs for cold-route JS/CSS totals. No font, image, WASM or API sizes are included.",
      );
    },
  };
}
