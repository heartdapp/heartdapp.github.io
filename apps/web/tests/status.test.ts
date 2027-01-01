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

  it("validates GITHUB_REPOSITORY, GITHUB_SHA, and invalid Date (G2-8)", () => {
    const validSha = "33f9487f47cf7cf921b32493e93dcb03b9878659";
    // Trims valid values.
    expect(
      buildStatus(
        { GITHUB_SHA: `  ${validSha}  `, GITHUB_REPOSITORY: " org/repo.js " },
        NOW,
      ),
    ).toMatchObject({
      commit: "33f9487",
      commitUrl: `https://github.com/org/repo.js/commit/${validSha}`,
      sourceUrl: "https://github.com/org/repo.js",
    });

    // Rejects malformed repositories and path traversal.
    for (const badRepo of [
      "https://github.com/org/repo",
      "   ",
      "../../other/repo",
      "owner/..",
      "../repo",
      "a/b/c",
      "owner/repo?x=1",
    ]) {
      expect(
        buildStatus({ GITHUB_REPOSITORY: badRepo }, NOW).sourceUrl,
        badRepo,
      ).toBe("https://github.com/heartdapp/heartdapp.github.io");
    }

    // Rejects malformed SHAs.
    for (const badSha of [
      "   ",
      "main?x=1",
      "123456",
      "g".repeat(40),
      "a".repeat(41),
    ]) {
      const built = buildStatus({ GITHUB_SHA: badSha }, NOW);
      expect(built.commit, badSha).toBe("dev");
      expect(built.commitUrl, badSha).toBeUndefined();
    }

    // Never throws RangeError on an invalid Date.
    const fallback = buildStatus({}, new Date("not-a-date"));
    expect(Number.isNaN(Date.parse(fallback.builtAt))).toBe(false);
  });
});
