import type { SiteStatus } from "@heartican/client";
import { version } from "../../package.json";

export const status: SiteStatus = {
  name: "heartican",
  version,
  commit: process.env.GITHUB_SHA?.slice(0, 7) || "dev",
  builtAt: new Date().toISOString(),
};
