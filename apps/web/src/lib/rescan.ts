import type { QueryClient } from "@tanstack/react-query";
import {
  type Config,
  getBlockNumber,
  getConnection,
  getTransaction,
  getTransactionCount,
} from "@wagmi/core";
import type { Address, Hash } from "viem";
import { isMock } from "../mock/config";
import { portfolioChains } from "./snapshot";
import type { ChainId } from "./transfer";

/** Maximum time to wait for an RPC endpoint to catch up to a confirmed transaction's block. */
export const HEAD_SYNC_TIMEOUT_MS = 8_000;
/** Delay between head probes while waiting for an RPC endpoint to import a confirmed block. */
export const HEAD_SYNC_POLL_MS = 1_000;
/** Maximum time a post-transaction UI rescan awaits before resolving (refetches continue in background). */
export const RESCAN_TIMEOUT_MS = 12_000;

/**
 * Primary on-chain query roots refreshed first so balances, stakes, chain globals, bridge state,
 * quotes, nonces, fees, and wagmi reads all reflect the confirmed block before dependent mint/loan queries run.
 */
export const PRIMARY_RESCAN_KEYS = [
  ["portfolio"],
  ["stakes"],
  ["staking"],
  ["bridge"],
  ["balance"],
  ["readContracts"],
  ["readContract"],
  ["blockNumber"],
  ["block"],
  ["transactionCount"],
  ["swap"],
  ["twap"],
  ["estimateFeesPerGas"],
  ["gasPrice"],
  ["feeHistory"],
] as const;

/** Dependent query roots (Hedron/Communis mintables, HSI loans) re-scanned after primary state settles. */
export const DEPENDENT_RESCAN_KEYS = [["mintable"]] as const;

interface SmartRpcEndpointSnapshot {
  head?: number;
  ejected?: boolean;
  quarantined?: boolean;
}

interface SmartRpcPoolLike {
  invalidateCache?: (options?: { minBlock?: number }) => void;
  probe?: () => Promise<void>;
  snapshot?: () => readonly SmartRpcEndpointSnapshot[];
}

function poolFor(
  config: Config,
  chainId: ChainId,
): SmartRpcPoolLike | undefined {
  try {
    const getClient = (
      config as {
        getClient?: (params: { chainId: ChainId }) => { transport?: unknown };
      }
    ).getClient;
    if (typeof getClient !== "function") return undefined;
    const transport = getClient.call(config, { chainId })?.transport;
    if (!transport || typeof transport !== "object") return undefined;
    return transport as SmartRpcPoolLike;
  } catch {
    return undefined;
  }
}

function toSafeBlockNumber(
  blockNumber: bigint | undefined,
): number | undefined {
  if (
    blockNumber === undefined ||
    blockNumber < 0n ||
    blockNumber > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return undefined;
  }
  return Number(blockNumber);
}

/**
 * Discards cached read responses on the transaction's chain (requiring subsequent head reads to be
 * at or above `minBlock`) and flushes sibling chain caches so cross-chain views never read stale entries.
 */
export function flushRpcCache(
  config: Config,
  chainId?: ChainId,
  minBlock?: bigint,
): void {
  const numericMinBlock = toSafeBlockNumber(minBlock);
  for (const chain of portfolioChains) {
    const pool = poolFor(config, chain.id);
    if (typeof pool?.invalidateCache !== "function") continue;
    try {
      if (chain.id === chainId && numericMinBlock !== undefined) {
        pool.invalidateCache({ minBlock: numericMinBlock });
      } else {
        pool.invalidateCache();
      }
    } catch {
      // Transport may be closed during teardown; keep going so remaining chains and queries refresh.
    }
  }
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  signal?: AbortSignal,
): Promise<T | undefined> {
  if (ms <= 0) return Promise.resolve(undefined);
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason ?? new DOMException("Aborted", "AbortError"),
    );
  }
  return new Promise<T | undefined>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const timer = setTimeout(() => finish(() => resolve(undefined)), ms);
    const onAbort = () =>
      finish(() =>
        reject(signal?.reason ?? new DOMException("Aborted", "AbortError")),
      );
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

function highestHealthyHead(
  pool: SmartRpcPoolLike | undefined,
): bigint | undefined {
  if (typeof pool?.snapshot !== "function") return undefined;
  try {
    let highest: number | undefined;
    for (const endpoint of pool.snapshot()) {
      if (
        endpoint.ejected ||
        endpoint.quarantined ||
        typeof endpoint.head !== "number" ||
        !Number.isSafeInteger(endpoint.head) ||
        endpoint.head < 0
      ) {
        continue;
      }
      if (highest === undefined || endpoint.head > highest) {
        highest = endpoint.head;
      }
    }
    return highest === undefined ? undefined : BigInt(highest);
  } catch {
    return undefined;
  }
}

function maxBlock(
  a: bigint | undefined,
  b: bigint | undefined,
): bigint | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return a >= b ? a : b;
}

/**
 * Ensures the RPC transport for `chainId` has flushed pre-transaction cached reads and observed a
 * head at or above `minBlock` (bounded by `timeoutMs`) before chain queries re-scan state.
 * Pass `forceProbe: true` to actively probe for the newest head even if `minBlock` is omitted or already met.
 */
export async function syncChainHead(
  config: Config,
  chainId: ChainId,
  minBlock?: bigint,
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    pollMs?: number;
    forceProbe?: boolean;
  } = {},
): Promise<void> {
  const {
    signal,
    timeoutMs = HEAD_SYNC_TIMEOUT_MS,
    pollMs = HEAD_SYNC_POLL_MS,
    forceProbe = false,
  } = options;
  signal?.throwIfAborted();
  const requiredMinBlock =
    minBlock !== undefined && minBlock >= 0n ? minBlock : undefined;
  flushRpcCache(config, chainId, requiredMinBlock);
  if (isMock(config)) return;
  if (!forceProbe && requiredMinBlock === undefined) return;

  const pool = poolFor(config, chainId);
  const reached = (observed: bigint | undefined): boolean =>
    requiredMinBlock === undefined ||
    (observed !== undefined && observed >= requiredMinBlock);

  if (!forceProbe) {
    const initial = highestHealthyHead(pool);
    if (initial !== undefined && reached(initial)) return;
  }

  const deadline = Date.now() + timeoutMs;
  let observed: bigint | undefined;

  for (;;) {
    signal?.throwIfAborted();
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;

    if (typeof pool?.probe === "function") {
      await withTimeout(pool.probe(), remaining, signal).catch((error) => {
        if (signal?.aborted) throw error;
        return undefined;
      });
      observed = maxBlock(observed, highestHealthyHead(pool));
      if (reached(observed)) {
        const floor = maxBlock(requiredMinBlock, observed);
        // Re-flush after probing so no pre-tx or pre-probe read stays cached and reads pin >= floor.
        flushRpcCache(config, chainId, floor);
        if (forceProbe) {
          const cacheRefreshMs = Math.min(deadline - Date.now(), 1_500);
          if (cacheRefreshMs > 0) {
            // Also refresh viem's client-level getBlockNumber cache (which otherwise caches for 4s).
            await withTimeout(
              getBlockNumber(config, { chainId, cacheTime: 0 }),
              cacheRefreshMs,
              signal,
            ).catch((error) => {
              if (signal?.aborted) throw error;
              return undefined;
            });
          }
        }
        return;
      }
    } else {
      const head = await withTimeout(
        getBlockNumber(config, { chainId, cacheTime: 0 }),
        remaining,
        signal,
      ).catch((error) => {
        if (signal?.aborted) throw error;
        return undefined;
      });
      if (typeof head === "bigint" && head >= 0n) {
        observed = maxBlock(observed, head);
      }
      if (reached(observed)) {
        if (forceProbe) {
          flushRpcCache(config, chainId, maxBlock(requiredMinBlock, observed));
        }
        return;
      }
    }

    if (forceProbe && requiredMinBlock === undefined) break;

    const left = deadline - Date.now();
    if (left <= 0) break;
    await sleepAbortable(Math.min(pollMs, left), signal);
  }

  flushRpcCache(
    config,
    chainId,
    maxBlock(requiredMinBlock, maxBlock(observed, highestHealthyHead(pool))),
  );
}

/** Freshly observed nonces for an account on a chain. */
export interface NonceSnapshot {
  latest?: number;
  pending?: number;
  next?: number;
}

function toSafeNonce(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function isSafeConnection(config: Config): boolean {
  try {
    return getConnection(config)?.connector?.type === "safe";
  } catch {
    return false;
  }
}

/**
 * Queries live `pending` and `latest` nonces for `account` on `chainId`. When `hash` (or `minNonce`)
 * is provided for an EOA transaction sent by `account`, waits for RPC nodes to reflect at least
 * `confirmedNonce + 1` (re-flushing & probing if a node still lags) so the next transaction never
 * starts against a stale nonce.
 */
export async function refreshAccountNonce(
  config: Config,
  {
    chainId,
    account,
    hash,
    minNonce,
    signal,
    timeoutMs = HEAD_SYNC_TIMEOUT_MS,
    pollMs = HEAD_SYNC_POLL_MS,
  }: {
    chainId: ChainId;
    account: Address;
    hash?: Hash;
    minNonce?: number;
    signal?: AbortSignal;
    timeoutMs?: number;
    pollMs?: number;
  },
): Promise<NonceSnapshot> {
  signal?.throwIfAborted();
  const deadline = Date.now() + timeoutMs;
  const pool = poolFor(config, chainId);
  let targetNonce = toSafeNonce(minNonce);

  if (targetNonce === undefined && hash && !isSafeConnection(config)) {
    const remaining = Math.min(deadline - Date.now(), 2_000);
    if (remaining > 0) {
      const tx = await withTimeout(
        getTransaction(config, { chainId, hash }),
        remaining,
        signal,
      ).catch((error) => {
        if (signal?.aborted) throw error;
        return undefined;
      });
      if (
        tx &&
        typeof tx.from === "string" &&
        tx.from.toLowerCase() === account.toLowerCase()
      ) {
        const txNonce = toSafeNonce(tx.nonce);
        if (txNonce !== undefined) targetNonce = txNonce + 1;
      }
    }
  }

  const readOnce = async (remaining: number): Promise<NonceSnapshot> => {
    const settled = await withTimeout(
      Promise.allSettled([
        getTransactionCount(config, {
          chainId,
          address: account,
          blockTag: "pending",
        }),
        getTransactionCount(config, {
          chainId,
          address: account,
          blockTag: "latest",
        }),
      ]),
      remaining,
      signal,
    ).catch((error) => {
      if (signal?.aborted) throw error;
      return undefined;
    });
    if (!settled) return {};
    const pending =
      settled[0].status === "fulfilled"
        ? toSafeNonce(settled[0].value)
        : undefined;
    const latest =
      settled[1].status === "fulfilled"
        ? toSafeNonce(settled[1].value)
        : undefined;
    const next =
      pending !== undefined && latest !== undefined
        ? Math.max(pending, latest)
        : (pending ?? latest);
    return { latest, pending, next };
  };

  let snapshot: NonceSnapshot = {};
  for (;;) {
    signal?.throwIfAborted();
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;

    snapshot = await readOnce(remaining);
    const satisfied =
      targetNonce === undefined ||
      (snapshot.next !== undefined && snapshot.next >= targetNonce);
    if (satisfied || isMock(config)) return snapshot;

    const left = deadline - Date.now();
    if (left <= 0) break;

    flushRpcCache(config, chainId);
    if (typeof pool?.probe === "function") {
      await withTimeout(pool.probe(), left, signal).catch((error) => {
        if (signal?.aborted) throw error;
        return undefined;
      });
      flushRpcCache(config, chainId, highestHealthyHead(pool));
    }

    const sleepLeft = deadline - Date.now();
    if (sleepLeft <= 0) break;
    await sleepAbortable(Math.min(pollMs, sleepLeft), signal);
  }

  return snapshot;
}

/**
 * Re-scans on-chain state after a transaction completes (or settles after an error):
 * 1. Flushes stale RPC read caches and syncs `chainId` to at least `blockNumber` (or latest head when `forceProbe` is set).
 * 2. When `account` is supplied, verifies and refreshes live `pending` and `latest` nonces.
 * 3. Optionally purges cached `["swap"]` quotes so no pre-tx quote survives as stale data or placeholderData.
 * 4. Marks dependent queries (`["mintable"]`) stale immediately so nothing trusts pre-tx data.
 * 5. Cancels any pre-tx in-flight fetches and refetches all primary chain-state queries.
 * 6. Re-scans dependent queries (`["mintable"]`) once primary stakes/balances/chain globals settle.
 */
export async function rescanAfterTransaction(
  config: Config,
  queryClient: QueryClient,
  options: {
    chainId?: ChainId;
    blockNumber?: bigint;
    account?: Address;
    hash?: Hash;
    minNonce?: number;
    forceProbe?: boolean;
    purgeSwapQuotes?: boolean;
    signal?: AbortSignal;
    syncTimeoutMs?: number;
    rescanTimeoutMs?: number;
    pollMs?: number;
  } = {},
): Promise<void> {
  const {
    chainId,
    blockNumber,
    account,
    hash,
    minNonce,
    forceProbe = false,
    purgeSwapQuotes = false,
    signal,
    syncTimeoutMs = HEAD_SYNC_TIMEOUT_MS,
    rescanTimeoutMs = RESCAN_TIMEOUT_MS,
    pollMs = HEAD_SYNC_POLL_MS,
  } = options;

  if (chainId !== undefined) {
    await syncChainHead(config, chainId, blockNumber, {
      signal,
      timeoutMs: syncTimeoutMs,
      pollMs,
      forceProbe,
    }).catch((error) => {
      if (signal?.aborted) throw error;
      flushRpcCache(config, chainId, blockNumber);
    });
    if (account) {
      await refreshAccountNonce(config, {
        chainId,
        account,
        hash,
        minNonce,
        signal,
        timeoutMs: syncTimeoutMs,
        pollMs,
      }).catch((error) => {
        if (signal?.aborted) throw error;
      });
    }
  } else {
    flushRpcCache(config);
  }

  if (purgeSwapQuotes) {
    await queryClient.cancelQueries(
      { queryKey: ["swap"] },
      { silent: true, revert: false },
    );
    queryClient.removeQueries({ queryKey: ["swap"] });
  }

  // Abort any pre-tx dependent reads and mark them stale immediately so nothing trusts pre-tx mint/loan data.
  await Promise.allSettled(
    DEPENDENT_RESCAN_KEYS.map(async (queryKey) => {
      await queryClient.cancelQueries(
        { queryKey },
        { silent: true, revert: false },
      );
      await queryClient.invalidateQueries({ queryKey, refetchType: "none" });
    }),
  );

  const run = (async () => {
    await Promise.allSettled(
      PRIMARY_RESCAN_KEYS.map(async (queryKey) => {
        // Cancel even initial-load (`data === undefined`) in-flight fetches so pre-tx data cannot land later.
        await queryClient.cancelQueries(
          { queryKey },
          { silent: true, revert: false },
        );
        await queryClient.invalidateQueries(
          { queryKey },
          { cancelRefetch: true },
        );
      }),
    );
    await Promise.allSettled(
      DEPENDENT_RESCAN_KEYS.map(async (queryKey) => {
        await queryClient.cancelQueries(
          { queryKey },
          { silent: true, revert: false },
        );
        await queryClient.invalidateQueries(
          { queryKey },
          { cancelRefetch: true },
        );
      }),
    );
  })();

  await withTimeout(run, rescanTimeoutMs, signal);
}

/**
 * Fully refreshes chain head, RPC caches, account nonces, balances, fees, allowances,
 * bridge state, stakes, and swap quotes before repeating a transaction via "Again".
 */
export async function refreshForRepeat(
  config: Config,
  queryClient: QueryClient,
  options: {
    chainId: ChainId;
    account?: Address;
    hash?: Hash;
    blockNumber?: bigint;
    minNonce?: number;
    signal?: AbortSignal;
    syncTimeoutMs?: number;
    rescanTimeoutMs?: number;
    pollMs?: number;
  },
): Promise<void> {
  await rescanAfterTransaction(config, queryClient, {
    ...options,
    forceProbe: true,
    purgeSwapQuotes: true,
  });
}
