import { defineConfig } from "vitest/config";

// Without a file of its own, Vitest takes the one in the root, which is about every package at once.
export default defineConfig({
  test: { include: ["tests/**/*.test.ts"] },
});
