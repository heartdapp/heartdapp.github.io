/**
 * Pin `"latest"` to a block every endpoint that may serve the call holds.
 *
 * Ported from `@bloxwap/smart-hyperevm` `transport/_pin.ts` at 092b8f9.
 * @module
 */

import { parseQuantity, toHexQuantity } from "./quantity.js";

/** Without a head this recent, nothing pins. */
export const DEFAULT_PIN_FRESH_MS = 1_000;

/** Options for `pinLatest`. */
export interface PinLatestOptions {
  /**
   * Pin only while some endpoint's head was seen in the last this many milliseconds.
   * Older heads still count as blocks their endpoints hold. Default: 1000.
   */
  freshMs?: number | undefined;
  /**
   * Answer the probe method locally with the block a pinned `"latest"` would use, when one exists.
   * Answers are monotonic until an observed reorganization. Default: true.
   */
  blockNumber?: boolean | undefined;
}

/** Resolved `pinLatest` settings. */
export interface PinConfig {
  enabled: boolean;
  freshMs: number;
  blockNumber: boolean;
}

/** A block to pin to, and the endpoints known to hold it. */
export interface PinTarget {
  readonly block: number;
  readonly holders: ReadonlySet<string>;
}

/** What the pin reads from the pool. */
export interface PinSource {
  /** Visit every head seen in the last `maxAgeMs`, capped at the pool's `staleMs`. */
  forEachHead: (
    maxAgeMs: number,
    visit: (id: string, head: number, ageMs: number, trusted: boolean) => void,
  ) => void;
  /** Blocks behind the highest servable head that still pin. */
  maxLag: number;
  /** True when `id` may serve `method` now. */
  servable: (id: string, method: string) => boolean;
}

export function resolvePin(value: boolean | PinLatestOptions | undefined): PinConfig {
  const options = typeof value === "object" && value !== null ? value : {};
  const freshMs = options.freshMs ?? DEFAULT_PIN_FRESH_MS;
  if (!Number.isFinite(freshMs) || freshMs < 0) {
    throw new Error(`smart-rpc pin.freshMs must be a finite number, 0 or more, got ${String(freshMs)}.`);
  }
  return {
    enabled: value !== false,
    freshMs,
    blockNumber: options.blockNumber ?? true,
  };
}

/** Where a method carries its block tag, whether an omitted tag means `"latest"`, and whether it reads state. */
const BLOCK_SLOTS: ReadonlyMap<string, { index: number; implied: boolean; state: boolean }> = /* @__PURE__ */ new Map([
  ["eth_call", { index: 1, implied: true, state: true }],
  ["eth_getBalance", { index: 1, implied: true, state: true }],
  ["eth_getCode", { index: 1, implied: true, state: true }],
  ["eth_getTransactionCount", { index: 1, implied: true, state: true }],
  ["eth_getStorageAt", { index: 2, implied: true, state: true }],
  ["eth_estimateGas", { index: 1, implied: false, state: true }],
  ["eth_getBlockByNumber", { index: 0, implied: false, state: false }],
  ["eth_feeHistory", { index: 1, implied: false, state: false }],
]);

/** True when rewriting `"latest"` to a numeric block requires state pinning (`endpoint.pinning`). */
export function isStatePinMethod(method: string): boolean {
  return BLOCK_SLOTS.get(method)?.state === true || method === "eth_getProof";
}

/**
 * `params` with every `"latest"`, given or implied, replaced by `block`. A copy, never the caller's object.
 * Returns `params` itself when nothing changes.
 */
export function pinParams(method: string, params: unknown, block: number): unknown {
  if (!Array.isArray(params)) return params;
  if (method === "eth_getLogs") return pinLogs(params, block);
  const slot = BLOCK_SLOTS.get(method);
  if (!slot || params.length < slot.index) return params;
  const tag: unknown = params[slot.index];
  const pinned = tag === undefined ? (slot.implied ? toHexQuantity(block) : undefined) : pinTag(tag, block);
  if (pinned === undefined) return params;
  const next = [...params];
  next[slot.index] = pinned;
  return next;
}

/** Methods that read the head with no block parameter at all. */
const HEAD_METHODS: ReadonlySet<string> = /* @__PURE__ */ new Set([
  "eth_blockNumber",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_blobBaseFee",
  "eth_syncing",
]);

/** Methods whose omitted block parameter means the head, though pinning leaves them alone. */
const OPTIONAL_HEAD_TAG: ReadonlySet<string> = /* @__PURE__ */ new Set(["eth_estimateGas", "eth_createAccessList"]);

function isHeadTag(tag: unknown): boolean {
  if (tag === "latest" || tag === "pending") return true;
  if (typeof tag !== "object" || tag === null || Array.isArray(tag) || "blockHash" in tag) return false;
  return "blockNumber" in tag && (tag.blockNumber === "latest" || tag.blockNumber === "pending");
}

/**
 * True when an EVM read answers from the chain head: a `"latest"` or `"pending"` tag, given or implied, a log
 * filter that ends at the head, or a head method such as `eth_gasPrice`. Block-hash, fixed-number, `"safe"`,
 * `"finalized"` and transaction-hash reads are not: a lagging endpoint answers them as well as a fresh one.
 */
export function isHeadSensitiveRead(method: string, params: unknown): boolean {
  if (HEAD_METHODS.has(method)) return true;
  const list: readonly unknown[] = Array.isArray(params) ? params : [];
  if (method === "eth_getLogs") {
    const filter: unknown = list[0];
    if (typeof filter !== "object" || filter === null || Array.isArray(filter)) return false;
    if ("blockHash" in filter && filter.blockHash !== undefined && filter.blockHash !== null) return false;
    const fields = filter as { fromBlock?: unknown; toBlock?: unknown };
    return isHeadTag(fields.fromBlock ?? "latest") || isHeadTag(fields.toBlock ?? "latest");
  }
  const slot = BLOCK_SLOTS.get(method);
  const index = slot?.index ?? (OPTIONAL_HEAD_TAG.has(method) ? 1 : undefined);
  if (index !== undefined) {
    const tag: unknown = list[index];
    if (tag === undefined) return slot?.implied === true || OPTIONAL_HEAD_TAG.has(method);
    return isHeadTag(tag);
  }
  return list.some(isHeadTag);
}

function isPinnableTag(tag: unknown): boolean {
  if (tag === "latest") return true;
  if (typeof tag !== "object" || tag === null || Array.isArray(tag)) return false;
  return !("blockHash" in tag) && "blockNumber" in tag && tag.blockNumber === "latest";
}

/** Fast check before computing a pin target, so fixed-block / finalized reads skip head scans. */
function hasPinnableLatest(method: string, params: unknown): boolean {
  if (!Array.isArray(params)) return false;
  if (method === "eth_getLogs") {
    const filter: unknown = params[0];
    if (typeof filter !== "object" || filter === null || Array.isArray(filter)) return false;
    if ("blockHash" in filter && filter.blockHash !== undefined && filter.blockHash !== null) return false;
    const fields = filter as { fromBlock?: unknown; toBlock?: unknown };
    return (fields.fromBlock ?? "latest") === "latest" || (fields.toBlock ?? "latest") === "latest";
  }
  const slot = BLOCK_SLOTS.get(method);
  if (!slot || params.length < slot.index) return false;
  const tag: unknown = params[slot.index];
  return tag === undefined ? slot.implied : isPinnableTag(tag);
}
function pinTag(tag: unknown, block: number): unknown {
  if (tag === "latest") return toHexQuantity(block);
  if (typeof tag !== "object" || tag === null || Array.isArray(tag)) return undefined;
  if ("blockHash" in tag || !("blockNumber" in tag) || tag.blockNumber !== "latest") return undefined;
  return { ...tag, blockNumber: toHexQuantity(block) };
}

function pinLogs(params: readonly unknown[], block: number): unknown {
  const filter: unknown = params[0];
  if (typeof filter !== "object" || filter === null || Array.isArray(filter)) return params;
  if ("blockHash" in filter && filter.blockHash !== undefined && filter.blockHash !== null) return params;
  const fields = filter as { fromBlock?: unknown; toBlock?: unknown };
  const from = fields.fromBlock ?? "latest";
  const to = fields.toBlock ?? "latest";
  const pinFrom = from === "latest";
  const pinTo = to === "latest";
  if (!pinFrom && !pinTo) return params;
  const fromBlock = pinFrom ? block : parseQuantity(from);
  const toBlock = pinTo ? block : parseQuantity(to);
  if (fromBlock !== null && toBlock !== null && fromBlock > toBlock) return params;
  return [
    { ...filter, fromBlock: pinFrom ? toHexQuantity(block) : from, toBlock: pinTo ? toHexQuantity(block) : to },
    ...params.slice(1),
  ];
}

/** `params` as sent, and the endpoints that may serve them when `"latest"` was pinned. */
export interface PinnedParams {
  readonly params: unknown;
  /** Undefined when nothing was pinned. Every endpoint may then serve the call. */
  readonly holders: ReadonlySet<string> | undefined;
  /** The block `"latest"` was pinned to. Undefined when nothing was pinned. */
  readonly block: number | undefined;
}

export interface TargetOptions {
  /** Require a head seen in the last `freshMs`. Default: true. */
  fresh?: boolean | undefined;
  /** Pin to the highest head instead of the floor. Default: false. */
  top?: boolean | undefined;
}

const unpinned = (params: unknown): PinnedParams => ({ params, holders: undefined, block: undefined });

/** Per-pool pinning. Holds the highest probe answer it has returned. */
export class LatestPin {
  readonly #config: PinConfig;
  readonly #source: PinSource;
  /** Method whose local answer is the pinned block. EVM transports pass `eth_blockNumber`. */
  readonly #probeMethod: string;
  #served = -1;
  #minBlock = -1;

  constructor(config: PinConfig, source: PinSource, probeMethod = "eth_blockNumber") {
    this.#config = config;
    this.#source = source;
    this.#probeMethod = probeMethod;
  }

  /** Forget the previous monotonic answer and write floor after an observed chain reorganization. */
  reset(): void {
    this.#served = 0;
    this.#minBlock = -1;
  }

  /** Require pinned `"latest"` reads to stay at or above `block` (e.g. after a confirmed write). */
  require(block: number): void {
    if (block > this.#minBlock) this.#minBlock = block;
  }

  /** True when the probe method is answered locally. */
  get answersBlockNumber(): boolean {
    return this.#config.enabled && this.#config.blockNumber;
  }

  /**
   * The block a pinned `method` would read, and the endpoints known to hold it, or null when nothing pins.
   * The block is the lowest trusted head within `maxLag` of the highest, raised to the last probe answer
   * returned while an endpoint holds that.
   */
  target(method: string, options: TargetOptions = {}): PinTarget | null {
    const ids: string[] = [];
    const heads: number[] = [];
    let fresh = options.fresh === false;
    let top = -1;
    const accept = (id: string, head: number, ageMs: number, trusted: boolean): void => {
      if (!trusted || !this.#source.servable(id, method)) return;
      ids.push(id);
      heads.push(head);
      if (ageMs <= this.#config.freshMs) fresh = true;
      if (head > top) top = head;
    };
    this.#source.forEachHead(Number.POSITIVE_INFINITY, accept);
    if (!fresh || top < 0) return null;
    if (this.#minBlock >= 0 && top < this.#minBlock) return null;
    const cutoff = top - this.#source.maxLag;
    let floor = top;
    for (let i = 0; i < heads.length; i += 1) {
      const head = heads[i]!;
      if (head >= cutoff && head < floor) floor = head;
    }
    const raised = Math.max(
      floor,
      this.#served <= top ? this.#served : -1,
      this.#minBlock <= top ? this.#minBlock : -1,
    );
    const block = options.top === true ? top : raised;
    const holders = new Set<string>();
    for (let i = 0; i < heads.length; i += 1) if (heads[i]! >= block) holders.add(ids[i]!);
    return { block, holders };
  }

  /** `params` with `"latest"` pinned for a safe read while a target exists, and who may serve it. */
  pin(method: string, params: unknown, idempotent: boolean): PinnedParams {
    if (!this.#config.enabled || !idempotent) return unpinned(params);
    return this.#pinAt(method, params, {});
  }

  /** Pin a cache refresh to the newest servable head, whether foreground pinning is enabled or not. */
  pinTop(method: string, params: unknown): PinnedParams {
    return this.#pinAt(method, params, { top: true, fresh: false });
  }

  #pinAt(method: string, params: unknown, options: TargetOptions): PinnedParams {
    if (!hasPinnableLatest(method, params)) return unpinned(params);
    const target = this.target(method, options);
    if (target === null) return unpinned(params);
    return {
      params: pinParams(method, params, target.block),
      holders: target.holders,
      block: target.block,
    };
  }

  /** The local probe answer, or undefined when it must go upstream. */
  blockNumber(): string | undefined {
    if (!this.answersBlockNumber) return undefined;
    const target = this.target(this.#probeMethod);
    return target === null ? undefined : toHexQuantity(this.#serve(target.block));
  }

  /** An upstream probe answer, lowered to the pin and raised to the highest one already returned. */
  observe(result: unknown): unknown {
    const block = parseQuantity(result);
    if (block === null) return result;
    const target = this.target(this.#probeMethod);
    const served = this.#serve(target === null ? block : Math.min(block, target.block));
    return served === block ? result : toHexQuantity(served);
  }

  #serve(block: number): number {
    if (block > this.#served) this.#served = block;
    return this.#served;
  }
}
