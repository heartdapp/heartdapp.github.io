export type SiteStatus = {
  name: string;
  version: string;
  commit: string;
  builtAt: string;
};

const FIELDS = ["name", "version", "commit", "builtAt"] as const;

export function parseSiteStatus(value: unknown): SiteStatus {
  if (typeof value !== "object" || value === null) {
    throw new Error("status.json is not an object");
  }
  const record = value as Record<string, unknown>;
  for (const field of FIELDS) {
    if (typeof record[field] !== "string") {
      throw new Error(`status.json is missing "${field}"`);
    }
  }
  return value as SiteStatus;
}

/** Resolves status.json under the site root, keeping any GitHub Pages base path. */
export function statusUrl(siteUrl: string): URL {
  return new URL(
    "status.json",
    siteUrl.endsWith("/") ? siteUrl : `${siteUrl}/`,
  );
}

export async function fetchSiteStatus(
  siteUrl: string,
  signal?: AbortSignal,
): Promise<SiteStatus> {
  const response = await fetch(statusUrl(siteUrl), { signal });
  if (!response.ok) {
    throw new Error(`${response.url} returned ${response.status}`);
  }
  return parseSiteStatus(await response.json());
}
