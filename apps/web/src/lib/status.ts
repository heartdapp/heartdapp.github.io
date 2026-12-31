import { version } from "../../package.json";

const DEFAULT_REPOSITORY = "heartdapp/heartdapp.github.io";

/** What the footer shows about this build. */
export function buildStatus(
  env: { GITHUB_SHA?: string; GITHUB_REPOSITORY?: string } = process.env,
  now = new Date(),
) {
  const repository = env.GITHUB_REPOSITORY || DEFAULT_REPOSITORY;
  const sourceUrl = `https://github.com/${repository}`;
  const sha = env.GITHUB_SHA;
  return {
    name: "heartdapp",
    version,
    commit: sha?.slice(0, 7) || "dev",
    commitUrl: sha ? `${sourceUrl}/commit/${sha}` : undefined,
    builtAt: now.toISOString(),
    sourceUrl,
  };
}

export const status = buildStatus();
