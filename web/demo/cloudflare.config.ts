import { defineConfig } from "cf/config";

// The Worker that serves the demo (demo.farmslicer.com): Workers static
// assets, no script. CI builds dist/demo and deploys it (`bun run deploy`).
// wrangler.jsonc serves the same build locally; keep them in step.
export default defineConfig({
  worker: {
    name: "farmslicer-demo",
    compatibilityDate: "2026-12-09",
    // The hostname is set up outside this repo, and is the only way in.
    workersDev: false,
    previewUrls: false,
    assets: {
      // The app's pages (/jobs, /prints/…) are all index.html.
      notFoundHandling: "single-page-application",
    },
  },
});
