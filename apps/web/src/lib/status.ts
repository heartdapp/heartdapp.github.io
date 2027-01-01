import { version } from "../../package.json";

const DEFAULT_REPOSITORY = "heartdapp/heartdapp.github.io";
const REPOSITORY_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const SHA_PATTERN = /^[0-9a-f]{7,40}$/i;

function validRepository(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed || !REPOSITORY_PATTERN.test(trimmed)) return DEFAULT_REPOSITORY;
  const [owner, repo] = trimmed.split("/");
  if (owner === "." || owner === ".." || repo === "." || repo === "..") {
    return DEFAULT_REPOSITORY;
  }
  return trimmed;
}

function validSha(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && SHA_PATTERN.test(trimmed) ? trimmed : undefined;
}

/** What the footer shows about this build. */
export function buildStatus(
  env: { GITHUB_SHA?: string; GITHUB_REPOSITORY?: string } = process.env,
  now = new Date(),
) {
  const repository = validRepository(env.GITHUB_REPOSITORY);
  const sourceUrl = `https://github.com/${repository}`;
  const sha = validSha(env.GITHUB_SHA);
  const builtDate =
    now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  return {
    name: "heartdapp",
    version,
    commit: sha ? sha.slice(0, 7) : "dev",
    commitUrl: sha ? `${sourceUrl}/commit/${sha}` : undefined,
    builtAt: builtDate.toISOString(),
    sourceUrl,
  };
}

export const status = buildStatus();
