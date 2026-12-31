import { describe, expect, it } from "vitest";
import { version } from "../package.json";
import { buildStatus } from "../src/lib/status";

const NOW = new Date("2026-12-31T18:56:18.008Z");

describe("build status", () => {
  it("falls back to dev and the default repository locally", () => {
    expect(buildStatus({}, NOW)).toEqual({
      name: "heartdapp",
      version,
      commit: "dev",
      commitUrl: undefined,
      builtAt: "2026-12-31T18:56:18.008Z",
      sourceUrl: "https://github.com/heartdapp/heartdapp.github.io",
    });
  });

  it("links the commit to the repository being built", () => {
    const sha = "33f9487f47cf7cf921b32493e93dcb03b9878659";
    expect(
      buildStatus({ GITHUB_SHA: sha, GITHUB_REPOSITORY: "someone/fork" }, NOW),
    ).toEqual({
      name: "heartdapp",
      version,
      commit: "33f9487",
      commitUrl: `https://github.com/someone/fork/commit/${sha}`,
      builtAt: "2026-12-31T18:56:18.008Z",
      sourceUrl: "https://github.com/someone/fork",
    });
  });
});
