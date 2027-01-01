import { beforeAll, describe, expect, test } from "vitest";

import { type AuditReport, auditChain } from "./audit.js";
import type { AuditedChain } from "./chains.js";

const BLOCKLIST_URL =
  "https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/main/src/config.json";

/** MetaMask's phishing list. The audit fails rather than run without it. */
async function loadBlocklist(): Promise<ReadonlySet<string>> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(BLOCKLIST_URL, {
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { blacklist } = (await response.json()) as { blacklist: string[] };
      if (blacklist.length < 10_000) throw new Error("the list is truncated");
      return new Set(
        blacklist.map((domain) => domain.toLowerCase().replace(/\.+$/, "")),
      );
    } catch (cause) {
      if (attempt === 3)
        throw new Error("could not load the phishing blocklist", { cause });
    }
  }
}

const BROWSER_ORIGIN = "https://heartdapp.github.io";

/** Register the live audit of one chain, with one test per default endpoint. */
export function auditLive(chain: AuditedChain): void {
  describe(`${chain.name} RPC security audit`, () => {
    let report: AuditReport;
    beforeAll(async () => {
      report = await auditChain(chain, {
        blocklist: await loadBlocklist(),
        corsOrigin: BROWSER_ORIGIN,
      });
    }, 240_000);

    test("enough endpoints answered to check them against each other", () => {
      expect(report.problems).toEqual([]);
    });

    test.for(chain.registry.map(({ url }) => url))(
      "%s returns nothing malicious",
      (url, context) => {
        const result = report.endpoints.find((entry) => entry.url === url);
        expect(result?.malicious).toEqual([]);
        if (result?.unanswered.length)
          console.warn(
            `${url} left unanswered:\n  ${result.unanswered.join("\n  ")}`,
          );
        if (!result?.audited) {
          console.log(`::warning::RPC audit could not reach ${url}`);
          context.skip("unreachable, so its data was not checked");
        }
      },
    );
  });
}
