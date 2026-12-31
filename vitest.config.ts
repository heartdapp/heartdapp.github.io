import { defineConfig } from "vitest/config";

/** Runs every package's tests at once, for one coverage number. `bun run test` runs each package by itself. */
export default defineConfig({
  test: {
    projects: ["apps/*", "packages/*"],
    coverage: {
      // Not v8, which slows down everything that runs. Demo's mock chains then take minutes.
      provider: "istanbul",
      // Also counts files that no test loads.
      include: ["{apps,packages}/*/src/**/*.{ts,tsx}"],
      // Codecov reads the second one, and .github/reports.mjs the third.
      reporter: ["text-summary", "lcovonly", "json-summary"],
    },
  },
});
