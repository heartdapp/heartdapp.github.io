/**
 * Checks every contract in the index against two RPC endpoints and a block explorer, and whether each token and
 * protocol contract is the project's own.
 * Exits with 1 if anything differs or could not be checked. With `--allow-outage`, tolerates bounded transient
 * explorer/origin outages only when two-operator on-chain verification succeeded and contracts were verified on
 * every chain.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Abi } from "viem";
import * as abis from "../src/abis/index.js";
import {
  type Address,
  type ChainId,
  type Contract,
  chains,
  contracts,
  getToken,
  type Token,
  tokenList,
} from "../src/index.js";
import { compareBytecode } from "./bytecode.js";
import { compareOnchain, compareSource } from "./compare.js";
import {
  type ExplorerState,
  FALLBACK_BUDGET_MS,
  getVerifiedSource,
  type Lookup,
} from "./explorers.js";
import {
  type OnchainState,
  REQUIRED_ONCHAIN_OPERATORS,
  readContracts,
  rpcUrls,
  WrongChainError,
} from "./onchain.js";
import {
  compareOrigin,
  findOrigins,
  isAllowedListedOn,
  keyOf,
  LinksDisagreementError,
  type MissingSources,
  needsOrigin,
  readLinks,
  readList,
  readPage,
  relevantMissingSources,
  type Sources,
  UnsafeUrlError,
} from "./origin.js";

/** Requests in flight per explorer, kept low because Etherscan's limit is shared with other people. */
const EXPLORER_CONCURRENCY = 3;
/** How long to keep retrying a busy explorer. */
const EXPLORER_BUDGET_MS = 45_000;

const abiByExport = new Map<string, Abi>(Object.entries(abis));

export function abiOf({ abi }: Pick<Contract, "abi">): Abi {
  const found = abiByExport.get(`${abi}Abi`);
  if (!found) throw new Error(`Unknown ABI export: ${abi}Abi`);
  return found;
}

export interface Report {
  problems: string[];
  unchecked: string[];
  /** Which explorers answered. */
  explorers: string[];
  /** What confirms that it is the project's own. */
  origin?: string;
}

export interface OriginCheckData {
  origins: Map<string, string>;
  sources: Sources;
  missing: MissingSources;
  hardPageErrors: Map<string, string>;
  hardChainErrors: Partial<Record<ChainId, string[]>>;
}

export interface ChainCheckResult {
  chainId: ChainId;
  total: number;
  verified: number;
  failed: number;
  unchecked: number;
  onchainOperators: number;
  expectedOperators: number;
}

export interface ExitDecision {
  exitCode: 0 | 1;
  reasons: string[];
}

const reason = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";

/** Verifies `tokens.json` and `contracts.json` ERC-20 parity and matching names inside `verify:contracts`. */
export function checkTokenParity(
  chainId: ChainId,
  list: readonly Contract[],
  reports: readonly Report[],
  tokens: readonly Token[] = tokenList.tokens,
): string[] {
  const chainTokens = new Map<string, Token>();
  const extraTokenProblems: string[] = [];
  for (const token of tokens) {
    if (token.chainId !== chainId) continue;
    const addr = token.address.toLowerCase();
    if (chainTokens.has(addr)) {
      extraTokenProblems.push(`tokens.json has duplicate ${chainId}:${addr}`);
    }
    chainTokens.set(addr, token);
  }

  const seenErc20 = new Set<string>();
  list.forEach((contract, index) => {
    const report = reports[index];
    if (!report || contract.type !== "erc20") return;
    const addr = contract.address.toLowerCase();
    seenErc20.add(addr);
    const token = chainTokens.get(addr);
    if (!token) {
      report.problems.push("missing from tokens.json");
    } else if (token.name !== contract.name) {
      report.problems.push(
        `tokens.json name is ${JSON.stringify(token.name)}, expected ${JSON.stringify(contract.name)}`,
      );
    }
  });

  for (const [addr, token] of chainTokens) {
    if (!seenErc20.has(addr)) {
      extraTokenProblems.push(
        `tokens.json lists ${token.symbol} (${addr}) which is missing from contracts.json`,
      );
    }
  }
  return extraTokenProblems;
}

export async function checkOnchain(
  chainId: ChainId,
  list: Contract[],
  reports: Report[],
  reader: (
    url: string,
    id: ChainId,
    contracts: Contract[],
  ) => Promise<OnchainState[]> = readContracts,
  urls: readonly string[] = rpcUrls[chainId],
  requiredOperators: number = Math.min(REQUIRED_ONCHAIN_OPERATORS, urls.length),
): Promise<{
  succeededOperators: number;
  expectedOperators: number;
  skippedOperators: string[];
}> {
  let succeededOperators = 0;
  let nextIndex = 0;
  const transientErrors: string[] = [];

  const tryOperator = async (url: string): Promise<boolean> => {
    const { host } = new URL(url);
    let states: OnchainState[];
    try {
      states = await reader(url, chainId, list);
    } catch (error) {
      // Wrong-chain RPC is ALWAYS a hard problem, never an outage or masked by fallback.
      if (error instanceof WrongChainError) {
        for (const report of reports) {
          report.problems.push(`${host}: ${reason(error)}`);
        }
        return false;
      }
      transientErrors.push(`${host}: ${reason(error)}`);
      return false;
    }

    succeededOperators += 1;
    // Comparison logic runs outside the RPC I/O try/catch so comparison bugs/exceptions are ALWAYS hard problems.
    list.forEach((contract, index) => {
      const report = reports[index];
      if (!report) return;
      try {
        const token = getToken(chainId, contract.address);
        const state = states[index] ?? {};
        for (const problem of [
          ...compareOnchain(contract, token, state),
          ...compareBytecode(contract, abiOf(contract), state.code),
        ]) {
          report.problems.push(`${host}: ${problem}`);
        }
      } catch (error) {
        report.problems.push(`${host}: comparison error: ${reason(error)}`);
      }
    });
    return true;
  };

  const worker = async () => {
    while (nextIndex < urls.length) {
      const url = urls[nextIndex++];
      if (!url) break;
      if (await tryOperator(url)) return;
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(requiredOperators, urls.length) }, worker),
  );

  // Only mark contracts unchecked for transient transport errors if we could not meet the
  // required multi-operator quorum across the audited pool.
  if (succeededOperators < requiredOperators) {
    for (const transient of transientErrors) {
      for (const report of reports) {
        report.unchecked.push(transient);
      }
    }
  }

  return {
    succeededOperators,
    expectedOperators: requiredOperators,
    skippedOperators:
      succeededOperators >= requiredOperators ? transientErrors : [],
  };
}

export async function checkExplorer(
  chainId: ChainId,
  list: Contract[],
  reports: Report[],
  lookupFn: (
    id: ChainId,
    address: Address,
    deadline: number,
    state?: ExplorerState,
  ) => Promise<Lookup> = getVerifiedSource,
  budgetMs = EXPLORER_BUDGET_MS,
): Promise<void> {
  const deadline = Date.now() + budgetMs;
  const state: ExplorerState = {};
  const answers = new Map<Address, Promise<Lookup>>();
  /** Asks once per address, because bridged tokens share an implementation. */
  const lookUp = (address: Address) => {
    const answer =
      answers.get(address) ?? lookupFn(chainId, address, deadline, state);
    answers.set(address, answer);
    return answer;
  };
  const queue = list.entries();
  const worker = async () => {
    for (const [index, contract] of queue) {
      const report = reports[index];
      if (!report) continue;
      let own: Lookup;
      let code: Lookup;
      try {
        if (Date.now() > deadline + FALLBACK_BUDGET_MS)
          throw new Error("no time left, because the others got no answer");
        own = await lookUp(contract.address);
        code = contract.implementation
          ? await lookUp(contract.implementation)
          : own;
      } catch (error) {
        report.unchecked.push(`explorer: ${reason(error)}`);
        continue;
      }

      report.explorers = [
        ...new Set(
          [own, code].flatMap(({ explorer, alsoChecked }) =>
            alsoChecked ? [alsoChecked, explorer] : [explorer],
          ),
        ),
      ];
      // Fallback explorers can lag Etherscan for some verified contracts, so when Etherscan was busy:
      // - a lone Sourcify or Routescan null proves nothing (even for `unverified: true`);
      // - a fallback null on a verified contract stays unchecked (never a false-positive FAIL);
      // - for `unverified: true`, matching nulls from BOTH Sourcify and Routescan confirm no published source.
      const gap = [own, code].find(({ explorer, source, alsoChecked }) => {
        if (source) return false;
        if (explorer === "Sourcify") return true;
        if (explorer === "Routescan") {
          return !contract.unverified || alsoChecked !== "Sourcify";
        }
        return false;
      });
      if (gap) {
        report.unchecked.push(
          gap.alsoChecked
            ? `Etherscan: busy, and neither ${gap.alsoChecked} nor ${gap.explorer} has source`
            : `Etherscan: busy, and ${gap.explorer} has no source`,
        );
        continue;
      }

      // Comparison runs outside the explorer I/O try/catch so exceptions are ALWAYS hard problems.
      try {
        for (const problem of compareSource(
          contract,
          abiOf(contract),
          own.source,
          code.source,
        )) {
          report.problems.push(`${report.explorers.join(" + ")}: ${problem}`);
        }
      } catch (error) {
        report.problems.push(
          `${report.explorers.join(" + ")}: comparison error: ${reason(error)}`,
        );
      }
    }
  };
  await Promise.all(Array.from({ length: EXPLORER_CONCURRENCY }, worker));
}

/** Both chains at once, because the originals of the copies on one are on the other. */
export async function readOrigins(
  allContracts: Contract[] = contracts,
): Promise<OriginCheckData> {
  const sources: Sources = { listed: {}, pages: new Map(), links: {} };
  const missing: MissingSources = { pages: new Map(), listed: {}, links: {} };
  const hardPageErrors = new Map<string, string>();
  const hardChainErrors: Partial<Record<ChainId, string[]>> = {};
  const chainIds: ChainId[] = [1, 369];

  const pageContracts = allContracts.filter(({ listedOn }) => listedOn);
  const urls = new Set<string>();
  for (const contract of pageContracts) {
    const url = contract.listedOn;
    if (!url) continue;
    if (!isAllowedListedOn(contract)) {
      hardPageErrors.set(
        url,
        `listedOn URL is not HTTPS on the token's own website: ${url}`,
      );
      continue;
    }
    urls.add(url);
  }

  await Promise.all([
    ...[...urls].map((url) =>
      readPage(url).then(
        (page) => {
          sources.pages.set(url, page);
        },
        (error) => {
          const host = (() => {
            try {
              return new URL(url).host;
            } catch {
              return url;
            }
          })();
          if (error instanceof UnsafeUrlError) {
            hardPageErrors.set(url, `${host}: ${reason(error)}`);
          } else {
            missing.pages.set(url, `${host}: ${reason(error)}`);
          }
        },
      ),
    ),
    ...chainIds.flatMap((chainId) => {
      const { slug } = chains[chainId];
      const list = allContracts.filter(
        (contract) => contract.chainId === chainId,
      );
      return [
        readList(chainId).then(
          (listed) => {
            sources.listed[chainId] = listed;
          },
          (error) => {
            missing.listed[chainId] =
              `CoinGecko's ${slug} list: ${reason(error)}`;
          },
        ),
        readLinks(chainId, list, abiOf).then(
          (links) => {
            sources.links[chainId] = links;
          },
          (error) => {
            if (
              error instanceof WrongChainError ||
              error instanceof LinksDisagreementError
            ) {
              const bucket = hardChainErrors[chainId] ?? [];
              bucket.push(`what ${slug} contracts name: ${reason(error)}`);
              hardChainErrors[chainId] = bucket;
            } else {
              missing.links[chainId] =
                `what ${slug} contracts name: ${reason(error)}`;
            }
          },
        ),
      ];
    }),
  ]);

  return {
    origins: findOrigins(allContracts, sources),
    sources,
    missing,
    hardPageErrors,
    hardChainErrors,
  };
}

export function checkOrigin(
  chainId: ChainId,
  list: Contract[],
  reports: Report[],
  data: OriginCheckData,
  allContracts: readonly Contract[] = contracts,
): void {
  const {
    origins: found,
    sources,
    missing,
    hardPageErrors,
    hardChainErrors,
  } = data;
  const chainHard = hardChainErrors[chainId] ?? [];
  list.forEach((contract, index) => {
    const report = reports[index];
    if (!report || !needsOrigin(contract)) return;
    for (const hard of chainHard) report.problems.push(hard);
    if (contract.listedOn) {
      const pageError = hardPageErrors.get(contract.listedOn);
      if (pageError) report.problems.push(pageError);
    }

    report.origin = found.get(keyOf(contract));
    const scopedMissing = relevantMissingSources(
      contract,
      allContracts,
      sources,
      found,
      missing,
    );
    if (scopedMissing.length) {
      report.unchecked.push(...scopedMissing);
    }
    if (report.origin || !scopedMissing.length) {
      try {
        report.problems.push(
          ...compareOrigin(
            contract,
            report.origin,
            sources.links[chainId],
            found,
          ),
        );
      } catch (error) {
        report.problems.push(`origin comparison error: ${reason(error)}`);
      }
    }
  });
}

/**
 * Enforces the release-gate floor:
 * - Always fails on any verification failure (`failed > 0`).
 * - Without `--allow-outage`, fails on any `unchecked > 0`.
 * - Even WITH `--allow-outage`, fails if two-operator on-chain verification did not complete on every chain,
 *   if 0% of contracts were verified overall, or if `unchecked` covers all contracts on any chain.
 */
export function evaluateExit(
  results: readonly ChainCheckResult[],
  { allowOutage }: { allowOutage: boolean },
): ExitDecision {
  const reasons: string[] = [];
  const totalFailed = results.reduce((sum, chain) => sum + chain.failed, 0);
  const totalUnchecked = results.reduce(
    (sum, chain) => sum + chain.unchecked,
    0,
  );
  const totalVerified = results.reduce((sum, chain) => sum + chain.verified, 0);

  if (totalFailed > 0) {
    reasons.push(`${totalFailed} contract(s) failed verification`);
  }
  if (!allowOutage && totalUnchecked > 0) {
    reasons.push(`${totalUnchecked} contract(s) could not be fully checked`);
  }
  for (const chain of results) {
    if (chain.onchainOperators < chain.expectedOperators) {
      reasons.push(
        `${chains[chain.chainId].slug}: on-chain verification collapsed to ${chain.onchainOperators}/${chain.expectedOperators} RPC operators`,
      );
    }
    if (chain.total > 0 && chain.verified === 0) {
      reasons.push(
        `${chains[chain.chainId].slug}: 0/${chain.total} contracts fully verified`,
      );
    }
  }
  if (results.some((chain) => chain.total > 0) && totalVerified === 0) {
    reasons.push("0% of contracts were verified");
  }

  return { exitCode: reasons.length > 0 ? 1 : 0, reasons };
}

async function checkChain(
  chainId: ChainId,
  originData: Promise<OriginCheckData>,
): Promise<ChainCheckResult> {
  const list = contracts.filter((contract) => contract.chainId === chainId);
  const reports = list.map(
    (): Report => ({
      problems: [],
      unchecked: [],
      explorers: [],
    }),
  );
  const extraParityProblems = checkTokenParity(chainId, list, reports);
  const [onchain] = await Promise.all([
    checkOnchain(chainId, list, reports),
    checkExplorer(chainId, list, reports),
    originData.then((data) => checkOrigin(chainId, list, reports, data)),
  ]);
  if (onchain.skippedOperators.length) {
    console.error(
      `${chains[chainId].slug}: used audited backup RPC after transient outage (${onchain.skippedOperators.join("; ")})`,
    );
  }

  const lines = [`\n${chains[chainId].slug}: ${list.length} contracts`];
  let failed = extraParityProblems.length;
  let unchecked = 0;
  for (const parityProblem of extraParityProblems) {
    lines.push(`  FAIL tokens.json parity: ${parityProblem}`);
  }
  list.forEach((contract, index) => {
    const report = reports[index];
    if (!report) return;
    if (report.problems.length) failed += 1;
    else if (report.unchecked.length) unchecked += 1;
    const status = report.problems.length
      ? "FAIL"
      : report.unchecked.length
        ? "????"
        : "ok  ";
    const by = report.explorers.join(" + ");
    const note = !by
      ? "no explorer answered"
      : contract.unverified
        ? `not verified on ${by}`
        : by;
    lines.push(
      `  ${status} ${contract.address}  ${contract.name}  (${[note, report.origin].filter(Boolean).join("; ")})`,
    );
    for (const problem of report.problems) lines.push(`         ${problem}`);
    for (const problem of report.unchecked) {
      lines.push(`         could not check ${problem}`);
    }
  });
  const verified = Math.max(0, list.length - failed - unchecked);
  lines.push(
    `  ${verified} ok, ${failed} failed, ${unchecked} not fully checked`,
  );
  console.log(lines.join("\n"));
  return {
    chainId,
    total: list.length,
    verified,
    failed,
    unchecked,
    onchainOperators: onchain.succeededOperators,
    expectedOperators: onchain.expectedOperators,
  };
}

async function main() {
  const allowOutage = process.argv.includes("--allow-outage");
  const originData = readOrigins();
  const results = await Promise.all([
    checkChain(1, originData),
    checkChain(369, originData),
  ]);
  const decision = evaluateExit(results, { allowOutage });
  const unchecked = results.reduce((sum, chain) => sum + chain.unchecked, 0);
  if (decision.exitCode !== 0) {
    for (const detail of decision.reasons) {
      console.error(`verify:contracts failed: ${detail}`);
    }
    process.exitCode = 1;
  } else if (unchecked) {
    // GitHub shows this on the run, because the job itself passes.
    console.log(
      `::warning::${unchecked} contracts could not be fully checked, because an endpoint or explorer did not answer`,
    );
  }
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}
