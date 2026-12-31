/**
 * Checks every contract in the index against two RPC endpoints and a block explorer, and whether each token is the
 * project's own.
 * Exits with 1 if anything differs or could not be checked. With `--allow-outage`, only if anything differs.
 */
import type { Abi } from "viem";
import * as abis from "../src/abis/index.js";
import {
  type Address,
  type ChainId,
  type Contract,
  chains,
  contracts,
  getToken,
} from "../src/index.js";
import { compareBytecode } from "./bytecode.js";
import { compareOnchain, compareSource } from "./compare.js";
import {
  FALLBACK_BUDGET_MS,
  getVerifiedSource,
  type Lookup,
} from "./explorers.js";
import { readContracts, rpcUrls } from "./onchain.js";
import {
  compareOrigin,
  findOrigins,
  isToken,
  readLinks,
  readList,
  readPage,
  type Sources,
} from "./origin.js";

/** Requests in flight per explorer, kept low because Etherscan's limit is shared with other people. */
const EXPLORER_CONCURRENCY = 3;
/** How long to keep retrying a busy explorer. */
const EXPLORER_BUDGET_MS = 45_000;
const allowOutage = process.argv.includes("--allow-outage");

const abiByExport = new Map<string, Abi>(Object.entries(abis));
const abiOf = ({ abi }: Contract) => abiByExport.get(`${abi}Abi`) ?? [];

interface Report {
  problems: string[];
  unchecked: string[];
  /** Which explorers answered. */
  explorers: string[];
  /** What confirms that it is the project's own. */
  origin?: string;
}

const reason = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0];

async function checkOnchain(
  chainId: ChainId,
  list: Contract[],
  reports: Report[],
): Promise<void> {
  await Promise.all(
    rpcUrls[chainId].map(async (url) => {
      const { host } = new URL(url);
      try {
        const states = await readContracts(url, chainId, list);
        list.forEach((contract, index) => {
          const token = getToken(chainId, contract.address);
          const state = states[index] ?? {};
          for (const problem of [
            ...compareOnchain(contract, token, state),
            ...compareBytecode(contract, abiOf(contract), state.code),
          ]) {
            reports[index]?.problems.push(`${host}: ${problem}`);
          }
        });
      } catch (error) {
        for (const report of reports) {
          report.unchecked.push(`${host}: ${reason(error)}`);
        }
      }
    }),
  );
}

async function checkExplorer(
  chainId: ChainId,
  list: Contract[],
  reports: Report[],
): Promise<void> {
  const deadline = Date.now() + EXPLORER_BUDGET_MS;
  const answers = new Map<Address, Promise<Lookup>>();
  /** Asks once per address, because bridged tokens share an implementation. */
  const lookUp = (address: Address) => {
    const answer =
      answers.get(address) ?? getVerifiedSource(chainId, address, deadline);
    answers.set(address, answer);
    return answer;
  };
  const queue = list.entries();
  const worker = async () => {
    for (const [index, contract] of queue) {
      const report = reports[index];
      if (!report) continue;
      try {
        if (Date.now() > deadline + FALLBACK_BUDGET_MS)
          throw new Error("no time left, because the others got no answer");
        const own = await lookUp(contract.address);
        const code = contract.implementation
          ? await lookUp(contract.implementation)
          : own;
        report.explorers = [...new Set([own.explorer, code.explorer])];
        // Sourcify lacks some contracts that Etherscan has verified, so a gap there proves nothing.
        const gap = [own, code].some(
          ({ explorer, source }) => explorer === "Sourcify" && !source,
        );
        if (gap && !contract.unverified) {
          report.unchecked.push("Etherscan: busy, and Sourcify has no source");
          continue;
        }
        for (const problem of compareSource(
          contract,
          abiOf(contract),
          own.source,
          code.source,
        )) {
          report.problems.push(`${report.explorers.join(" + ")}: ${problem}`);
        }
      } catch (error) {
        report.unchecked.push(`explorer: ${reason(error)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: EXPLORER_CONCURRENCY }, worker));
}

/** Both chains at once, because the originals of the copies on one are on the other. */
async function readOrigins() {
  const sources: Sources = { listed: {}, pages: new Map(), links: {} };
  const missing: string[] = [];
  const chainIds: ChainId[] = [1, 369];
  const urls = new Set(contracts.flatMap(({ listedOn }) => listedOn ?? []));
  await Promise.all([
    ...[...urls].map((url) =>
      readPage(url).then(
        (page) => {
          sources.pages.set(url, page);
        },
        (error) => missing.push(`${new URL(url).host}: ${reason(error)}`),
      ),
    ),
    ...chainIds.flatMap((chainId) => {
      const { slug } = chains[chainId];
      const list = contracts.filter((contract) => contract.chainId === chainId);
      return [
        readList(chainId).then(
          (listed) => {
            sources.listed[chainId] = listed;
          },
          (error) => missing.push(`CoinGecko's ${slug} list: ${reason(error)}`),
        ),
        readLinks(chainId, list, abiOf).then(
          (links) => {
            sources.links[chainId] = links;
          },
          (error) =>
            missing.push(`what ${slug} contracts name: ${reason(error)}`),
        ),
      ];
    }),
  ]);
  return { origins: findOrigins(contracts, sources), sources, missing };
}
const origins = readOrigins();

async function checkOrigin(
  chainId: ChainId,
  list: Contract[],
  reports: Report[],
): Promise<void> {
  const { origins: found, sources, missing } = await origins;
  list.forEach((contract, index) => {
    const report = reports[index];
    if (!report || !isToken(contract)) return;
    report.origin = found.get(`${chainId}_${contract.address}`);
    // Without everything to go by, not finding it proves nothing.
    if (missing.length && !report.origin) report.unchecked.push(...missing);
    else
      report.problems.push(
        ...compareOrigin(contract, report.origin, sources.links[chainId]),
      );
  });
}

async function checkChain(chainId: ChainId) {
  const list = contracts.filter((contract) => contract.chainId === chainId);
  const reports = list.map(
    (): Report => ({
      problems: [],
      unchecked: [],
      explorers: [],
    }),
  );
  await Promise.all([
    checkOnchain(chainId, list, reports),
    checkExplorer(chainId, list, reports),
    checkOrigin(chainId, list, reports),
  ]);

  const lines = [`\n${chains[chainId].slug}: ${list.length} contracts`];
  let failed = 0;
  let unchecked = 0;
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
  lines.push(
    `  ${list.length - failed - unchecked} ok, ${failed} failed, ${unchecked} not fully checked`,
  );
  console.log(lines.join("\n"));
  return { failed, unchecked };
}

const results = await Promise.all([checkChain(1), checkChain(369)]);
const failed = results.reduce((sum, chain) => sum + chain.failed, 0);
const unchecked = results.reduce((sum, chain) => sum + chain.unchecked, 0);
if (failed || (unchecked && !allowOutage)) process.exitCode = 1;
// GitHub shows this on the run, because the job itself passes.
else if (unchecked) {
  console.log(
    `::warning::${unchecked} contracts could not be fully checked, because an endpoint or explorer did not answer`,
  );
}
