import { defineConfig } from "vitest/config";

/** The live RPC audit. Each chain runs in its own worker thread, and its endpoints are checked at once. */
export default defineConfig({
  test: { include: ["audit/**/*.audit.ts"], pool: "threads" },
});
