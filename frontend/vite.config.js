import path from "path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { bundleDependencyReport } from "./scripts/bundle-dependency-report.mjs";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), ...(process.env.PAYTEAM_BUNDLE_REPORT === "1" ? [bundleDependencyReport()] : [])],
  build: { manifest: true },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
    dedupe: ["react", "react-dom"],
  },
});
