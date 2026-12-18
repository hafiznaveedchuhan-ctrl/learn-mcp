/**
 * Step 09, Phase B: how ONE widget is bundled.
 *
 * widgets/build.ts calls Vite once per widget folder with this config, so
 * each widget becomes ONE self-contained HTML file: React, ext-apps' App and
 * the widget's own code and CSS are all inlined by vite-plugin-singlefile.
 * The host renders it in a sandboxed iframe whose CSP blocks outside scripts,
 * so nothing may be loaded from a CDN or any other URL
 * (.claude/skills/build-mcp-app/references/iframe-sandbox.md).
 */
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  plugins: [react(), viteSingleFile()],
  // Relative asset paths: the HTML is served as a ui:// resource, not from a web root.
  base: "./",
  logLevel: "warn",
  build: {
    // Everything inline, never a separate asset file.
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    cssCodeSplit: false,
    // No source map: it would only add size to a file the host loads in every chat.
    sourcemap: false,
    emptyOutDir: true,
  },
});
