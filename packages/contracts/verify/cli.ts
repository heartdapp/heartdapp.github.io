/**
 * Checks every contract in the index against two RPC endpoints and a block explorer.
 * Exits with 1 if anything differs or could not be checked.
 */
import type { Abi } from "viem";
import * as abis from "../src/abis/index.js";
import {
  type ChainId,
  type Contract,
  chains,
  contracts,
  getToken,
} from "../src/index.js";
import { compareOnchain, compareSource } from "./compare.js";
import { getVerifiedSource } from "./explorers.js";
import { readContracts, rpcUrls } from "./onchain.js";

/** Requests in flight per explorer, kept low because Etherscan's limit is shared with other people. */
const EXPLORER_CONCURRENCY = 3;
/** How long to keep retrying a busy explorer. */
const EXPLORER_BUDGET_MS = 45_000;

const abiByExport = new Map<string, Abi>(Object.entries(abis));

interface Report {
  problems: string[];
  unchecked: string[];
  /** Which explorers answered. */
  explorers: string[];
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
          for (const problem of compareOnchain(
            contract,
            token,
            states[index] ?? {},
          )) {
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
  const queue = list.entries();
  const worker = async () => {
    for (const [index, contract] of queue) {
      const report = reports[index];
      if (!report) continue;
      try {
        const own = await getVerifiedSource(
          chainId,
          contract.address,
          deadline,
        );
        const code = contract.implementation
          ? await getVerifiedSource(chainId, contract.implementation, deadline)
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
        const abi = abiByExport.get(`${contract.abi}Abi`) ?? [];
        for (const problem of compareSource(
          contract,
          abi,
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

async function checkChain(chainId: ChainId): Promise<boolean> {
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
    const by = report.explorers.join(" + ") || "no explorer";
    const note = contract.unverified ? `not verified on ${by}` : by;
    lines.push(`  ${status} ${contract.address}  ${contract.name}  (${note})`);
    for (const problem of report.problems) lines.push(`         ${problem}`);
    for (const problem of report.unchecked) {
      lines.push(`         could not check ${problem}`);
    }
  });
  lines.push(
    `  ${list.length - failed - unchecked} ok, ${failed} failed, ${unchecked} not fully checked`,
  );
  console.log(lines.join("\n"));
  return failed + unchecked === 0;
}

const passed = await Promise.all([checkChain(1), checkChain(369)]);
if (passed.includes(false)) process.exitCode = 1;
