import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import type { Address, Hash, Hex } from "viem";
import { useConfig } from "wagmi";
import { isMock } from "../mock/config";
import { rescanAfterTransaction } from "./rescan";
import { slippage } from "./settings";
import { confirmTransaction } from "./transfer";
import { executeTwapChunk, sweepKeeperGas, type TwapOrder } from "./twap";

export type KeeperState =
  | "waiting"
  | "executing"
  | "paused_manual"
  | "paused_impact"
  | "paused_floor"
  | "paused_allowance"
  | "paused_gas"
  | "no_keeper"
  | "done"
  | "cancelled";

export interface TwapRuntime {
  state: KeeperState;
  nextRunAt?: number;
  lastTxHash?: Hash;
  lastImpact?: number;
  lastError?: string;
}

const KEY_RE = /^0x[0-9a-f]{64}$/i;
const LEASE_TTL_MS = 90_000;
const RETRY_DELAY_MS = 30_000;
const TICK_MS = 2_000;

const scopeOf = (mock: boolean) => (mock ? "demo" : "live");
const keepersStorageKey = (mock: boolean) =>
  `heartdapp.twap.keepers.${scopeOf(mock)}`;
const pausedStorageKey = (mock: boolean) =>
  `heartdapp.twap.paused.${scopeOf(mock)}`;
const leaseStorageKey = (mock: boolean, orderKey: string) =>
  `heartdapp.twap.lease.${scopeOf(mock)}.${orderKey}`;

const memoryKeepers: Record<"demo" | "live", Record<string, Hex>> = {
  demo: {},
  live: {},
};
const memoryPaused: Record<"demo" | "live", Set<string>> = {
  demo: new Set(),
  live: new Set(),
};

const runtimes = new Map<string, TwapRuntime>();
const pendingOrders = new Map<string, TwapOrder>();
const inFlight = new Set<string>();
const swept = new Set<string>();
const listeners = new Set<() => void>();

let pendingSnapshot: readonly TwapOrder[] = [];

function refreshPendingSnapshot() {
  pendingSnapshot = [...pendingOrders.values()];
}

/**
 * Records a newly broadcast `createOrder` transaction immediately so the Portfolio TWAP section
 * appears under Bridge right away (even if the user closes the drawer before block confirmation).
 */
export function rememberPendingTwap(order: TwapOrder, txHash: Hash) {
  pendingOrders.set(order.keeper.toLowerCase(), order);
  runtimes.set(order.key, {
    state: "executing",
    lastTxHash: txHash,
  });
  refreshPendingSnapshot();
  notify();
}

/** Removes a pending TWAP placeholder once confirmed on-chain or if `createOrder` failed. */
export function clearPendingTwap(keeperAddress: Address) {
  const key = keeperAddress.toLowerCase();
  if (!pendingOrders.delete(key)) return;
  refreshPendingSnapshot();
  notify();
}

/** Reactively subscribes to pending (confirming) TWAP orders created in this session. */
export function usePendingTwapOrders(
  accounts: readonly Address[],
): readonly TwapOrder[] {
  const all = useSyncExternalStore(
    subscribe,
    () => pendingSnapshot,
    () => EMPTY_PENDING,
  );
  if (all.length === 0 || accounts.length === 0) return EMPTY_PENDING;
  const set = new Set(accounts.map((a) => a.toLowerCase()));
  return all.filter((order) => set.has(order.owner.toLowerCase()));
}

const EMPTY_PENDING: readonly TwapOrder[] = [];

function notify() {
  for (const listener of listeners) listener();
}

function readMap(storageKey: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, string>;
  } catch {
    return {};
  }
}

function writeMap(storageKey: string, map: Record<string, string>) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(map));
  } catch {
    // Storage unavailable (private mode/quota): in-memory map still works for this session.
  }
}

/** Saves an ephemeral browser keeper key indexed by keeper address (lowercase) so order confirmation binds automatically. */
export function saveKeeperKey(
  mock: boolean,
  keeperAddress: Address,
  privateKey: Hex,
) {
  if (!KEY_RE.test(privateKey)) return;
  const scope = scopeOf(mock);
  const addr = keeperAddress.toLowerCase();
  memoryKeepers[scope][addr] = privateKey;
  const stored = readMap(keepersStorageKey(mock));
  stored[addr] = privateKey;
  writeMap(keepersStorageKey(mock), stored);
  notify();
}

/** Loads the browser's ephemeral keeper private key for `keeperAddress`, if present on this browser. */
export function loadKeeperKey(
  mock: boolean,
  keeperAddress: Address,
): Hex | undefined {
  const scope = scopeOf(mock);
  const addr = keeperAddress.toLowerCase();
  const inMem = memoryKeepers[scope][addr];
  if (inMem && KEY_RE.test(inMem)) return inMem;
  const stored = readMap(keepersStorageKey(mock))[addr];
  if (stored && KEY_RE.test(stored)) {
    memoryKeepers[scope][addr] = stored as Hex;
    return stored as Hex;
  }
  return undefined;
}

/** Removes a finished/cancelled keeper key after its leftover gas has been swept. */
export function removeKeeperKey(mock: boolean, keeperAddress: Address) {
  const scope = scopeOf(mock);
  const addr = keeperAddress.toLowerCase();
  delete memoryKeepers[scope][addr];
  const stored = readMap(keepersStorageKey(mock));
  delete stored[addr];
  writeMap(keepersStorageKey(mock), stored);
  notify();
}

export function isOrderPaused(mock: boolean, orderKey: string): boolean {
  const scope = scopeOf(mock);
  if (memoryPaused[scope].has(orderKey)) return true;
  const stored = readMap(pausedStorageKey(mock));
  return stored[orderKey] === "1";
}

export function setOrderPaused(
  mock: boolean,
  orderKey: string,
  paused: boolean,
) {
  const scope = scopeOf(mock);
  const stored = readMap(pausedStorageKey(mock));
  if (paused) {
    memoryPaused[scope].add(orderKey);
    stored[orderKey] = "1";
  } else {
    memoryPaused[scope].delete(orderKey);
    delete stored[orderKey];
  }
  writeMap(pausedStorageKey(mock), stored);
  const prev = runtimes.get(orderKey);
  runtimes.set(orderKey, {
    ...prev,
    state: paused ? "paused_manual" : "waiting",
    nextRunAt: paused ? undefined : Date.now(),
    lastError: undefined,
  });
  notify();
}

function setRuntime(orderKey: string, next: TwapRuntime) {
  runtimes.set(orderKey, next);
  notify();
}

function tryAcquireLease(mock: boolean, orderKey: string): string | undefined {
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const key = leaseStorageKey(mock, orderKey);
  const now = Date.now();
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as { token?: string; expiresAt?: number };
      if (typeof parsed.expiresAt === "number" && parsed.expiresAt > now) {
        return undefined;
      }
    }
    localStorage.setItem(
      key,
      JSON.stringify({ token, expiresAt: now + LEASE_TTL_MS }),
    );
    return token;
  } catch {
    return token;
  }
}

function releaseLease(mock: boolean, orderKey: string, token: string) {
  const key = leaseStorageKey(mock, orderKey);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { token?: string };
    if (parsed.token === token) localStorage.removeItem(key);
  } catch {
    // Ignore storage errors on cleanup.
  }
}

/** Computes baseline runtime state for an order when no transient error/execution is active. */
export function deriveRuntime(
  order: TwapOrder,
  mock: boolean,
  stored?: TwapRuntime,
): TwapRuntime {
  if (!order.active) {
    return {
      ...stored,
      state: order.remaining === 0n ? "done" : "cancelled",
      nextRunAt: undefined,
    };
  }
  if (stored?.state === "executing") return stored;
  const hasKey = loadKeeperKey(mock, order.keeper) !== undefined;
  if (!hasKey) {
    return { ...stored, state: "no_keeper", nextRunAt: undefined };
  }
  if (isOrderPaused(mock, order.key)) {
    return { ...stored, state: "paused_manual", nextRunAt: undefined };
  }
  let scheduledMs: number;
  if (order.minInterval === 0) {
    scheduledMs =
      order.lastExecutedBlock > 0n &&
      order.chainBlock <= order.lastExecutedBlock
        ? order.fetchedAt + 2_000
        : order.fetchedAt;
  } else {
    const remainingSec =
      order.lastExecutedAt > 0
        ? Math.max(
            0,
            order.lastExecutedAt + order.minInterval - order.chainTime,
          )
        : 0;
    scheduledMs = order.fetchedAt + remainingSec * 1_000;
  }
  if (
    stored &&
    (stored.state === "paused_impact" ||
      stored.state === "paused_floor" ||
      stored.state === "paused_allowance" ||
      stored.state === "paused_gas")
  ) {
    return {
      ...stored,
      nextRunAt: Math.max(scheduledMs, stored.nextRunAt ?? scheduledMs),
    };
  }
  return {
    ...stored,
    state: "waiting",
    nextRunAt: Math.max(scheduledMs, stored?.nextRunAt ?? scheduledMs),
  };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Reactive browser keeper status for a single TWAP order. */
export function useTwapRuntime(order: TwapOrder): TwapRuntime {
  const config = useConfig();
  const mock = isMock(config);
  const stored = useSyncExternalStore(
    subscribe,
    () => runtimes.get(order.key),
    () => undefined,
  );
  return deriveRuntime(order, mock, stored);
}

/**
 * Background browser keeper loop: executes due chunks for active TWAP orders whose ephemeral
 * keeper key lives on this browser, and sweeps leftover keeper gas once an order finishes.
 */
export function useTwapKeeper(orders: readonly TwapOrder[]) {
  const config = useConfig();
  const queryClient = useQueryClient();
  const mock = isMock(config);
  const hasRunnable = orders.some(
    (order) =>
      order.active &&
      !isOrderPaused(mock, order.key) &&
      loadKeeperKey(mock, order.keeper) !== undefined,
  );

  // Request a screen Wake Lock while active TWAP chunks are running so desktop browsers stay awake.
  useEffect(() => {
    if (!hasRunnable || typeof navigator === "undefined") return;
    const wakeLock = (
      navigator as Navigator & {
        wakeLock?: {
          request: (
            type: "screen",
          ) => Promise<{ release: () => Promise<void> }>;
        };
      }
    ).wakeLock;
    if (!wakeLock) return;
    let sentinel: { release: () => Promise<void> } | undefined;
    let active = true;
    void wakeLock
      .request("screen")
      .then((lock) => {
        if (active) sentinel = lock;
        else void lock.release().catch(() => {});
      })
      .catch(() => {});
    return () => {
      active = false;
      void sentinel?.release().catch(() => {});
    };
  }, [hasRunnable]);

  useEffect(() => {
    let cancelled = false;

    const tick = async () => {
      const now = Date.now();
      for (const order of orders) {
        if (cancelled) return;
        // Pending createOrder placeholders (orderId === 0n) wait for on-chain confirmation before executing chunks.
        if (order.orderId === 0n) continue;
        const privateKey = loadKeeperKey(mock, order.keeper);

        // Sweep leftover gas back to the owner once an order finishes or is cancelled.
        if (!order.active) {
          if (privateKey && !swept.has(order.key) && !inFlight.has(order.key)) {
            swept.add(order.key);
            void sweepKeeperGas(
              config,
              order.chainId,
              order.keeper,
              privateKey,
              order.owner,
            )
              .then(async (hash) => {
                if (hash) {
                  await confirmTransaction(
                    config,
                    {
                      chainId: order.chainId,
                      hash,
                    },
                    () => {},
                  ).catch(() => {});
                  await rescanAfterTransaction(config, queryClient, {
                    chainId: order.chainId,
                  }).catch(() => {});
                }
                removeKeeperKey(mock, order.keeper);
              })
              .catch(() => {
                swept.delete(order.key);
              });
          }
          continue;
        }

        if (!privateKey || isOrderPaused(mock, order.key)) continue;
        if (inFlight.has(order.key)) continue;

        const current = deriveRuntime(order, mock, runtimes.get(order.key));
        if (current.nextRunAt && now < current.nextRunAt) continue;

        const lease = tryAcquireLease(mock, order.key);
        if (!lease) continue;
        inFlight.add(order.key);
        setRuntime(order.key, {
          ...current,
          state: "executing",
          lastError: undefined,
        });

        try {
          const outcome = await executeTwapChunk(
            config,
            order,
            privateKey,
            slippage.get(),
          );
          if (cancelled) return;
          switch (outcome.kind) {
            case "sent": {
              setRuntime(order.key, {
                state: "executing",
                lastTxHash: outcome.hash,
              });
              const confirmed = await confirmTransaction(
                config,
                {
                  chainId: order.chainId,
                  hash: outcome.hash,
                },
                () => {},
              );
              await rescanAfterTransaction(config, queryClient, {
                chainId: order.chainId,
                blockNumber: confirmed.blockNumber,
              }).catch(() => {});
              setRuntime(order.key, {
                state: "waiting",
                lastTxHash: outcome.hash,
                nextRunAt:
                  Date.now() +
                  (order.minInterval === 0 ? 2_000 : order.minInterval * 1_000),
              });
              break;
            }
            case "inactive":
              setRuntime(order.key, { state: "done" });
              await rescanAfterTransaction(config, queryClient, {
                chainId: order.chainId,
              }).catch(() => {});
              break;
            case "wait":
              setRuntime(order.key, {
                ...current,
                state: "waiting",
                nextRunAt: outcome.readyAtMs,
              });
              break;
            case "paused_impact":
              setRuntime(order.key, {
                ...current,
                state: "paused_impact",
                lastImpact: outcome.impact,
                nextRunAt: Date.now() + RETRY_DELAY_MS,
              });
              break;
            case "paused_floor":
              setRuntime(order.key, {
                ...current,
                state: "paused_floor",
                nextRunAt: Date.now() + RETRY_DELAY_MS,
              });
              break;
            case "paused_allowance":
              setRuntime(order.key, {
                ...current,
                state: "paused_allowance",
                nextRunAt: Date.now() + RETRY_DELAY_MS,
              });
              break;
            case "paused_gas":
              setRuntime(order.key, {
                ...current,
                state: "paused_gas",
                nextRunAt: Date.now() + RETRY_DELAY_MS,
              });
              break;
            case "no_quote":
              setRuntime(order.key, {
                ...current,
                state: "waiting",
                nextRunAt: Date.now() + RETRY_DELAY_MS,
              });
              break;
          }
        } catch (error) {
          if (!cancelled) {
            setRuntime(order.key, {
              ...current,
              state: "waiting",
              nextRunAt: Date.now() + RETRY_DELAY_MS,
              lastError:
                error instanceof Error ? error.message : "Chunk failed",
            });
          }
        } finally {
          inFlight.delete(order.key);
          releaseLease(mock, order.key, lease);
        }
      }
    };

    void tick();
    const timer = setInterval(() => {
      void tick();
    }, TICK_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [config, mock, orders, queryClient]);
}
