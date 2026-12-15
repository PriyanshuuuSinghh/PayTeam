import express from "express";
import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { backendRoot } from "./config/env.js";

export function frontendHandler(root = path.resolve(backendRoot, "../frontend/dist")) {
  const index = path.join(root, "index.html");
  accessSync(index, constants.R_OK);
  if (!statSync(index).isFile()) throw new Error("Invalid frontend build");

  const files = express.static(root, { redirect: false, index: false });
  return (req, res, next) => {
    if (!["GET", "HEAD"].includes(req.method) || /^\/api(?:\/|$)/i.test(req.path)) {
      return next();
    }
    files(req, res, (error) => {
      if (error) return next(error);
      // Only browser navigations should receive the React shell.
      if (!req.get("Accept")?.includes("text/html") || !req.accepts("html") ||
          req.path.startsWith("/assets/") || path.extname(req.path) ||
          req.path.split("/").some((segment) => segment.startsWith("."))) {
        return next();
      }
      res.set("Cache-Control", "no-cache");
      return res.sendFile(index);
    });
  };
}
