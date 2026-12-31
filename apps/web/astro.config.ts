import react from "@astrojs/react";
import { defineConfig } from "astro/config";

// The deploy workflow sets both from the repository's GitHub Pages settings, so
// project sites (/repo), user sites (/) and custom domains all work.
export default defineConfig({
  site: process.env.SITE_URL || undefined,
  base: process.env.BASE_PATH || "/",
  output: "static",
  integrations: [react()],
  server: { port: 5555 },
  // Inlining the CSS saves a render-blocking request.
  build: { inlineStylesheets: "always" },
});
