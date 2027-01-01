import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import {
  getBlockNumber,
  getConnection,
  getTransaction,
  getTransactionCount,
  waitForTransactionReceipt,
} from "@wagmi/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Hash } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Config, WagmiContext } from "wagmi";
import { ClaimRewardsPanel } from "../src/components/mint-panels";
import { DEMO_ACCOUNT } from "../src/lib/demo";
import {
  DEPENDENT_RESCAN_KEYS,
  flushRpcCache,
  PRIMARY_RESCAN_KEYS,
  refreshAccountNonce,
  refreshForRepeat,
  rescanAfterTransaction,
  syncChainHead,
} from "../src/lib/rescan";
import { confirmTransaction } from "../src/lib/transfer";
import { executeTransaction, useTransaction } from "../src/lib/use-transaction";
import { waitForSafeTransaction } from "../src/lib/wallet";
import { createMockConfig } from "../src/mock/config";

vi.mock("@wagmi/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@wagmi/core")>();
  return {
    ...actual,
    getBlockNumber: vi.fn(),
    getConnection: vi.fn(),
    getTransaction: vi.fn(),
    getTransactionCount: vi.fn(),
    waitForTransactionReceipt: vi.fn(),
  };
});

const HASH = `0x${"aa".repeat(32)}` as Hash;
const ONCHAIN_HASH = `0x${"bb".repeat(32)}` as Hash;
const nothing = async () => null;

function createLivePoolConfig(
  pools: Partial<
    Record<
      1 | 369,
      {
        invalidateCache: ReturnType<typeof vi.fn>;
        probe: ReturnType<typeof vi.fn>;
        snapshot: ReturnType<typeof vi.fn>;
      }
    >
  >,
): Config {
  return {
    getClient: ({ chainId }: { chainId: 1 | 369 }) => ({
      transport: pools[chainId],
    }),
  } as unknown as Config;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getConnection).mockReturnValue({
    chainId: 1,
    address: DEMO_ACCOUNT,
    status: "connected",
  } as never);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("confirmTransaction & waitForSafeTransaction receipt block numbers", () => {
  it("returns blockNumber from waitForTransactionReceipt", async () => {
    const mockConfig = createMockConfig(DEMO_ACCOUNT, {
      1: nothing,
      369: nothing,
    });
    vi.mocked(waitForTransactionReceipt).mockResolvedValueOnce({
      blockNumber: 21_500_000n,
      status: "success",
    } as never);

    const confirmed = await confirmTransaction(
      mockConfig,
      { chainId: 1, hash: HASH },
      vi.fn(),
    );
    expect(confirmed).toEqual({ blockNumber: 21_500_000n });
  });

  it("parses hex blockNumber from Safe wallet_getCallsStatus and eth_getTransactionReceipt", async () => {
    const provider = {
      request: vi.fn<({ method }: { method: string }) => Promise<unknown>>(
        async ({ method }) => {
          if (method === "wallet_getCallsStatus") {
            return {
              status: 200,
              receipts: [
                {
                  transactionHash: ONCHAIN_HASH,
                  blockNumber: "0x14810c0",
                  status: "0x1",
                },
              ],
            };
          }
          return null;
        },
      ),
    };
    vi.mocked(getConnection).mockReturnValue({
      chainId: 1,
      address: DEMO_ACCOUNT,
      status: "connected",
      connector: {
        type: "safe",
        getProvider: async () => provider,
      },
    } as never);

    const onHash = vi.fn();
    const res1 = await waitForSafeTransaction({} as Config, HASH, {
      onHash,
      timeout: 5_000,
      pollMs: 10,
    });
    expect(onHash).toHaveBeenCalledWith(ONCHAIN_HASH);
    expect(res1).toEqual({ blockNumber: 0x14810c0n });

    // Fallback path: wallet_getCallsStatus unsupported -> eth_getTransactionReceipt.
    provider.request.mockImplementation(
      async ({ method }: { method: string }) => {
        if (method === "wallet_getCallsStatus") {
          throw new Error("Method not supported");
        }
        return {
          transactionHash: ONCHAIN_HASH,
          blockNumber: "0x14810c1",
          status: "0x1",
        };
      },
    );
    const res2 = await waitForSafeTransaction({} as Config, HASH, {
      onHash: vi.fn(),
      timeout: 5_000,
      pollMs: 10,
    });
    expect(res2).toEqual({ blockNumber: 0x14810c1n });
  });
});

describe("syncChainHead & flushRpcCache", () => {
  it("flushes tx chain with minBlock and sibling chain without minBlock", () => {
    const ethPool = {
      invalidateCache: vi.fn(),
      probe: vi.fn(async () => {}),
      snapshot: vi.fn(() => [{ head: 100 }]),
    };
    const plsPool = {
      invalidateCache: vi.fn(),
      probe: vi.fn(async () => {}),
      snapshot: vi.fn(() => [{ head: 500 }]),
    };
    const config = createLivePoolConfig({ 1: ethPool, 369: plsPool });

    flushRpcCache(config, 1, 100n);
    expect(ethPool.invalidateCache).toHaveBeenCalledWith({ minBlock: 100 });
    expect(plsPool.invalidateCache).toHaveBeenCalledWith();
  });

  it("probes smart-rpc until an endpoint catches up to minBlock, then re-flushes cache", async () => {
    let head = 99;
    let probes = 0;
    const ethPool = {
      invalidateCache: vi.fn(),
      probe: vi.fn(async () => {
        probes += 1;
        if (probes >= 2) head = 100;
      }),
      snapshot: vi.fn(() => [{ head, ejected: false, quarantined: false }]),
    };
    const plsPool = {
      invalidateCache: vi.fn(),
      probe: vi.fn(async () => {}),
      snapshot: vi.fn(() => []),
    };
    const config = createLivePoolConfig({ 1: ethPool, 369: plsPool });

    await syncChainHead(config, 1, 100n, { timeoutMs: 2_000, pollMs: 1 });
    expect(probes).toBe(2);
    // Initial flush + post-sync re-flush.
    expect(ethPool.invalidateCache).toHaveBeenCalledTimes(2);
    expect(ethPool.invalidateCache).toHaveBeenLastCalledWith({ minBlock: 100 });
  });

  it("skips probing immediately when a healthy endpoint already holds minBlock", async () => {
    const ethPool = {
      invalidateCache: vi.fn(),
      probe: vi.fn(async () => {}),
      snapshot: vi.fn(() => [
        { head: 99, ejected: false, quarantined: false },
        { head: 101, ejected: false, quarantined: false },
      ]),
    };
    const config = createLivePoolConfig({ 1: ethPool });

    await syncChainHead(config, 1, 100n, { timeoutMs: 2_000, pollMs: 1 });
    expect(ethPool.probe).not.toHaveBeenCalled();
    expect(ethPool.invalidateCache).toHaveBeenCalledWith({ minBlock: 100 });
  });

  it("falls back to getBlockNumber({ cacheTime: 0 }) on non-smart-rpc transports", async () => {
    const plainConfig = {} as Config;
    vi.mocked(getBlockNumber)
      .mockResolvedValueOnce(99n)
      .mockResolvedValueOnce(100n);

    await syncChainHead(plainConfig, 369, 100n, {
      timeoutMs: 2_000,
      pollMs: 1,
    });
    expect(getBlockNumber).toHaveBeenCalledTimes(2);
    expect(getBlockNumber).toHaveBeenCalledWith(plainConfig, {
      chainId: 369,
      cacheTime: 0,
    });
  });

  it("returns cleanly without hanging when endpoints never reach minBlock before timeout", async () => {
    const ethPool = {
      invalidateCache: vi.fn(),
      probe: vi.fn(async () => {}),
      snapshot: vi.fn(() => [{ head: 99, ejected: false, quarantined: false }]),
    };
    const config = createLivePoolConfig({ 1: ethPool });

    await expect(
      syncChainHead(config, 1, 100n, { timeoutMs: 15, pollMs: 5 }),
    ).resolves.toBeUndefined();
    expect(ethPool.probe).toHaveBeenCalled();
  });

  it("force-probes the newest head, advances minBlock, and refreshes viem getBlockNumber cache when forceProbe is true", async () => {
    let head = 100;
    const ethPool = {
      invalidateCache: vi.fn(),
      probe: vi.fn(async () => {
        head += 4;
      }),
      snapshot: vi.fn(() => [{ head, ejected: false, quarantined: false }]),
    };
    const config = createLivePoolConfig({ 1: ethPool });
    vi.mocked(getBlockNumber).mockResolvedValue(104n as never);

    // Even though head (100) already satisfied minBlock (100), forceProbe pulls the newer head (104).
    await syncChainHead(config, 1, 100n, {
      forceProbe: true,
      timeoutMs: 2_000,
      pollMs: 1,
    });
    expect(ethPool.probe).toHaveBeenCalledOnce();
    expect(ethPool.invalidateCache).toHaveBeenLastCalledWith({ minBlock: 104 });
    expect(getBlockNumber).toHaveBeenCalledWith(config, {
      chainId: 1,
      cacheTime: 0,
    });

    // Also works when minBlock is omitted.
    ethPool.probe.mockClear();
    ethPool.invalidateCache.mockClear();
    vi.mocked(getBlockNumber).mockClear();
    vi.mocked(getBlockNumber).mockResolvedValue(108n as never);
    await syncChainHead(config, 1, undefined, {
      forceProbe: true,
      timeoutMs: 2_000,
      pollMs: 1,
    });
    expect(ethPool.probe).toHaveBeenCalledOnce();
    expect(ethPool.invalidateCache).toHaveBeenLastCalledWith({ minBlock: 108 });
    expect(getBlockNumber).toHaveBeenCalledWith(config, {
      chainId: 1,
      cacheTime: 0,
    });
  });
});

describe("refreshAccountNonce & refreshForRepeat", () => {
  it("queries pending and latest nonces and polls until RPC advances past the confirmed EOA tx nonce", async () => {
    let head = 200;
    let nonceReads = 0;
    const ethPool = {
      invalidateCache: vi.fn(),
      probe: vi.fn(async () => {
        head = 201;
      }),
      snapshot: vi.fn(() => [{ head, ejected: false, quarantined: false }]),
    };
    const config = createLivePoolConfig({ 1: ethPool });

    vi.mocked(getTransaction).mockResolvedValueOnce({
      from: DEMO_ACCOUNT,
      nonce: 11,
    } as never);
    vi.mocked(getTransactionCount).mockImplementation(async (_c, params) => {
      nonceReads += 1;
      // First round lags at nonce 11; second round catches up to confirmed nonce 12 (pending 13).
      if (nonceReads <= 2) return 11;
      return params.blockTag === "pending" ? 13 : 12;
    });

    const snapshot = await refreshAccountNonce(config, {
      chainId: 1,
      account: DEMO_ACCOUNT,
      hash: HASH,
      timeoutMs: 2_000,
      pollMs: 1,
    });
    expect(snapshot).toEqual({ latest: 12, pending: 13, next: 13 });
    expect(ethPool.probe).toHaveBeenCalledOnce();
    expect(ethPool.invalidateCache).toHaveBeenLastCalledWith({ minBlock: 201 });
  });

  it("skips tx.nonce + 1 waiting for Safe connectors or relayer-submitted transactions", async () => {
    const config = createLivePoolConfig({
      1: {
        invalidateCache: vi.fn(),
        probe: vi.fn(async () => {}),
        snapshot: vi.fn(() => [{ head: 300 }]),
      },
    });
    vi.mocked(getConnection).mockReturnValue({
      chainId: 1,
      address: DEMO_ACCOUNT,
      status: "connected",
      connector: { type: "safe" },
    } as never);
    vi.mocked(getTransactionCount).mockResolvedValue(1);

    const safeResult = await refreshAccountNonce(config, {
      chainId: 1,
      account: DEMO_ACCOUNT,
      hash: HASH,
      timeoutMs: 500,
      pollMs: 1,
    });
    expect(safeResult).toEqual({ latest: 1, pending: 1, next: 1 });
    expect(getTransaction).not.toHaveBeenCalled();
  });

  it("refreshForRepeat force-probes head, refreshes nonces, purges cached swap quotes, and refetches all query roots", async () => {
    let head = 500;
    const ethPool = {
      invalidateCache: vi.fn(),
      probe: vi.fn(async () => {
        head = 505;
      }),
      snapshot: vi.fn(() => [{ head, ejected: false, quarantined: false }]),
    };
    const config = createLivePoolConfig({ 369: ethPool });
    vi.mocked(getBlockNumber).mockResolvedValue(505n as never);
    vi.mocked(getTransaction).mockResolvedValueOnce({
      from: DEMO_ACCOUNT,
      nonce: 7,
    } as never);
    vi.mocked(getTransactionCount).mockResolvedValue(8);

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    // Seed a stale paused swap quote and a transactionCount entry.
    client.setQueryData(["swap", 369, "COM", "USDC", "100"], {
      amountOut: 123n,
    });
    client.setQueryData(["transactionCount", { chainId: 369 }], 7);

    const invalidatedKeys: unknown[] = [];
    const origInvalidate = client.invalidateQueries.bind(client);
    vi.spyOn(client, "invalidateQueries").mockImplementation(
      async (filters, options) => {
        if (filters?.refetchType !== "none") {
          invalidatedKeys.push(filters?.queryKey?.[0]);
        }
        return origInvalidate(filters, options);
      },
    );

    await refreshForRepeat(config, client, {
      chainId: 369,
      account: DEMO_ACCOUNT,
      hash: HASH,
      blockNumber: 500n,
      syncTimeoutMs: 1_000,
      rescanTimeoutMs: 2_000,
      pollMs: 1,
    });

    // Forced probe pulled block 505 and pinned smart-rpc >= 505.
    expect(ethPool.probe).toHaveBeenCalledOnce();
    expect(ethPool.invalidateCache).toHaveBeenLastCalledWith({ minBlock: 505 });
    expect(getBlockNumber).toHaveBeenCalledWith(config, {
      chainId: 369,
      cacheTime: 0,
    });
    // Live pending & latest nonces refreshed for account.
    expect(getTransactionCount).toHaveBeenCalledWith(config, {
      chainId: 369,
      address: DEMO_ACCOUNT,
      blockTag: "pending",
    });
    expect(getTransactionCount).toHaveBeenCalledWith(config, {
      chainId: 369,
      address: DEMO_ACCOUNT,
      blockTag: "latest",
    });
    // Stale pre-tx swap quote was removed from QueryClient cache.
    expect(
      client.getQueryData(["swap", 369, "COM", "USDC", "100"]),
    ).toBeUndefined();
    // Every primary + dependent query root (including nonces and fees) was invalidated.
    for (const [key] of PRIMARY_RESCAN_KEYS) {
      expect(invalidatedKeys).toContain(key);
    }
    expect(invalidatedKeys).toContain("transactionCount");
    expect(invalidatedKeys).toContain("gasPrice");
    expect(invalidatedKeys).toContain("feeHistory");
    expect(invalidatedKeys).toContain("block");
    for (const [key] of DEPENDENT_RESCAN_KEYS) {
      expect(invalidatedKeys).toContain(key);
    }
  });
});

describe("rescanAfterTransaction", () => {
  it("syncs RPC head, refreshes all primary queries first, and refreshes dependent mintable queries second", async () => {
    const order: string[] = [];
    let head = 99;
    const ethPool = {
      invalidateCache: vi.fn(() => order.push("invalidateCache")),
      probe: vi.fn(async () => {
        head = 100;
        order.push("probe");
      }),
      snapshot: vi.fn(() => [{ head, ejected: false, quarantined: false }]),
    };
    const config = createLivePoolConfig({ 1: ethPool });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    // Attach active observers for a primary query and a dependent mintable query.
    let stakesVersion = 0;
    let mintableSeenStakesVersion = -1;
    const stakesUnsub = client.getQueryCache().subscribe(() => {});
    const stakesFetch = vi.fn(async () => {
      stakesVersion += 1;
      order.push(`stakes:${stakesVersion}`);
      return { version: stakesVersion };
    });
    const mintableFetch = vi.fn(async () => {
      mintableSeenStakesVersion = stakesVersion;
      order.push(`mintable:${stakesVersion}`);
      return new Map<string, number>();
    });

    // Seed initial pre-tx queries and simulate active observers via QueryObserver.
    await client.fetchQuery({
      queryKey: ["stakes", 1, DEMO_ACCOUNT],
      queryFn: stakesFetch,
    });
    await client.fetchQuery({
      queryKey: ["mintable", "hedron", DEMO_ACCOUNT],
      queryFn: mintableFetch,
    });

    // Spy on invalidateQueries to verify every primary + dependent key is invalidated in order.
    const invalidated: Array<{
      key: readonly unknown[];
      refetchType?: string;
      cancelRefetch?: boolean;
    }> = [];
    const origInvalidate = client.invalidateQueries.bind(client);
    vi.spyOn(client, "invalidateQueries").mockImplementation(
      async (filters, options) => {
        invalidated.push({
          key: filters?.queryKey ?? [],
          refetchType: filters?.refetchType,
          cancelRefetch: options?.cancelRefetch,
        });
        if (
          filters?.queryKey?.[0] === "stakes" &&
          filters.refetchType !== "none"
        ) {
          await stakesFetch();
        }
        if (
          filters?.queryKey?.[0] === "mintable" &&
          filters.refetchType !== "none"
        ) {
          await mintableFetch();
        }
        return origInvalidate(filters, options);
      },
    );

    order.length = 0;
    await rescanAfterTransaction(config, client, {
      chainId: 1,
      blockNumber: 100n,
      syncTimeoutMs: 1_000,
      rescanTimeoutMs: 2_000,
      pollMs: 1,
    });
    stakesUnsub();

    // Sync happens before query invalidation; stakes finishes before mintable refetches.
    expect(order[0]).toBe("invalidateCache");
    expect(order).toContain("probe");
    expect(order.indexOf("stakes:2")).toBeGreaterThan(order.indexOf("probe"));
    expect(order.indexOf("mintable:2")).toBeGreaterThan(
      order.indexOf("stakes:2"),
    );
    expect(mintableSeenStakesVersion).toBe(2);

    // Dependent key is marked stale upfront (refetchType: "none") and refetched after primary keys.
    expect(invalidated[0]).toMatchObject({
      key: ["mintable"],
      refetchType: "none",
    });
    const refetchedKeys = invalidated
      .filter((entry) => entry.refetchType !== "none")
      .map((entry) => entry.key[0]);
    for (const [key] of PRIMARY_RESCAN_KEYS) {
      expect(refetchedKeys).toContain(key);
    }
    for (const [key] of DEPENDENT_RESCAN_KEYS) {
      expect(refetchedKeys).toContain(key);
    }
    // Every refetch cancels any pre-tx in-flight fetch.
    for (const entry of invalidated.filter((e) => e.refetchType !== "none")) {
      expect(entry.cancelRefetch).toBe(true);
    }
  });

  it("cancels an in-flight pre-tx active query so stale block data cannot overwrite post-tx state", async () => {
    const ethPool = {
      invalidateCache: vi.fn(),
      probe: vi.fn(async () => {}),
      snapshot: vi.fn(() => [
        { head: 200, ejected: false, quarantined: false },
      ]),
    };
    const config = createLivePoolConfig({ 1: ethPool });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    let resolveStale!: (value: string) => void;
    let calls = 0;
    const observer = new QueryObserver<string>(client, {
      queryKey: ["portfolio", 1, DEMO_ACCOUNT],
      queryFn: () => {
        calls += 1;
        if (calls === 1) {
          return new Promise<string>((resolve) => {
            resolveStale = resolve;
          });
        }
        return Promise.resolve("post-tx-state");
      },
    });
    const unsubscribe = observer.subscribe(() => {});
    // First (pre-tx) fetch is now in flight.
    expect(calls).toBe(1);

    // Transaction confirms at block 200 -> rescan cancels the stale in-flight fetch and loads post-tx state.
    await rescanAfterTransaction(config, client, {
      chainId: 1,
      blockNumber: 200n,
      syncTimeoutMs: 500,
      rescanTimeoutMs: 1_000,
    });
    // Even if the slow pre-tx fetch resolves afterwards, post-tx state must remain authoritative.
    resolveStale("stale-pre-tx-state");
    await Promise.resolve();

    expect(calls).toBe(2);
    expect(client.getQueryData(["portfolio", 1, DEMO_ACCOUNT])).toBe(
      "post-tx-state",
    );
    unsubscribe();
  });
});

describe("executeTransaction lifecycle", () => {
  it("awaits the chain rescan at the confirmed block before resolving, and ignores rescan failures", async () => {
    const events: string[] = [];
    let head = 99;
    const ethPool = {
      invalidateCache: vi.fn((opts?: { minBlock?: number }) => {
        events.push(`flush:${opts?.minBlock ?? "none"}`);
      }),
      probe: vi.fn(async () => {
        head = 100;
        events.push("probe");
      }),
      snapshot: vi.fn(() => [{ head, ejected: false, quarantined: false }]),
    };
    const config = createLivePoolConfig({ 1: ethPool });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const observer = new QueryObserver<string>(client, {
      queryKey: ["portfolio", 1, DEMO_ACCOUNT],
      queryFn: async () => {
        events.push(`portfolio:head=${head}`);
        return `head=${head}`;
      },
    });
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() =>
      expect(client.getQueryData(["portfolio", 1, DEMO_ACCOUNT])).toBe(
        "head=99",
      ),
    );
    events.length = 0;

    vi.mocked(waitForTransactionReceipt).mockResolvedValueOnce({
      blockNumber: 100n,
      status: "success",
    } as never);

    const controller = new AbortController();
    const onConfirmed = vi.fn();
    await executeTransaction({
      config,
      queryClient: client,
      request: { chainId: 1 },
      send: async () => {
        events.push("send");
        return HASH;
      },
      sendSignal: controller.signal,
      onHash: (hash) => events.push(`hash:${hash.slice(0, 6)}`),
      onConfirmed,
    });
    expect(onConfirmed).toHaveBeenCalledWith({ blockNumber: 100n });

    expect(events).toEqual([
      "send",
      `hash:${HASH.slice(0, 6)}`,
      "flush:100",
      "probe",
      "flush:100",
      "portfolio:head=100",
    ]);
    expect(client.getQueryData(["portfolio", 1, DEMO_ACCOUNT])).toBe(
      "head=100",
    );
    unsubscribe();
  });

  it("completes confirmation and chain rescan in the background even if sendSignal aborts after broadcast", async () => {
    let head = 50;
    const ethPool = {
      invalidateCache: vi.fn(),
      probe: vi.fn(async () => {
        head = 51;
      }),
      snapshot: vi.fn(() => [{ head, ejected: false, quarantined: false }]),
    };
    const config = createLivePoolConfig({ 1: ethPool });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const observer = new QueryObserver<number>(client, {
      queryKey: ["portfolio", 1, DEMO_ACCOUNT],
      queryFn: async () => head,
    });
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() =>
      expect(client.getQueryData(["portfolio", 1, DEMO_ACCOUNT])).toBe(50),
    );

    let resolveReceipt!: (value: unknown) => void;
    vi.mocked(waitForTransactionReceipt).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveReceipt = resolve;
      }) as never,
    );

    const controller = new AbortController();
    const run = executeTransaction({
      config,
      queryClient: client,
      request: { chainId: 1 },
      send: async () => HASH,
      sendSignal: controller.signal,
      onHash: () => {
        // Simulate closing the drawer immediately after broadcast while confirming.
        controller.abort(new Error("drawer closed"));
      },
    });

    await vi.waitFor(() =>
      expect(waitForTransactionReceipt).toHaveBeenCalledOnce(),
    );
    resolveReceipt({ blockNumber: 51n, status: "success" });
    await run;

    expect(ethPool.invalidateCache).toHaveBeenCalledWith({ minBlock: 51 });
    expect(client.getQueryData(["portfolio", 1, DEMO_ACCOUNT])).toBe(51);
    unsubscribe();
  });

  it("still re-scans chain state in the background when confirmation fails or reverts", async () => {
    const ethPool = {
      invalidateCache: vi.fn(),
      probe: vi.fn(async () => {}),
      snapshot: vi.fn(() => [{ head: 60, ejected: false, quarantined: false }]),
    };
    const config = createLivePoolConfig({ 1: ethPool });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    let reads = 0;
    const observer = new QueryObserver<number>(client, {
      queryKey: ["portfolio", 1, DEMO_ACCOUNT],
      queryFn: async () => {
        reads += 1;
        return reads;
      },
    });
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() => expect(reads).toBe(1));

    vi.mocked(waitForTransactionReceipt).mockRejectedValueOnce(
      new Error("reverted"),
    );

    await expect(
      executeTransaction({
        config,
        queryClient: client,
        request: { chainId: 1 },
        send: async () => HASH,
        sendSignal: new AbortController().signal,
        onHash: vi.fn(),
      }),
    ).rejects.toThrow("reverted");

    await vi.waitFor(() => expect(reads).toBe(2));
    expect(ethPool.invalidateCache).toHaveBeenCalled();
    unsubscribe();
  });
});

describe("ActionList authoritative rendering & useTransaction export", () => {
  it("exports useTransaction and renders ClaimRewardsPanel rows strictly from chain data", () => {
    expect(typeof useTransaction).toBe("function");
    const mockConfig = createMockConfig(DEMO_ACCOUNT, {
      1: nothing,
      369: nothing,
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const html = renderToStaticMarkup(
      createElement(
        WagmiContext,
        { value: mockConfig },
        createElement(
          QueryClientProvider,
          { client },
          createElement(ClaimRewardsPanel, {
            account: DEMO_ACCOUNT,
            stakes: [],
            rewards: [
              {
                chainId: 369,
                symbol: "BASE",
                stakeId: 1,
                period: 1,
                ticker: "HEX",
                amount: 42,
              },
            ],
            own: [],
          }),
        ),
      ),
    );
    expect(html).toContain("42 HEX");
  });
});
