import { afterEach, describe, expect, test, vi } from "vitest";

import {
  EndpointCapabilityError,
  evmCachePolicy,
  OperationBudgetExceededError,
  type ChainPolicy,
  type PoolEndpointConfig,
  type PoolOptions,
  type RpcPool,
} from "../../src/core/index.js";
import { evmPolicy, pool } from "./helpers.js";

const ADDRESS = "0xAbCd000000000000000000000000000000000000";
const HASH = `0x${"ab".repeat(32)}`;

interface Call {
  method: string;
  params: unknown;
  signal: AbortSignal | undefined;
}

function hex(block: number): string {
  return `0x${block.toString(16)}`;
}

function log(block: number, logIndex: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    address: ADDRESS.toLowerCase(),
    blockHash: HASH,
    blockNumber: hex(block),
    logIndex: hex(logIndex),
    topics: [],
    data: "0x",
    ...extra,
  };
}

function filter(from: number, to: number | "latest" = "latest"): Record<string, unknown> {
  return {
    address: ADDRESS,
    fromBlock: hex(from),
    toBlock: to === "latest" ? to : hex(to),
  };
}

function numericBlock(value: unknown): number | undefined {
  return typeof value === "string" && /^0x[\da-f]+$/i.test(value) ? Number.parseInt(value, 16) : undefined;
}

function logsNode(
  id: string,
  head: { value: number },
  table: readonly Record<string, unknown>[],
  read?: (call: Call) => unknown | Promise<unknown>,
): { config: PoolEndpointConfig; calls: Call[]; count: (method: string) => number } {
  const calls: Call[] = [];
  return {
    calls,
    config: {
      id,
      url: id,
      call: async (request, options) => {
        const call = { method: request.method, params: request.params, signal: options?.signal };
        calls.push(call);
        if (request.method === "eth_chainId") return "0x1";
        if (request.method === "eth_blockNumber") return hex(head.value);
        if (request.method === "eth_getLogs") {
          const params = Array.isArray(request.params) ? request.params : [];
          const selected = params[0] as Record<string, unknown>;
          if (selected.blockHash !== undefined) return table.filter((item) => item.blockHash === selected.blockHash);
          const from = numericBlock(selected.fromBlock) ?? head.value;
          const to = numericBlock(selected.toBlock) ?? head.value;
          return table.filter((item) => {
            const block = numericBlock(item.blockNumber) ?? -1;
            return block >= from && block <= to;
          });
        }
        return read?.(call) ?? "0x1";
      },
    },
    count: (method) => calls.filter((call) => call.method === method).length,
  };
}

const openPools: RpcPool[] = [];

afterEach(() => {
  while (openPools.length > 0) openPools.pop()!.close();
  vi.useRealTimers();
});

function opened(
  nodes: readonly PoolEndpointConfig[],
  overrides: Partial<PoolOptions> = {},
  policy: ChainPolicy = evmPolicy(1, true),
): RpcPool {
  const cache =
    overrides.cache === undefined
      ? { refreshInterval: false as const }
      : typeof overrides.cache === "object" && overrides.cache !== null
        ? { refreshInterval: false as const, ...overrides.cache }
        : overrides.cache;
  const client = pool(nodes, {
    coalesce: true,
    race: false,
    routing: "best",
    ...overrides,
    cache,
  }, policy);
  openPools.push(client);
  return client;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

const TABLE = [
  log(100, 1),
  log(95, 0, { nested: { value: "original" } }),
  log(100, 0),
  log(103, 2),
  log(101, 0),
  log(103, 0),
];

describe("pool rolling log cache", () => {
  test("seeds, fetches only a tail, serves covered subsets in order, and copies results", async () => {
    const head = { value: 100 };
    const node = logsNode("a", head, TABLE);
    const client = opened([node.config], { isActive: () => false, now: () => 0 });
    await client.probe();
    const query = [filter(90)];
    const first = await client.request({ method: "eth_getLogs", params: query });
    expect(first).toEqual([TABLE[1], TABLE[2], TABLE[0]]);
    expect(node.calls.filter((call) => call.method === "eth_getLogs")[0]?.params).toEqual([
      { ...filter(90, 100), address: ADDRESS.toLowerCase() },
    ]);
    (first as { nested?: { value: string } }[])[0]!.nested!.value = "changed";

    head.value = 103;
    await client.probe();
    await expect(client.request({ method: "eth_getLogs", params: query })).resolves.toEqual([
      TABLE[1], TABLE[2], TABLE[0], TABLE[4], TABLE[5], TABLE[3],
    ]);
    expect(node.calls.filter((call) => call.method === "eth_getLogs").at(-1)?.params).toEqual([
      { ...filter(101, 103), address: ADDRESS.toLowerCase() },
    ]);

    await expect(client.request({ method: "eth_getLogs", params: [filter(96, 100)] })).resolves.toEqual([
      TABLE[2], TABLE[0],
    ]);
    expect(node.count("eth_getLogs")).toBe(2);
    expect(client.cacheStats()).toMatchObject({ hits: 1, misses: 2, entries: 1 });
    expect(client.cacheStats().bytes).toBeGreaterThan(0);
    client.close();
  });

  test("serves a one-block-stale latest hit but maxStaleBlocks zero scans forward immediately", async () => {
    const head = { value: 100 };
    const staleNode = logsNode("stale", head, TABLE);
    const stale = opened([staleNode.config], { isActive: () => false, now: () => 0 });
    await stale.probe();
    await stale.request({ method: "eth_getLogs", params: [filter(90)] });
    head.value = 101;
    await stale.probe();
    await stale.request({ method: "eth_getLogs", params: [filter(90)] });
    expect(staleNode.count("eth_getLogs")).toBe(1);
    stale.close();

    head.value = 100;
    const exactNode = logsNode("exact", head, TABLE);
    const exact = opened([exactNode.config], {
      cache: { maxStaleBlocks: 0, refreshInterval: false },
      isActive: () => false,
      now: () => 0,
    });
    await exact.probe();
    await exact.request({ method: "eth_getLogs", params: [filter(90)] });
    head.value = 101;
    await exact.probe();
    await exact.request({ method: "eth_getLogs", params: [filter(90)] });
    expect(exactNode.count("eth_getLogs")).toBe(2);
    expect(exactNode.calls.filter((call) => call.method === "eth_getLogs").at(-1)?.params).toEqual([
      { ...filter(101, 101), address: ADDRESS.toLowerCase() },
    ]);
    exact.close();
  });

  test("refreshes a hot latest filter with only its missing tail", async () => {
    const head = { value: 100 };
    const node = logsNode("a", head, TABLE);
    const refreshed = deferred<void>();
    const client = opened([node.config], {
      cache: { hotMinReads: 1 },
      now: () => 0,
      onEvent: (event) => {
        if (event.type === "success" && event.method === "eth_getLogs" && node.count("eth_getLogs") === 2) {
          refreshed.resolve();
        }
      },
    });
    await client.probe();
    await client.request({ method: "eth_getLogs", params: [filter(90)] });
    const bytesBefore = client.cacheStats().bytes;
    head.value = 103;
    await client.probe();
    await refreshed.promise;
    await settle();
    expect(node.count("eth_getLogs")).toBe(2);
    expect(client.cacheStats().bytes).toBeGreaterThan(bytesBefore);
    expect(node.calls.filter((call) => call.method === "eth_getLogs").at(-1)?.params).toEqual([
      { ...filter(101, 103), address: ADDRESS.toLowerCase() },
    ]);
    expect(client.cacheStats()).toMatchObject({ refreshes: 1, entries: 1, hotKeys: 1 });
    await client.request({ method: "eth_getLogs", params: [filter(90)] });
    expect(node.count("eth_getLogs")).toBe(2);
    client.close();
  });

  test("keeps blockHash logs fresh by default and immutable only under an immutable policy", async () => {
    const head = { value: 100 };
    const params = [{ address: ADDRESS, blockHash: HASH }];
    const freshNode = logsNode("fresh", head, TABLE);
    const fresh = opened([freshNode.config], { isActive: () => false, now: () => 0 });
    await fresh.probe();
    await fresh.request({ method: "eth_getLogs", params });
    head.value = 200;
    await fresh.probe();
    await fresh.request({ method: "eth_getLogs", params });
    expect(freshNode.count("eth_getLogs")).toBe(2);
    fresh.close();

    head.value = 100;
    const hyperNode = logsNode("hyper", head, TABLE);
    const policy = evmPolicy(1, true);
    policy.cachePolicy = evmCachePolicy({ immutable: true });
    const hyper = opened([hyperNode.config], { isActive: () => false, now: () => 0 }, policy);
    await hyper.probe();
    await hyper.request({ method: "eth_getLogs", params });
    head.value = 200;
    await hyper.probe();
    await hyper.request({ method: "eth_getLogs", params });
    expect(hyperNode.count("eth_getLogs")).toBe(1);
    hyper.close();
  });

  test("invalidates an in-flight tail on a same-height hash conflict", async () => {
    const head = { value: 100 };
    let hash = "0xold";
    const gate = deferred<Record<string, unknown>[]>();
    const tailStarted = deferred<void>();
    let delayTail = false;
    const node = logsNode("a", head, TABLE, (call) => {
      if (call.method === "eth_getBlockByNumber" || call.method === "eth_getBlockByHash") {
        return { number: "0x64", hash };
      }
      return "0x1";
    });
    const baseCall = node.config.call;
    node.config.call = (request, options) => {
      if (request.method === "eth_getLogs" && delayTail) {
        delayTail = false;
        node.calls.push({ method: request.method, params: request.params, signal: options?.signal });
        tailStarted.resolve();
        return gate.promise;
      }
      return baseCall(request, options);
    };
    const client = opened([node.config], {
      cache: { maxStaleBlocks: 0, refreshInterval: false },
      isActive: () => false,
      now: () => 0,
    });
    await client.request({ method: "eth_getBlockByNumber", params: ["latest", false] });
    await client.request({ method: "eth_getLogs", params: [filter(90)] });
    head.value = 101;
    await client.probe();
    delayTail = true;
    const pending = client.request({ method: "eth_getLogs", params: [filter(90)] });
    await tailStarted.promise;
    hash = "0xnew";
    await client.request({ method: "eth_getBlockByHash", params: [HASH, false] });
    gate.resolve([log(101, 0)]);
    await expect(pending).resolves.toEqual([TABLE[0], TABLE[1], TABLE[2], TABLE[4]]);

    await client.request({ method: "eth_getLogs", params: [filter(95, 100)] });
    expect(node.count("eth_getLogs")).toBe(4);
    client.close();
  });

  test("falls back to unchanged latest queries on a latest-only provider without indexing them", async () => {
    const head = { value: 100 };
    const node = logsNode("latest-only", head, TABLE);
    node.config.pinning = false;
    node.config.supportsRequest = ({ method, params }) => {
      if (method !== "eth_getLogs" || !Array.isArray(params)) return true;
      const selected = params[0] as Record<string, unknown>;
      return numericBlock(selected.toBlock) === undefined;
    };
    const client = opened([node.config], { isActive: () => false, now: () => 0 });
    await client.probe();
    await expect(client.request({ method: "eth_getLogs", params: [filter(90)] })).resolves.toEqual([
      TABLE[0], TABLE[1], TABLE[2],
    ]);
    await client.request({ method: "eth_getLogs", params: [filter(90)] });
    expect(node.count("eth_getLogs")).toBe(2);
    expect(client.cacheStats().entries).toBe(0);
    for (const call of node.calls.filter((call) => call.method === "eth_getLogs")) {
      expect((call.params as Record<string, unknown>[])[0]?.toBlock).toBe("latest");
    }
    client.close();
  });

  test("respects generated range limits and uses the original latest request as the safe fallback", async () => {
    const head = { value: 100 };
    const node = logsNode("limited", head, TABLE);
    node.config.supportsRequest = ({ method, params }) => {
      if (method !== "eth_getLogs" || !Array.isArray(params)) return true;
      const selected = params[0] as Record<string, unknown>;
      const from = numericBlock(selected.fromBlock);
      const to = numericBlock(selected.toBlock);
      return from === undefined || to === undefined || to - from + 1 <= 2;
    };
    const client = opened([node.config], { isActive: () => false, now: () => 0 });
    await client.probe();
    await client.request({ method: "eth_getLogs", params: [filter(90)] });
    expect(node.calls.filter((call) => call.method === "eth_getLogs")).toHaveLength(1);
    expect(node.calls.filter((call) => call.method === "eth_getLogs")[0]?.params).toEqual([filter(90)]);
    expect(client.cacheStats().entries).toBe(0);
    await expect(client.request({ method: "eth_getLogs", params: [filter(90, 100)] })).rejects.toBeInstanceOf(
      EndpointCapabilityError,
    );
    expect(node.count("eth_getLogs")).toBe(1);
    client.close();
  });

  test("cancels a foreground fetch without filling or starting its fallback", async () => {
    const head = { value: 100 };
    const gate = deferred<Record<string, unknown>[]>();
    const started = deferred<void>();
    const node = logsNode("a", head, TABLE, () => gate.promise);
    const baseCall = node.config.call;
    node.config.call = (request, options) => request.method === "eth_getLogs"
      ? (() => {
          node.calls.push({ method: request.method, params: request.params, signal: options?.signal });
          started.resolve();
          return gate.promise;
        })()
      : baseCall(request, options);
    const client = opened([node.config], { cache: { hotMinReads: 1 }, now: () => 0 });
    await client.probe();
    const controller = new AbortController();
    const pending = client.request({ method: "eth_getLogs", params: [filter(90)], signal: controller.signal });
    await started.promise;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(node.calls.find((call) => call.method === "eth_getLogs")?.signal?.aborted).toBe(true);
    expect(node.count("eth_getLogs")).toBe(1);
    expect(client.cacheStats().entries).toBe(0);
    client.close();
  });

  test("suppresses background log reads without endpoint budget", async () => {
    vi.useFakeTimers();
    let now = 0;
    const head = { value: 100 };
    const node = logsNode("budgeted", head, TABLE);
    node.config.rps = 0.5;
    node.config.burst = 2;
    const client = opened([node.config], { now: () => now }, evmPolicy(1, false));
    await client.probe();
    await client.request({ method: "eth_getLogs", params: [filter(90)] });
    expect(client.snapshot()[0]?.tokens).toBe(0);
    now += 2_001;
    head.value = 101;
    await client.request({ method: "eth_blockNumber" });
    await vi.advanceTimersByTimeAsync(10);
    await settle();
    expect(node.count("eth_getLogs")).toBe(1);
    expect(client.cacheStats()).toMatchObject({ refreshes: 0, entries: 1 });
    client.close();
  });

  test("retains one batch operation ceiling across log fetches", async () => {
    const head = { value: 100 };
    const node = logsNode("a", head, TABLE);
    const client = opened([node.config], { operationBudget: { maxRequests: 1 }, now: () => 0 });
    await client.probe();
    const results = await client.requestBatch([
      { method: "eth_getLogs", params: [filter(90)] },
      { method: "eth_getLogs", params: [filter(80)] },
    ]);
    expect(results[0]?.status).toBe("fulfilled");
    expect(results[1]).toMatchObject({ status: "rejected", reason: expect.any(OperationBudgetExceededError) });
    expect(node.count("eth_getLogs")).toBe(1);
    client.close();
  });

  test("honors logsWindow and shares entry/byte ceilings with ordinary values", async () => {
    const head = { value: 100 };
    const node = logsNode("a", head, TABLE);
    const client = opened([node.config], {
      cache: { logsWindow: 5, maxEntries: 1, refreshInterval: false },
      isActive: () => false,
      now: () => 0,
    });
    await client.probe();
    await expect(client.request({ method: "eth_getLogs", params: [filter(90)] })).resolves.toEqual([
      TABLE[1], TABLE[2], TABLE[0],
    ]);
    expect(node.count("eth_getLogs")).toBe(1);
    await client.request({ method: "eth_getLogs", params: [filter(96, 100)] });
    expect(node.count("eth_getLogs")).toBe(1);
    await client.request({ method: "eth_chainId", params: [] });
    expect(client.cacheStats().entries).toBe(1);
    expect(client.cacheStats().bytes).toBeLessThanOrEqual(8 * 1024 * 1024);
    await client.request({ method: "eth_getLogs", params: [filter(96, 100)] });
    expect(node.count("eth_getLogs")).toBe(2);
    client.close();
  });

  test.each([{ maxEntries: 0 }, { maxBytes: 1 }])("does not repeat a complete fetch evicted by %o", async (capacity) => {
    const node = logsNode("a", { value: 100 }, [...TABLE, TABLE[0]!]);
    const client = opened([node.config], {
      cache: { ...capacity, refreshInterval: false },
      operationBudget: { maxRequests: 1 },
      isActive: () => false,
      now: () => 0,
    });
    try {
      await client.probe();
      const results = await client.requestBatch([{ method: "eth_getLogs", params: [filter(90)] }]);
      expect(results).toEqual([{ status: "fulfilled", value: [TABLE[1], TABLE[2], TABLE[0]] }]);
      expect(node.count("eth_getLogs")).toBe(1);
      expect(client.cacheStats().entries).toBe(0);
    } finally {
      client.close();
    }
  });

  test("G2B-1: never merges clamped logs when a leading non-archive node is ahead or WS observeHead leads HTTP", async () => {
    // 1) Non-archive node (head 103) leads archive node (head 101): archive node clamps toBlock to 101!
    const fastHead = { value: 103 };
    const slowHead = { value: 101 };
    const clampedSlow = logsNode("slow-archive", slowHead, TABLE.filter((item) => (numericBlock(item.blockNumber) ?? 0) <= 101));
    const leadingFull = logsNode("fast-full", fastHead, TABLE);
    leadingFull.config.pinning = false;
    // Also constrain fast-full to max 2 blocks so a 90..103 seed cannot route to fast-full and must NOT cache slow's clamped answer!
    leadingFull.config.supportsRequest = ({ method, params }) => {
      if (method !== "eth_getLogs" || !Array.isArray(params)) return true;
      const sel = params[0] as Record<string, unknown>;
      const from = numericBlock(sel.fromBlock);
      const to = numericBlock(sel.toBlock);
      return from === undefined || to === undefined || to - from + 1 <= 2;
    };
    const mixed = opened([clampedSlow.config, leadingFull.config], {
      cache: { maxStaleBlocks: 0, refreshInterval: false },
      isActive: () => false,
      now: () => 0,
    });
    await mixed.probe();
    await mixed.request({ method: "eth_getLogs", params: [filter(90)] });
    // Slow archive node (head 101 < 103) must NOT have poisoned LogIndex up to 103.
    expect(mixed.cacheStats().entries).toBe(0);
    mixed.close();

    // 2) WS observeHead advances to 103 while HTTP node still holds 100 (clamps to 100).
    const httpHead = { value: 100 };
    const httpTable = TABLE.filter((item) => (numericBlock(item.blockNumber) ?? 0) <= 100);
    const httpNode = logsNode("http", httpHead, httpTable);
    const wsPool = opened([httpNode.config], {
      cache: { maxStaleBlocks: 0, refreshInterval: false, hotMinReads: 1 },
      now: () => 0,
    });
    await wsPool.probe();
    await expect(wsPool.request({ method: "eth_getLogs", params: [filter(90)] })).resolves.toEqual([
      TABLE[1], TABLE[2], TABLE[0],
    ]);
    // WS observes 103 before HTTP catches up: neither background refresh nor foreground read may poison 101..103.
    wsPool.observeHead({ number: 103 });
    await settle();
    await wsPool.request({ method: "eth_getLogs", params: [filter(90)] });
    // Now HTTP catches up to 103 with real logs for 101..103.
    httpHead.value = 103;
    httpTable.push(...TABLE.filter((item) => (numericBlock(item.blockNumber) ?? 0) > 100));
    await wsPool.probe();
    await expect(wsPool.request({ method: "eth_getLogs", params: [filter(90)] })).resolves.toEqual([
      TABLE[1], TABLE[2], TABLE[0], TABLE[4], TABLE[5], TABLE[3],
    ]);
    wsPool.close();
  });

  test("G2B-1: numeric eth_getLogs bars lagging endpoints and refuses to cache unverified ranges", async () => {
    const laggingHead = { value: 99 };
    const freshHead = { value: 103 };
    const lagging = logsNode("lagging", laggingHead, TABLE.filter((item) => (numericBlock(item.blockNumber) ?? 0) <= 99));
    lagging.config.weight = 100;
    const fresh = logsNode("fresh", freshHead, TABLE);
    const client = opened([lagging.config, fresh.config], { isActive: () => false, now: () => 0 });
    await client.probe();
    await expect(client.request({ method: "eth_getLogs", params: [filter(95, 103)] })).resolves.toEqual([
      TABLE[1], TABLE[2], TABLE[0], TABLE[4], TABLE[5], TABLE[3],
    ]);
    expect(lagging.count("eth_getLogs")).toBe(0);
    expect(fresh.count("eth_getLogs")).toBe(1);
    expect(client.cacheStats().entries).toBe(1);
    client.close();

    // When all endpoints lag behind the requested numeric toBlock, do not cache clamped empty blocks.
    const onlyLagging = logsNode("only-lagging", { value: 99 }, TABLE.filter((item) => (numericBlock(item.blockNumber) ?? 0) <= 99));
    const laggingPool = opened([onlyLagging.config], { isActive: () => false, now: () => 0 });
    await laggingPool.probe();
    await expect(laggingPool.request({ method: "eth_getLogs", params: [filter(95, 103)] })).resolves.toEqual([TABLE[1]]);
    expect(laggingPool.cacheStats().entries).toBe(0);
    laggingPool.close();
  });
});
