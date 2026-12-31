import type { Abi } from "viem";
import type { Address, ChainId } from "../src/index.js";

/** What an explorer says about a contract. `null` means its source is not verified there. */
export type VerifiedSource = { contractName: string; abi: Abi } | null;

export interface Lookup {
  explorer: "Etherscan" | "Sourcify" | "PulseChain explorer";
  source: VerifiedSource;
}

/** The answer format of Etherscan, which the PulseChain explorer copies. */
interface SourceResponse {
  status?: string;
  message?: string;
  /** Set by Etherscan's keyless endpoint when a request fails. */
  error?: string;
  result?: { ABI?: string; ContractName?: string }[] | string;
}

interface SourcifyResponse {
  match: string | null;
  abi?: Abi;
  compilation?: { name: string };
}

const TIMEOUT_MS = 15_000;
/** How much longer to ask once the explorers' own time is up. Shared by all contracts, so an outage ends soon. */
export const FALLBACK_BUDGET_MS = 20_000;
const NOT_VERIFIED = "Contract source code not verified";

export function parseSource(response: SourceResponse): VerifiedSource {
  const { status, message, error, result } = response;
  if (status !== "1" || !Array.isArray(result) || !result[0]) {
    const detail = typeof result === "string" ? result : (error ?? message);
    throw new Error(detail ?? "unexpected answer");
  }
  const { ABI, ContractName } = result[0];
  if (!ABI || ABI === NOT_VERIFIED) return null;
  return { contractName: ContractName ?? "", abi: JSON.parse(ABI) as Abi };
}

export function parseSourcify(response: SourcifyResponse): VerifiedSource {
  const { match, abi, compilation } = response;
  if (match === null) return null;
  if (!match || !abi || !compilation) throw new Error("unexpected answer");
  return { contractName: compilation.name, abi };
}

async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

/** Etherscan's public endpoint, which needs no API key. It speaks MCP: JSON-RPC, answered as a server-sent event. */
async function etherscan(address: Address): Promise<VerifiedSource> {
  const response = await fetchOk("https://mcp-keyless.etherscan.io/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "get_contract_source",
        arguments: { address, chainid: "1" },
      },
    }),
  });
  const body = await response.text();
  const data = body.split("\n").find((line) => line.startsWith("data:"));
  const { result, error } = JSON.parse(data?.slice(5) ?? body);
  const text = result?.content?.[0]?.text;
  if (error || !text) throw new Error(error?.message ?? "empty answer");
  return parseSource(JSON.parse(text));
}

async function sourcify(address: Address): Promise<VerifiedSource> {
  const url = `https://sourcify.dev/server/v2/contract/1/${address}?fields=abi,compilation`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // Sourcify answers 404 with `match: null` for a contract it has not verified.
  if (!response.ok && response.status !== 404) {
    throw new Error(`HTTP ${response.status}`);
  }
  return parseSourcify((await response.json()) as SourcifyResponse);
}

async function pulsechainExplorer(address: Address): Promise<VerifiedSource> {
  const url = `https://api.scan.pulsechain.com/api?module=contract&action=getsourcecode&address=${address}`;
  return parseSource((await (await fetchOk(url)).json()) as SourceResponse);
}

/** Runs `read` until it answers. Throws its last error once `deadline` has passed. */
async function retryUntil<T>(
  deadline: number,
  read: () => Promise<T>,
): Promise<T> {
  for (;;) {
    try {
      return await read();
    } catch (error) {
      const wait = 500 + Math.random() * 1000;
      if (Date.now() + wait > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/**
 * Ethereum uses Etherscan. Everyone without a key shares its limit of 20 calls a second, so when it stays busy
 * past `deadline`, Sourcify answers instead. Etherscan does not cover PulseChain, which has its own explorer.
 */
export async function getVerifiedSource(
  chainId: ChainId,
  address: Address,
  deadline: number,
): Promise<Lookup> {
  if (chainId === 369) {
    const source = await retryUntil(deadline, () =>
      pulsechainExplorer(address),
    );
    return { explorer: "PulseChain explorer", source };
  }
  if (Date.now() < deadline) {
    try {
      const source = await retryUntil(deadline, () => etherscan(address));
      return { explorer: "Etherscan", source };
    } catch {
      // Still busy or down, so ask Sourcify.
    }
  }
  const source = await retryUntil(deadline + FALLBACK_BUDGET_MS, () =>
    sourcify(address),
  );
  return { explorer: "Sourcify", source };
}
