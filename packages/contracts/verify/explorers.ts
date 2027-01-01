import type { Abi } from "viem";
import type { Address, ChainId } from "../src/index.js";

/** What an explorer says about a contract. `null` means its source is not verified there. */
export type VerifiedSource = {
  contractName: string;
  abi: Abi;
  /** True when Sourcify returned a partial bytecode match (`match: "match"`) instead of `"exact_match"`. */
  partial?: true;
} | null;

export interface Lookup {
  explorer: "Etherscan" | "Sourcify" | "Routescan" | "PulseChain explorer";
  source: VerifiedSource;
  /** Set when another fallback explorer also answered cleanly with no source. */
  alsoChecked?: "Sourcify";
}

/** Shared per-run state so an hourly/daily Etherscan quota cap fails fast across contracts. */
export interface ExplorerState {
  etherscanCapped?: boolean;
}

/** Thrown when an explorer reports an hourly or daily quota cap that retrying cannot clear. */
export class RateLimitCapError extends Error {}

/** The answer format of Etherscan, which Routescan and the PulseChain explorer copy. */
interface SourceResponse {
  status?: string;
  message?: string;
  /** Set by Etherscan's keyless endpoint when a request fails. */
  error?: string;
  details?: { rateLimitScope?: string; bodySnippet?: string };
  result?: { ABI?: string; ContractName?: string }[] | string;
}

interface SourcifyResponse {
  match: string | null;
  abi?: unknown;
  compilation?: { name?: unknown };
}

const TIMEOUT_MS = 15_000;
/** How much longer to ask once the explorers' own time is up. Shared by all contracts, so an outage ends soon. */
export const FALLBACK_BUDGET_MS = 45_000;
/** Maximum allowed explorer HTTP response body size (10 MB). */
export const MAX_EXPLORER_BYTES = 10 * 1024 * 1024;
const NOT_VERIFIED = "Contract source code not verified";
const VALID_ABI_TYPES = new Set([
  "function",
  "event",
  "error",
  "constructor",
  "fallback",
  "receive",
]);

function isAbiParameterLike(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const param = value as Record<string, unknown>;
  if (typeof param.type !== "string" || !param.type) return false;
  if (param.name !== undefined && typeof param.name !== "string") return false;
  if (
    param.components !== undefined &&
    (!Array.isArray(param.components) ||
      !param.components.every(isAbiParameterLike))
  ) {
    return false;
  }
  return true;
}

export function validateAbi(raw: unknown): Abi {
  if (!Array.isArray(raw)) {
    throw new Error("unexpected answer: ABI is not an array");
  }
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error("unexpected answer: malformed ABI item");
    }
    const entry = item as Record<string, unknown>;
    if (typeof entry.type !== "string" || !VALID_ABI_TYPES.has(entry.type)) {
      throw new Error(`unexpected answer: invalid ABI item type`);
    }
    if (entry.name !== undefined && typeof entry.name !== "string") {
      throw new Error("unexpected answer: invalid ABI item name");
    }
    if (
      entry.inputs !== undefined &&
      (!Array.isArray(entry.inputs) || !entry.inputs.every(isAbiParameterLike))
    ) {
      throw new Error("unexpected answer: invalid ABI item inputs");
    }
    if (
      entry.outputs !== undefined &&
      (!Array.isArray(entry.outputs) ||
        !entry.outputs.every(isAbiParameterLike))
    ) {
      throw new Error("unexpected answer: invalid ABI item outputs");
    }
  }
  return raw as Abi;
}

/** Reads an HTTP response body as UTF-8 text while enforcing a strict maximum byte limit. */
export async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const declared = response.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes) {
      await response.body?.cancel();
      throw new Error(`response exceeds ${maxBytes} bytes`);
    }
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`response exceeds ${maxBytes} bytes`);
    }
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`response exceeds ${maxBytes} bytes`);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    reader.releaseLock();
  }
}

/** Parses a JSON-RPC response from either plain JSON or WHATWG Server-Sent Events framing. */
export function parseSseJsonRpc(
  body: string,
  contentType?: string | null,
): {
  result?: { content?: { text?: string }[] };
  error?: { message?: string };
} {
  const trimmed = body.trim();
  if (
    contentType?.toLowerCase().includes("application/json") ||
    trimmed.startsWith("{")
  ) {
    return JSON.parse(trimmed) as {
      result?: { content?: { text?: string }[] };
      error?: { message?: string };
    };
  }
  const blocks = body.replace(/\r\n?/g, "\n").split(/\n\n+/);
  let fallback:
    | {
        id?: unknown;
        result?: { content?: { text?: string }[] };
        error?: { message?: string };
      }
    | undefined;
  for (const block of blocks) {
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      if (line.startsWith("data:")) {
        dataLines.push(
          line.startsWith("data: ") ? line.slice(6) : line.slice(5),
        );
      }
    }
    if (!dataLines.length) continue;
    const payload = dataLines.join("\n").trim();
    if (!payload) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      continue;
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      continue;
    }
    const msg = parsed as {
      id?: unknown;
      method?: unknown;
      result?: { content?: { text?: string }[] };
      error?: { message?: string };
    };
    // Skip JSON-RPC notifications / pings that carry neither result nor error.
    if (msg.result === undefined && msg.error === undefined) continue;
    if (msg.id === 1) return msg;
    fallback ??= msg;
  }
  if (fallback) return fallback;
  throw new Error("empty answer");
}

export function parseSource(response: SourceResponse): VerifiedSource {
  if (typeof response !== "object" || response === null) {
    throw new Error("unexpected answer");
  }
  const { status, message, error, details, result } = response;
  if (status !== "1" || !Array.isArray(result) || !result[0]) {
    const detail = typeof result === "string" ? result : (error ?? message);
    const scope = details?.rateLimitScope;
    const snippet = details?.bodySnippet;
    if (
      scope === "hourly" ||
      scope === "daily" ||
      (typeof snippet === "string" && /\b(?:hourly|daily)\b/i.test(snippet))
    ) {
      throw new RateLimitCapError(detail ?? "rate limit cap exceeded");
    }
    throw new Error(detail ?? "unexpected answer");
  }
  const first = result[0];
  if (typeof first !== "object" || first === null) {
    throw new Error("unexpected answer");
  }
  const { ABI, ContractName } = first;
  if (ABI === undefined || ABI === "" || ABI === NOT_VERIFIED) return null;
  if (typeof ABI !== "string") {
    throw new Error("unexpected answer: invalid ABI");
  }
  return {
    contractName: typeof ContractName === "string" ? ContractName : "",
    abi: validateAbi(JSON.parse(ABI)),
  };
}

export function parseSourcify(response: SourcifyResponse): VerifiedSource {
  if (typeof response !== "object" || response === null) {
    throw new Error("unexpected answer");
  }
  const { match, abi, compilation } = response;
  if (match === null) return null;
  if (
    (match !== "exact_match" && match !== "match") ||
    !compilation ||
    typeof compilation.name !== "string"
  ) {
    throw new Error("unexpected answer");
  }
  const validatedAbi = validateAbi(abi);
  return {
    contractName: compilation.name,
    abi: validatedAbi,
    ...(match === "match" ? { partial: true as const } : {}),
  };
}

async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, {
    ...init,
    redirect: "error",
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
  const body = await readBoundedText(response, MAX_EXPLORER_BYTES);
  const { result, error } = parseSseJsonRpc(
    body,
    response.headers.get("content-type"),
  );
  const text = result?.content?.[0]?.text;
  if (error || !text) throw new Error(error?.message ?? "empty answer");
  return parseSource(JSON.parse(text) as SourceResponse);
}

async function sourcify(address: Address): Promise<VerifiedSource> {
  const url = `https://sourcify.dev/server/v2/contract/1/${address}?fields=abi,compilation`;
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // Sourcify answers 404 with `match: null` for a contract it has not verified.
  if (!response.ok && response.status !== 404) {
    throw new Error(`HTTP ${response.status}`);
  }
  const body = await readBoundedText(response, MAX_EXPLORER_BYTES);
  return parseSourcify(JSON.parse(body) as SourcifyResponse);
}

async function routescan(address: Address): Promise<VerifiedSource> {
  const url = `https://api.routescan.io/v2/network/mainnet/evm/1/etherscan/api?module=contract&action=getsourcecode&address=${address}`;
  const body = await readBoundedText(await fetchOk(url), MAX_EXPLORER_BYTES);
  return parseSource(JSON.parse(body) as SourceResponse);
}

async function pulsechainExplorer(address: Address): Promise<VerifiedSource> {
  const url = `https://api.scan.pulsechain.com/api?module=contract&action=getsourcecode&address=${address}`;
  const body = await readBoundedText(await fetchOk(url), MAX_EXPLORER_BYTES);
  return parseSource(JSON.parse(body) as SourceResponse);
}

/** Runs `read` until it answers. Throws its last error once `deadline` has passed (or immediately on a quota cap). */
async function retryUntil<T>(
  deadline: number,
  read: () => Promise<T>,
): Promise<T> {
  for (;;) {
    try {
      return await read();
    } catch (error) {
      if (error instanceof RateLimitCapError) throw error;
      const wait = 500 + Math.random() * 1000;
      if (Date.now() + wait > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

export interface ExplorerClients {
  etherscan: (address: Address) => Promise<VerifiedSource>;
  sourcify: (address: Address) => Promise<VerifiedSource>;
  routescan: (address: Address) => Promise<VerifiedSource>;
  pulsechainExplorer: (address: Address) => Promise<VerifiedSource>;
}

const DEFAULT_CLIENTS: ExplorerClients = {
  etherscan,
  sourcify,
  routescan,
  pulsechainExplorer,
};

/**
 * Ethereum uses Etherscan first. Everyone without a key shares its limit, so when it hits an hourly/daily cap
 * or stays busy past `deadline`, Sourcify answers next and Routescan fills any Sourcify gaps or outages.
 * Etherscan does not cover PulseChain, which has its own explorer.
 */
export async function getVerifiedSource(
  chainId: ChainId,
  address: Address,
  deadline: number,
  state?: ExplorerState,
  clients: ExplorerClients = DEFAULT_CLIENTS,
): Promise<Lookup> {
  if (chainId === 369) {
    const source = await retryUntil(deadline, () =>
      clients.pulsechainExplorer(address),
    );
    return { explorer: "PulseChain explorer", source };
  }
  if (!state?.etherscanCapped && Date.now() < deadline) {
    try {
      const source = await retryUntil(deadline, () =>
        clients.etherscan(address),
      );
      return { explorer: "Etherscan", source };
    } catch (error) {
      if (error instanceof RateLimitCapError && state) {
        state.etherscanCapped = true;
      }
      // Still busy, capped, or down, so fall back to Sourcify and Routescan.
    }
  }
  const fallbackDeadline = deadline + FALLBACK_BUDGET_MS;
  let sourcifyChecked = false;
  let sourcifyError: unknown;
  try {
    const source = await retryUntil(fallbackDeadline, () =>
      clients.sourcify(address),
    );
    if (source) return { explorer: "Sourcify", source };
    sourcifyChecked = true;
  } catch (error) {
    sourcifyError = error;
  }
  try {
    const source = await retryUntil(fallbackDeadline, () =>
      clients.routescan(address),
    );
    return {
      explorer: "Routescan",
      source,
      ...(source === null && sourcifyChecked
        ? { alsoChecked: "Sourcify" as const }
        : {}),
    };
  } catch (routescanError) {
    if (sourcifyChecked) return { explorer: "Sourcify", source: null };
    throw routescanError ?? sourcifyError;
  }
}
