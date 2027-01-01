import type { Config } from "@wagmi/core";
import {
  type Address,
  getAddress,
  type Hash,
  type Hex,
  zeroAddress,
} from "viem";
import { isMock } from "../mock/config";
import { isDemo } from "./demo";
import type { ChainId } from "./transfer";

/** Finality margin matching the bridge's confirmation window (~13 min on Ethereum, ~11 min on PulseChain). */
export const FINALITY_BLOCKS = 65n;
/** Wall-clock finality fallback when an RPC does not support pinned block numbers. */
export const FINALITY_MS = 20 * 60_000;
/** Overlap when diff-fetching the bridge subgraph, so delayed indexing cannot skip a recent transfer. */
export const BRIDGE_HISTORY_OVERLAP_SEC = 15 * 60;

const STORAGE_PREFIX = "heartdapp.history";
const HEX_WORD_RE = /^[0-9a-f]{1,64}$/i;
const HASH_RE = /^0x[0-9a-f]{64}$/i;
const HEX_BYTES_RE = /^0x(?:[0-9a-f]{2})*$/i;
const ADDRESS_RE = /^0x[0-9a-f]{40}$/i;

const MAX_CLAIMED_REWARDS = 2_000;
const MAX_ICOSA_PAYOUTS = 500;
const MAX_HSI_TOKENS = 500;
const MAX_COMMUNIS_PAID = 1_000;
const MAX_BRIDGE_SETTLED = 2_000;
const MAX_BRIDGE_RECEIPTS = 200;
const MAX_BRIDGE_ACCOUNTS = 20;
const MAX_BRIDGE_TRANSFERS_PER_ACCOUNT = 500;
const MAX_BRIDGE_MESSAGE_HEX_LENGTH = 2 + 16_384 * 2;
const MIN_BRIDGE_MESSAGE_HEX_LENGTH = 2 + 79 * 2;
const MAX_CLOCK_SKEW_SEC = 5 * 60;

export interface HexDailyState {
  days: bigint[];
  /** Number of leading days confirmed finalized and safe to reuse without re-fetching. */
  finalized: number;
  /** Block number when the unfinalized tail was first observed at the current length. */
  tailBlock?: bigint;
  /** Wall-clock ms when the unfinalized tail was first observed at the current length. */
  tailAt?: number;
}

interface StoredHexDaily {
  days: string[];
  finalized: number;
  tailBlock?: string;
  tailAt?: number;
}

/**
 * A cached immutable fact that starts provisional until re-observed past chain finality,
 * preventing a shallow reorg from being frozen into localStorage.
 */
interface FinalizedEntry<Value> {
  value: Value;
  finalized: boolean;
  block?: bigint;
  at: number;
}

interface StoredFinalizedEntry<Value> {
  v: Value;
  /** 1 once re-verified past finality. */
  f?: 1;
  /** Block number (decimal string) when first observed. */
  b?: string;
  /** Wall-clock ms when first observed. */
  t: number;
}

export interface CachedBridgeMessage {
  id: Hash;
  data: Hex;
}

export interface CachedBridgeTransfer {
  key: string;
  hash: Hash;
  from: ChainId;
  symbol: string;
  arrives: string;
  amount: number;
  to?: Address;
  sentAt: number;
  message?: CachedBridgeMessage;
}

export interface BridgeHistoryCacheEntry {
  /** Newest transfer timestamp (in seconds) seen during the last complete sync. */
  highWaterSec: number;
  transfers: CachedBridgeTransfer[];
}

export type BridgeSettledState = "arrived" | "failed";

/** Safe `localStorage` handle; returns undefined in Node/SSR or sandboxed frames where storage throws. */
function storageOf():
  | Pick<Storage, "getItem" | "setItem" | "removeItem">
  | undefined {
  try {
    const storage: unknown = Reflect.get(globalThis, "localStorage");
    if (typeof storage !== "object" || storage === null) return undefined;
    if (
      typeof (storage as Storage).getItem !== "function" ||
      typeof (storage as Storage).setItem !== "function" ||
      typeof (storage as Storage).removeItem !== "function"
    ) {
      return undefined;
    }
    return storage as Pick<Storage, "getItem" | "setItem" | "removeItem">;
  } catch {
    return undefined;
  }
}

function readJson(key: string): unknown {
  const storage = storageOf();
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : undefined;
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown): void {
  const storage = storageOf();
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // Quota exceeded or storage blocked — keep working from memory without throwing.
  }
}

function canPersist(config?: Config): boolean {
  return (!config || !isMock(config)) && storageOf() !== undefined;
}

function isPastFinality(
  entry: { block?: bigint; at: number },
  blockNumber: bigint | undefined,
  now: number,
): boolean {
  if (blockNumber !== undefined && entry.block !== undefined) {
    return blockNumber >= entry.block + FINALITY_BLOCKS;
  }
  return now - entry.at >= FINALITY_MS;
}

function parseBigIntString(value: unknown): bigint | undefined {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return undefined;
  try {
    return BigInt(value);
  } catch {
    return undefined;
  }
}

function trimLru<Value>(map: Map<string, Value>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function touchLru<Value>(
  map: Map<string, Value>,
  key: string,
  value: Value,
  max: number,
): void {
  map.delete(key);
  map.set(key, value);
  trimLru(map, max);
}

/**
 * Per-config in-memory map backed by a bounded `localStorage` entry for Live mode.
 * Entries start provisional on first observation and promote to permanent once re-verified past finality.
 */
class FinalizedFactCache<Value> {
  private readonly memory = new WeakMap<
    Config,
    Map<string, FinalizedEntry<Value>>
  >();

  constructor(
    private readonly storageKey: string,
    private readonly maxEntries: number,
    private readonly parseValue: (raw: unknown) => Value | undefined,
    private readonly serializeValue: (value: Value) => unknown = (value) =>
      value,
  ) {}

  private memOf(config: Config): Map<string, FinalizedEntry<Value>> {
    let map = this.memory.get(config);
    if (!map) {
      map = new Map();
      this.memory.set(config, map);
    }
    return map;
  }

  private loadPersisted(): Map<string, FinalizedEntry<Value>> {
    const map = new Map<string, FinalizedEntry<Value>>();
    const raw = readJson(this.storageKey);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return map;
    for (const [key, item] of Object.entries(raw as Record<string, unknown>)) {
      if (!item || typeof item !== "object") continue;
      const record = item as Partial<StoredFinalizedEntry<unknown>>;
      const value = this.parseValue(record.v);
      if (value === undefined) continue;
      const at =
        typeof record.t === "number" && Number.isFinite(record.t)
          ? record.t
          : 0;
      map.set(key, {
        value,
        finalized: record.f === 1,
        block: parseBigIntString(record.b),
        at,
      });
    }
    trimLru(map, this.maxEntries);
    return map;
  }

  private savePersisted(map: Map<string, FinalizedEntry<Value>>): void {
    trimLru(map, this.maxEntries);
    const out: Record<string, StoredFinalizedEntry<unknown>> = Object.create(
      null,
    );
    for (const [key, entry] of map) {
      out[key] = {
        v: this.serializeValue(entry.value),
        ...(entry.finalized ? { f: 1 as const } : {}),
        ...(entry.block !== undefined ? { b: entry.block.toString() } : {}),
        t: entry.at,
      };
    }
    writeJson(this.storageKey, out);
  }

  /** Removes a provisional (or specified) entry so reverted/reorged facts cannot later promote via stale timestamps. */
  delete(config: Config, key: string, onlyProvisional = true): void {
    if (isMock(config)) return;
    const mem = this.memOf(config);
    const inMem = mem.get(key);
    if (inMem && (!onlyProvisional || !inMem.finalized)) {
      mem.delete(key);
    }
    if (!canPersist(config)) return;
    const persisted = this.loadPersisted();
    const stored = persisted.get(key);
    if (stored && (!onlyProvisional || !stored.finalized)) {
      persisted.delete(key);
      this.savePersisted(persisted);
    }
  }

  /** Removes all persisted and in-memory entries whose keys match `predicate` (used on wallet removal/disconnect). */
  deleteMatching(predicate: (key: string) => boolean, config?: Config): void {
    if (config && !isMock(config)) {
      const mem = this.memory.get(config);
      if (mem) {
        for (const key of [...mem.keys()]) {
          if (predicate(key)) mem.delete(key);
        }
      }
    }
    if (!storageOf()) return;
    const persisted = this.loadPersisted();
    let changed = false;
    for (const key of [...persisted.keys()]) {
      if (predicate(key)) {
        persisted.delete(key);
        changed = true;
      }
    }
    if (changed) this.savePersisted(persisted);
  }

  /**
   * Returns a cached value if safe to reuse:
   * - Finalized entries from memory or disk are always reused (unless querying an older historical block).
   * - Provisional entries in memory are reused within the same session at `block >= observedBlock`
   *   until finality passes, at which point one verification read promotes them to permanent.
   */
  get(
    config: Config,
    key: string,
    blockNumber?: bigint,
    now = Date.now(),
  ): Value | undefined {
    if (isMock(config)) return undefined;
    const mem = this.memOf(config);
    const inMem = mem.get(key);
    if (inMem) {
      if (inMem.finalized) {
        if (
          blockNumber === undefined ||
          inMem.block === undefined ||
          blockNumber >= inMem.block
        ) {
          return inMem.value;
        }
        return undefined;
      }
      // Once past finality, return undefined once so the caller re-verifies on-chain and promotes it.
      if (isPastFinality(inMem, blockNumber, now)) return undefined;
      if (
        blockNumber === undefined ||
        inMem.block === undefined ||
        blockNumber >= inMem.block
      ) {
        return inMem.value;
      }
      return undefined;
    }

    if (!canPersist(config)) return undefined;
    const persisted = this.loadPersisted();
    const stored = persisted.get(key);
    if (!stored) return undefined;
    if (stored.finalized) {
      if (
        blockNumber === undefined ||
        stored.block === undefined ||
        blockNumber >= stored.block
      ) {
        touchLru(mem, key, stored, this.maxEntries);
        return stored.value;
      }
      return undefined;
    }
    // Provisional on disk: only skip if still before finality; once past finality, caller re-verifies & promotes.
    if (isPastFinality(stored, blockNumber, now)) return undefined;
    if (
      blockNumber === undefined ||
      stored.block === undefined ||
      blockNumber >= stored.block
    ) {
      touchLru(mem, key, stored, this.maxEntries);
      return stored.value;
    }
    return undefined;
  }

  /**
   * Records an observed immutable fact. If it was previously observed before finality and is now
   * re-observed with the same value past finality (or `alreadyFinalized` is true), it becomes permanent.
   */
  set(
    config: Config,
    key: string,
    value: Value,
    options: {
      blockNumber?: bigint;
      alreadyFinalized?: boolean;
      now?: number;
      equals?: (a: Value, b: Value) => boolean;
    } = {},
  ): void {
    if (isMock(config)) return;
    const {
      blockNumber,
      alreadyFinalized = false,
      now = Date.now(),
      equals = Object.is,
    } = options;
    const mem = this.memOf(config);
    const persisted = canPersist(config) ? this.loadPersisted() : undefined;
    const prev = mem.get(key) ?? persisted?.get(key);

    let finalized = alreadyFinalized;
    let block = blockNumber;
    let at = now;

    if (!finalized && prev) {
      if (prev.finalized && equals(prev.value, value)) {
        finalized = true;
        block = prev.block ?? blockNumber;
        at = prev.at;
      } else if (equals(prev.value, value)) {
        // Keep the original observation point so finality clocks forward accurately.
        block = prev.block ?? blockNumber;
        at = prev.at;
        if (isPastFinality(prev, blockNumber, now)) finalized = true;
      }
    }

    const entry: FinalizedEntry<Value> = { value, finalized, block, at };
    touchLru(mem, key, entry, this.maxEntries);
    if (persisted) {
      touchLru(persisted, key, entry, this.maxEntries);
      this.savePersisted(persisted);
    }
  }
}

// ---------------------------------------------------------------------------
// 1. HEX Daily Data (append-only diff cache per chain)
// ---------------------------------------------------------------------------

const hexDailyMemory = new WeakMap<Config, Map<ChainId, HexDailyState>>();

const hexDailyStorageKey = (chainId: ChainId) =>
  `${STORAGE_PREFIX}.hex-daily.v1.${chainId}`;

function parseHexDaily(raw: unknown): HexDailyState | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as Partial<StoredHexDaily>;
  if (!Array.isArray(record.days)) return undefined;
  const finalized = record.finalized;
  if (
    typeof finalized !== "number" ||
    !Number.isInteger(finalized) ||
    finalized < 0 ||
    finalized > record.days.length
  ) {
    return undefined;
  }
  const days: bigint[] = [];
  for (const item of record.days) {
    if (typeof item !== "string" || !HEX_WORD_RE.test(item)) return undefined;
    days.push(BigInt(`0x${item}`));
  }
  const tailAt =
    typeof record.tailAt === "number" && Number.isFinite(record.tailAt)
      ? record.tailAt
      : undefined;
  return {
    days,
    finalized,
    tailBlock: parseBigIntString(record.tailBlock),
    tailAt,
  };
}

function serializeHexDaily(state: HexDailyState): StoredHexDaily {
  return {
    days: state.days.map((value) => value.toString(16)),
    finalized: state.finalized,
    ...(state.tailBlock !== undefined
      ? { tailBlock: state.tailBlock.toString() }
      : {}),
    ...(state.tailAt !== undefined ? { tailAt: state.tailAt } : {}),
  };
}

/** Loads cached HEX daily history for a chain (memory first, then localStorage for Live mode). */
export function loadHexDaily(
  config: Config,
  chainId: ChainId,
): HexDailyState | undefined {
  if (isMock(config)) return undefined;
  let byChain = hexDailyMemory.get(config);
  const inMem = byChain?.get(chainId);
  if (inMem) return inMem;
  if (!canPersist(config)) return undefined;
  const parsed = parseHexDaily(readJson(hexDailyStorageKey(chainId)));
  if (!parsed) return undefined;
  if (!byChain) {
    byChain = new Map();
    hexDailyMemory.set(config, byChain);
  }
  byChain.set(chainId, parsed);
  return parsed;
}

/**
 * Computes how many leading cached HEX days can be reused directly, leaving only `[trusted, storedDays)`
 * to be fetched via `dailyDataRange`.
 */
export function trustedHexDays(
  cached: HexDailyState | undefined,
  storedDays: number,
): number {
  if (!cached || storedDays <= 0) return 0;
  return Math.min(cached.finalized, cached.days.length, storedDays);
}

/**
 * Merges a newly fetched `[trusted, storedDays)` diff into the HEX daily cache and advances
 * finality safely:
 * - Days strictly older than `storedDays - 1` are at least 1 full day old and immediately finalized.
 * - The newest day (`storedDays - 1`) stays provisional on first observation, and promotes to
 *   finalized once re-fetched past `FINALITY_BLOCKS` (65 blocks) or `FINALITY_MS` (20 min).
 * - If a reorg shrinks `storedDays`, the cache trims cleanly to `storedDays`.
 */
export function mergeHexDaily(
  config: Config,
  chainId: ChainId,
  prev: HexDailyState | undefined,
  trusted: number,
  fetched: readonly bigint[],
  storedDays: number,
  blockNumber?: bigint,
  now = Date.now(),
): HexDailyState {
  const days =
    trusted > 0 && prev
      ? [...prev.days.slice(0, trusted), ...fetched].slice(0, storedDays)
      : [...fetched].slice(0, storedDays);
  const count = days.length;
  // Every day strictly before the newest stored day is >= 24h old and permanently finalized.
  const floorFinalized = Math.max(0, count - 1);
  let finalized = Math.max(trusted, floorFinalized);
  let tailBlock: bigint | undefined;
  let tailAt: number | undefined;

  if (count > finalized) {
    const tailIndex = count - 1;
    const prevHadSameTail =
      prev !== undefined &&
      prev.days.length === count &&
      prev.days[tailIndex] === days[tailIndex];
    if (prevHadSameTail) {
      const origin = { block: prev.tailBlock, at: prev.tailAt ?? now };
      if (isPastFinality(origin, blockNumber, now)) {
        finalized = count;
      } else {
        tailBlock = prev.tailBlock ?? blockNumber;
        tailAt = prev.tailAt ?? now;
      }
    } else {
      tailBlock = blockNumber;
      tailAt = now;
    }
  }

  const next: HexDailyState = { days, finalized, tailBlock, tailAt };
  if (isMock(config)) return next;
  let byChain = hexDailyMemory.get(config);
  if (!byChain) {
    byChain = new Map();
    hexDailyMemory.set(config, byChain);
  }
  byChain.set(chainId, next);
  if (canPersist(config)) {
    writeJson(hexDailyStorageKey(chainId), serializeHexDaily(next));
  }
  return next;
}

// ---------------------------------------------------------------------------
// 2. Maximus / TEAM Claimed Lock Rewards
// ---------------------------------------------------------------------------

const claimedRewards = new FinalizedFactCache<true>(
  `${STORAGE_PREFIX}.claimed-rewards.v1`,
  MAX_CLAIMED_REWARDS,
  (raw) => (raw === true ? true : undefined),
);

export const isRewardClaimedCached = (
  config: Config,
  key: string,
  blockNumber?: bigint,
  now?: number,
): boolean => claimedRewards.get(config, key, blockNumber, now) === true;

export const cacheRewardClaimed = (
  config: Config,
  key: string,
  blockNumber?: bigint,
  now?: number,
): void => claimedRewards.set(config, key, true, { blockNumber, now });

export const invalidateRewardClaimed = (config: Config, key: string): void =>
  claimedRewards.delete(config, key, true);

// ---------------------------------------------------------------------------
// 3. Icosa Past Pool Payouts (immutable for day < icosa.currentDay())
// ---------------------------------------------------------------------------

const parseHexBigInt = (raw: unknown): bigint | undefined => {
  if (typeof raw !== "string" || !HEX_WORD_RE.test(raw)) return undefined;
  return BigInt(`0x${raw}`);
};

const serializeHexBigInt = (value: bigint): string => value.toString(16);

const icosaPayouts = new FinalizedFactCache<bigint>(
  `${STORAGE_PREFIX}.icosa-payouts.v1`,
  MAX_ICOSA_PAYOUTS,
  parseHexBigInt,
  serializeHexBigInt,
);

const icosaPayoutKey = (chainId: ChainId, fn: string, day: bigint): string =>
  `${chainId}:${fn}:${day.toString()}`;

export const getCachedIcosaPayout = (
  config: Config,
  chainId: ChainId,
  fn: string,
  day: bigint,
  blockNumber?: bigint,
  now?: number,
): bigint | undefined =>
  icosaPayouts.get(config, icosaPayoutKey(chainId, fn, day), blockNumber, now);

export const cacheIcosaPayout = (
  config: Config,
  chainId: ChainId,
  fn: string,
  day: bigint,
  lastDay: bigint,
  value: bigint,
  blockNumber?: bigint,
  now?: number,
): void => {
  // Today's payout (`day >= lastDay`) still accrues; only strictly past days are immutable.
  if (day >= lastDay) return;
  icosaPayouts.set(config, icosaPayoutKey(chainId, fn, day), value, {
    blockNumber,
    // At least 2 Icosa days old -> safely past chain finality.
    alreadyFinalized: day + 1n < lastDay,
    now,
  });
};

// ---------------------------------------------------------------------------
// 4. Hedron HSI Token -> Contract Address Mapping
// ---------------------------------------------------------------------------

const parseCachedAddress = (raw: unknown): Address | undefined => {
  if (typeof raw !== "string" || !ADDRESS_RE.test(raw)) return undefined;
  try {
    const address = getAddress(raw);
    return address === zeroAddress ? undefined : address;
  } catch {
    return undefined;
  }
};

const hsiTokens = new FinalizedFactCache<Address>(
  `${STORAGE_PREFIX}.hsi-tokens.v1`,
  MAX_HSI_TOKENS,
  parseCachedAddress,
);

const hsiTokenKey = (chainId: ChainId, tokenId: bigint) =>
  `${chainId}:${tokenId.toString()}`;

export const getCachedHsiToken = (
  config: Config,
  chainId: ChainId,
  tokenId: bigint,
  blockNumber?: bigint,
  now?: number,
): Address | undefined =>
  hsiTokens.get(config, hsiTokenKey(chainId, tokenId), blockNumber, now);

export const cacheHsiToken = (
  config: Config,
  chainId: ChainId,
  tokenId: bigint,
  address: Address,
  blockNumber?: bigint,
  now?: number,
): void => {
  const normalized = getAddress(address);
  if (normalized === zeroAddress) return;
  hsiTokens.set(config, hsiTokenKey(chainId, tokenId), normalized, {
    blockNumber,
    now,
  });
};

// ---------------------------------------------------------------------------
// 5. Communis Paid Start/End Bonus Payouts (non-zero payouts are write-once)
// ---------------------------------------------------------------------------

const communisPaid = new FinalizedFactCache<bigint>(
  `${STORAGE_PREFIX}.communis-paid.v1`,
  MAX_COMMUNIS_PAID,
  parseHexBigInt,
  serializeHexBigInt,
);

const communisPaidKey = (
  chainId: ChainId,
  stakeId: bigint,
  kind: "start" | "end",
) => `${chainId}:${stakeId.toString()}:${kind}`;

export const getCachedCommunisPaid = (
  config: Config,
  chainId: ChainId,
  stakeId: bigint,
  kind: "start" | "end",
  now?: number,
): bigint | undefined =>
  communisPaid.get(
    config,
    communisPaidKey(chainId, stakeId, kind),
    undefined,
    now,
  );

export const cacheCommunisPaid = (
  config: Config,
  chainId: ChainId,
  stakeId: bigint,
  kind: "start" | "end",
  amount: bigint,
  now?: number,
): void => {
  if (amount <= 0n) return;
  communisPaid.set(config, communisPaidKey(chainId, stakeId, kind), amount, {
    now,
  });
};

export const invalidateCommunisPaid = (
  config: Config,
  chainId: ChainId,
  stakeId: bigint,
  kind: "start" | "end",
): void => communisPaid.delete(config, communisPaidKey(chainId, stakeId, kind));

// ---------------------------------------------------------------------------
// 6. Bridge Settled Transfers, Verified Receipts, Sent Blocks & Diff History
// ---------------------------------------------------------------------------

const bridgeSettled = new FinalizedFactCache<BridgeSettledState>(
  `${STORAGE_PREFIX}.bridge-settled.v1`,
  MAX_BRIDGE_SETTLED,
  (raw) => (raw === "arrived" || raw === "failed" ? raw : undefined),
);

const bridgeSettledKey = (from: ChainId, messageId: Hash) =>
  `${from}:${messageId.toLowerCase()}`;

export const getCachedBridgeSettled = (
  config: Config,
  from: ChainId,
  messageId: Hash,
  now?: number,
): BridgeSettledState | undefined =>
  bridgeSettled.get(config, bridgeSettledKey(from, messageId), undefined, now);

export const cacheBridgeSettled = (
  config: Config,
  from: ChainId,
  messageId: Hash,
  state: BridgeSettledState,
  now?: number,
): void =>
  bridgeSettled.set(config, bridgeSettledKey(from, messageId), state, { now });

export const invalidateBridgeSettled = (
  config: Config,
  from: ChainId,
  messageId: Hash,
): void => bridgeSettled.delete(config, bridgeSettledKey(from, messageId));

interface StoredBridgeReceipt {
  block: string;
  message?: CachedBridgeMessage;
}

const bridgeReceipts = new FinalizedFactCache<{
  block: bigint;
  message?: CachedBridgeMessage;
}>(
  `${STORAGE_PREFIX}.bridge-receipts.v1`,
  MAX_BRIDGE_RECEIPTS,
  (raw) => {
    if (!raw || typeof raw !== "object") return undefined;
    const { block, message } = raw as Partial<StoredBridgeReceipt>;
    const parsedBlock = parseBigIntString(block);
    if (parsedBlock === undefined) return undefined;
    if (message !== undefined) {
      if (
        !message ||
        typeof message !== "object" ||
        typeof message.id !== "string" ||
        typeof message.data !== "string" ||
        !HASH_RE.test(message.id) ||
        !HEX_BYTES_RE.test(message.data) ||
        message.data.length < MIN_BRIDGE_MESSAGE_HEX_LENGTH ||
        message.data.length > MAX_BRIDGE_MESSAGE_HEX_LENGTH ||
        message.data.slice(0, 66).toLowerCase() !== message.id.toLowerCase()
      ) {
        return undefined;
      }
      return {
        block: parsedBlock,
        message: {
          id: message.id.toLowerCase() as Hash,
          data: message.data as Hex,
        },
      };
    }
    return { block: parsedBlock };
  },
  ({ block, message }) => ({
    block: block.toString(),
    ...(message ? { message } : {}),
  }),
);

const bridgeReceiptKey = (chainId: ChainId, hash: Hash, messageId?: Hash) =>
  `${chainId}:${hash.toLowerCase()}:${messageId?.toLowerCase() ?? ""}`;

export const getCachedBridgeReceipt = (
  config: Config,
  chainId: ChainId,
  hash: Hash,
  messageId?: Hash,
): { block: bigint; message?: CachedBridgeMessage } | undefined =>
  bridgeReceipts.get(config, bridgeReceiptKey(chainId, hash, messageId));

/** Persists a bridge source block (and optional verified message) once confirmed past bridge finality. */
export const cacheFinalizedBridgeReceipt = (
  config: Config,
  chainId: ChainId,
  hash: Hash,
  block: bigint,
  message?: CachedBridgeMessage,
  messageId?: Hash,
): void =>
  bridgeReceipts.set(
    config,
    bridgeReceiptKey(chainId, hash, messageId),
    { block, message },
    {
      alreadyFinalized: true,
      equals: (a, b) =>
        a.block === b.block &&
        a.message?.id === b.message?.id &&
        a.message?.data === b.message?.data,
    },
  );

const bridgeHistoryStorageKey = (from: ChainId) =>
  `${STORAGE_PREFIX}.bridge-history.v1.${from}`;

function parseCachedTransfer(
  from: ChainId,
  raw: unknown,
): CachedBridgeTransfer | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const item = raw as Partial<CachedBridgeTransfer>;
  if (
    typeof item.key !== "string" ||
    item.key.length === 0 ||
    typeof item.hash !== "string" ||
    !HASH_RE.test(item.hash) ||
    item.from !== from ||
    typeof item.symbol !== "string" ||
    item.symbol.length === 0 ||
    typeof item.arrives !== "string" ||
    item.arrives.length === 0 ||
    typeof item.amount !== "number" ||
    !Number.isFinite(item.amount) ||
    item.amount < 0 ||
    typeof item.sentAt !== "number" ||
    !Number.isFinite(item.sentAt) ||
    item.sentAt < 0
  ) {
    return undefined;
  }
  const to = item.to === undefined ? undefined : parseCachedAddress(item.to);
  if (item.to !== undefined && to === undefined) return undefined;
  let message: CachedBridgeMessage | undefined;
  if (item.message !== undefined) {
    if (
      !item.message ||
      typeof item.message !== "object" ||
      typeof item.message.id !== "string" ||
      typeof item.message.data !== "string" ||
      !HASH_RE.test(item.message.id) ||
      !HEX_BYTES_RE.test(item.message.data) ||
      item.message.data.length < MIN_BRIDGE_MESSAGE_HEX_LENGTH ||
      item.message.data.length > MAX_BRIDGE_MESSAGE_HEX_LENGTH ||
      item.message.data.slice(0, 66).toLowerCase() !==
        item.message.id.toLowerCase()
    ) {
      return undefined;
    }
    message = {
      id: item.message.id.toLowerCase() as Hash,
      data: item.message.data as Hex,
    };
  }
  return {
    key: item.key,
    hash: item.hash.toLowerCase() as Hash,
    from,
    symbol: item.symbol,
    arrives: item.arrives,
    amount: item.amount,
    ...(to ? { to } : {}),
    sentAt: item.sentAt,
    ...(message ? { message } : {}),
  };
}

function loadBridgeHistoryMap(
  from: ChainId,
): Map<string, BridgeHistoryCacheEntry> {
  const map = new Map<string, BridgeHistoryCacheEntry>();
  const raw = readJson(bridgeHistoryStorageKey(from));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return map;
  for (const [account, entry] of Object.entries(
    raw as Record<string, unknown>,
  )) {
    if (!ADDRESS_RE.test(account) || !entry || typeof entry !== "object") {
      continue;
    }
    const { highWaterSec, transfers } =
      entry as Partial<BridgeHistoryCacheEntry>;
    if (
      typeof highWaterSec !== "number" ||
      !Number.isInteger(highWaterSec) ||
      highWaterSec < 0 ||
      !Array.isArray(transfers)
    ) {
      continue;
    }
    const parsed: CachedBridgeTransfer[] = [];
    let valid = true;
    for (const item of transfers) {
      const transfer = parseCachedTransfer(from, item);
      if (!transfer) {
        valid = false;
        break;
      }
      parsed.push(transfer);
    }
    if (valid) {
      const maxSec = Math.floor(Date.now() / 1_000) + MAX_CLOCK_SKEW_SEC;
      map.set(account.toLowerCase(), {
        highWaterSec: Math.min(highWaterSec, maxSec),
        transfers: parsed.slice(0, MAX_BRIDGE_TRANSFERS_PER_ACCOUNT),
      });
    }
  }
  trimLru(map, MAX_BRIDGE_ACCOUNTS);
  return map;
}

export function loadBridgeHistory(
  account: Address,
  from: ChainId,
): BridgeHistoryCacheEntry | undefined {
  if (isDemo(account) || !storageOf()) return undefined;
  return loadBridgeHistoryMap(from).get(account.toLowerCase());
}

export function saveBridgeHistory(
  account: Address,
  from: ChainId,
  entry: BridgeHistoryCacheEntry,
): void {
  if (isDemo(account) || !storageOf()) return;
  const maxSec = Math.floor(Date.now() / 1_000) + MAX_CLOCK_SKEW_SEC;
  const bounded: BridgeHistoryCacheEntry = {
    highWaterSec: Math.max(0, Math.min(entry.highWaterSec, maxSec)),
    transfers: entry.transfers.slice(0, MAX_BRIDGE_TRANSFERS_PER_ACCOUNT),
  };
  const map = loadBridgeHistoryMap(from);
  touchLru(map, account.toLowerCase(), bounded, MAX_BRIDGE_ACCOUNTS);
  writeJson(bridgeHistoryStorageKey(from), Object.fromEntries(map));
}

/** Purges wallet-scoped history caches from localStorage and memory when a wallet is removed or disconnected. */
export function clearWalletHistory(account: Address, config?: Config): void {
  const lower = account.toLowerCase();
  claimedRewards.deleteMatching((key) => key.includes(`:${lower}:`), config);
  if (!storageOf()) return;
  for (const chainId of [1, 369] as const) {
    const map = loadBridgeHistoryMap(chainId);
    if (map.delete(lower)) {
      writeJson(bridgeHistoryStorageKey(chainId), Object.fromEntries(map));
    }
  }
}
