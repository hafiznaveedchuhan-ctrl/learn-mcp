/**
 * Step 10, Phase B: how the WORKER is built (cf dev, cf build, cf deploy), with
 * Cloudflare's Vite plugin 2.x, which reads cloudflare.config.ts.
 *
 * The widgets have their OWN Vite config (widgets/vite.config.ts), which
 * widgets/build.ts passes explicitly, so this file never builds a widget.
 */
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare()],
  // Local dev serves on 8787, the origin BETTER_AUTH_URL uses in development mode
  // (cloudflare.config.ts). strictPort fails loudly instead of moving to another
  // port, where sign-in would break.
  server: { port: 8787, strictPort: true },
  resolve: {
    // Some dependencies import "zod" and others "zod/v4". Without this alias the
    // bundle gets two copies of Zod and the Worker fails at startup with
    // "ZodLazy is not a constructor" (step 09's wrangler.jsonc had the same alias).
    alias: { "zod/v4": "zod" },
  },
});
