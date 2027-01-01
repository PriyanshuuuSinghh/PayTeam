import express from "express";
import helmet from "helmet";
import { accessSync, constants, statSync, readFileSync } from "node:fs";
import path from "node:path";
import { backendRoot } from "./config/env.js";

// Every SPA entry can navigate to KYC. Keep Helmet's defaults for APIs and assets.
const shellPolicy = helmet.contentSecurityPolicy({
  directives: {
    scriptSrc: ["'self'", "'wasm-unsafe-eval'"], // Local MediaPipe detector
    imgSrc: ["'self'", "data:", "blob:", "https://inspay.in/uploads/brands/"], // Selfie and BBPS issuer logos
    mediaSrc: ["'self'", "blob:"], // Recorded video preview
  },
});

export function frontendHandler(root = path.resolve(backendRoot, "../frontend/dist")) {
  const index = path.join(root, "index.html");
  accessSync(index, constants.R_OK);
  if (!statSync(index).isFile()) throw new Error("Invalid frontend build");

  let versioned = new Set();
  try {
    const manifest = JSON.parse(readFileSync(path.join(root, ".vite/manifest.json"), "utf8"));
    versioned = new Set(Object.values(manifest).flatMap(entry =>
      [entry.file, ...(entry.css ?? []), ...(entry.assets ?? [])]));
  } catch {
    // Older builds without a manifest use normal conditional caching.
  }

  const files = express.static(root, {
    redirect: false,
    index: false,
    setHeaders(res, filename) {
      const relative = path.relative(root, filename).split(path.sep).join("/");
      // Vite's content-hashed output is safe across deployments; public
      // filenames and the navigation shell must remain revalidatable.
      if (versioned.has(relative) && /^assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2?|png|jpe?g|webp|avif|svg)$/i.test(relative)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      }
    },
  });
  return (req, res, next) => {
    if (!["GET", "HEAD"].includes(req.method) || /^\/api(?:\/|$)/i.test(req.path)) {
      return next();
    }
    const sendShell = () => shellPolicy(req, res, (error) => {
      if (error) return next(error);
      res.set("Cache-Control", "no-cache");
      return res.sendFile(index);
    });
    if (req.path === "/index.html") return sendShell();
    files(req, res, (error) => {
      if (error) return next(error);
      // Only browser navigations should receive the React shell.
      if (!req.get("Accept")?.includes("text/html") || !req.accepts("html") ||
          req.path.startsWith("/assets/") || path.extname(req.path) ||
          req.path.split("/").some((segment) => segment.startsWith("."))) {
        return next();
      }
      return sendShell();
    });
  };
}
