import type { QueryClient } from "@tanstack/react-query";
import { type Config, getBlockNumber } from "@wagmi/core";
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
 * quotes, and wagmi reads all reflect the confirmed block before dependent mint/loan queries run.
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
  ["swap"],
  ["estimateFeesPerGas"],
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

/**
 * Ensures the RPC transport for `chainId` has flushed pre-transaction cached reads and observed a
 * head at or above `minBlock` (bounded by `timeoutMs`) before chain queries re-scan state.
 */
export async function syncChainHead(
  config: Config,
  chainId: ChainId,
  minBlock?: bigint,
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    pollMs?: number;
  } = {},
): Promise<void> {
  const {
    signal,
    timeoutMs = HEAD_SYNC_TIMEOUT_MS,
    pollMs = HEAD_SYNC_POLL_MS,
  } = options;
  signal?.throwIfAborted();
  flushRpcCache(config, chainId, minBlock);
  if (minBlock === undefined || minBlock < 0n || isMock(config)) return;

  const pool = poolFor(config, chainId);
  const numericMinBlock = toSafeBlockNumber(minBlock);
  const poolReached = (): boolean | undefined => {
    if (typeof pool?.snapshot !== "function" || numericMinBlock === undefined) {
      return undefined;
    }
    try {
      return pool
        .snapshot()
        .some(
          (endpoint) =>
            !endpoint.ejected &&
            !endpoint.quarantined &&
            typeof endpoint.head === "number" &&
            endpoint.head >= numericMinBlock,
        );
    } catch {
      return undefined;
    }
  };

  if (poolReached() === true) return;

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    signal?.throwIfAborted();
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;

    if (typeof pool?.probe === "function") {
      await withTimeout(pool.probe(), remaining, signal).catch((error) => {
        if (signal?.aborted) throw error;
        return undefined;
      });
      if (poolReached() === true) {
        // Re-flush after the probe observes >= minBlock so no concurrent pre-tx read stays cached.
        flushRpcCache(config, chainId, minBlock);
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
      if (typeof head === "bigint" && head >= minBlock) return;
    }

    const left = deadline - Date.now();
    if (left <= 0) break;
    await sleepAbortable(Math.min(pollMs, left), signal);
  }

  flushRpcCache(config, chainId, minBlock);
}

/**
 * Re-scans on-chain state after a transaction completes (or settles after an error):
 * 1. Flushes stale RPC read caches and syncs `chainId` to at least `blockNumber`.
 * 2. Marks dependent queries (`["mintable"]`) stale immediately so nothing trusts pre-tx data.
 * 3. Cancels any pre-tx in-flight fetches and refetches all primary chain-state queries.
 * 4. Re-scans dependent queries (`["mintable"]`) once primary stakes/balances/chain globals settle.
 */
export async function rescanAfterTransaction(
  config: Config,
  queryClient: QueryClient,
  options: {
    chainId?: ChainId;
    blockNumber?: bigint;
    signal?: AbortSignal;
    syncTimeoutMs?: number;
    rescanTimeoutMs?: number;
    pollMs?: number;
  } = {},
): Promise<void> {
  const {
    chainId,
    blockNumber,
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
    }).catch((error) => {
      if (signal?.aborted) throw error;
      flushRpcCache(config, chainId, blockNumber);
    });
  } else {
    flushRpcCache(config);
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
