import { describe, expect, test } from "vitest";

import { createPool } from "../../src/core/create-pool.js";
import { TransportClosedError } from "../../src/core/errors.js";
import { evmCachePolicy } from "../../src/core/evm-cache.js";
import { isIdempotentMethod } from "../../src/core/evm-methods.js";
import { LatestPin, resolvePin, type PinSource } from "../../src/core/pin.js";
import { blockNumberFromResult, parseQuantity } from "../../src/core/quantity.js";
import { createPoolScope } from "../../src/core/share.js";
import type { ChainPolicy, PoolEndpointConfig } from "../../src/core/types.js";

function evmPolicy(overrides: Partial<ChainPolicy> = {}): ChainPolicy {
  return {
    chainIds: ["eip155:1"],
    probeMethod: "eth_blockNumber",
    probeParams: [],
    parseHead: parseQuantity,
    headFromResult: blockNumberFromResult,
    identityMethod: "eth_chainId",
    identityParams: [],
    expectedIdentity: 1,
    parseIdentity: parseQuantity,
    isSafeMethod: isIdempotentMethod,
    cachePolicy: evmCachePolicy(),
    pin: true,
    ...overrides,
  };
}

describe("LatestPin.require", () => {
  const readings = (heads: Record<string, number>): PinSource => ({
    forEachHead: (_maxAgeMs, visit) => {
      for (const [id, head] of Object.entries(heads)) visit(id, head, 0, true);
    },
    maxLag: 2,
    servable: () => true,
  });

  test("pins to minBlock and excludes lagging peers within maxLag", () => {
    const pin = new LatestPin(resolvePin(true), readings({ fresh: 100, lagging: 99 }));
    // Normally floor is 99 (shared by both endpoints within maxLag=2).
    expect(pin.target("eth_call")).toEqual({
      block: 99,
      holders: new Set(["fresh", "lagging"]),
    });

    // After a transaction confirms in block 100, reads must not pin backwards to 99.
    pin.require(100);
    expect(pin.target("eth_call")).toEqual({
      block: 100,
      holders: new Set(["fresh"]),
    });
  });

  test("returns null instead of pinning backwards when no endpoint has reached minBlock yet", () => {
    const pin = new LatestPin(resolvePin(true), readings({ a: 99, b: 98 }));
    pin.require(100);
    expect(pin.target("eth_call")).toBeNull();
    expect(pin.blockNumber()).toBeUndefined();

    // Resetting after a reorg clears the write floor.
    pin.reset();
    expect(pin.target("eth_call")).toEqual({
      block: 98,
      holders: new Set(["a", "b"]),
    });
  });
});

describe("RpcPool.invalidateCache", () => {
  test("flushes cached pre-tx reads and pins post-tx reads to >= minBlock instead of lagging floor", async () => {
    let headA = 99;
    let headB = 99;
    const seenByA: unknown[] = [];
    const seenByB: unknown[] = [];

    const makeEndpoint = (
      id: string,
      getHead: () => number,
      seen: unknown[],
    ): PoolEndpointConfig => ({
      id,
      url: `https://${id}.example`,
      call: async ({ method, params }) => {
        if (method === "eth_chainId") return "0x1";
        if (method === "eth_blockNumber") return `0x${getHead().toString(16)}`;
        if (method === "eth_call") {
          seen.push(params);
          const tag = Array.isArray(params) ? params[1] : undefined;
          const block = tag === "latest" ? getHead() : parseQuantity(tag);
          return block !== null && block >= 100 ? "0x02" : "0x01";
        }
        throw new Error(`unexpected ${method}`);
      },
    });

    const pool = createPool({
      endpoints: [
        makeEndpoint("a", () => headA, seenByA),
        makeEndpoint("b", () => headB, seenByB),
      ],
      policy: evmPolicy(),
      headLag: { maxLag: 2, probeInterval: false },
      race: false,
      routing: "best",
      cache: { maxStaleBlocks: 1, maxAgeMs: 5_000, refreshInterval: false },
    });

    try {
      await pool.probe();
      // Pre-tx read populates cache at block 99.
      expect(await pool.request({ method: "eth_call", params: [{ to: "0x01" }, "latest"] })).toBe("0x01");
      expect(pool.cacheStats().entries).toBeGreaterThan(0);

      // Transaction lands in block 100 on endpoint A while endpoint B is still at 99.
      headA = 100;
      pool.invalidateCache({ minBlock: 100 });
      expect(pool.cacheStats().entries).toBe(0);
      await pool.probe();

      const beforeB = seenByB.length;
      const postTx = await pool.request({ method: "eth_call", params: [{ to: "0x01" }, "latest"] });
      expect(postTx).toBe("0x02");
      // Lagging endpoint B (block 99) must never be chosen for the post-tx read.
      expect(seenByB.length).toBe(beforeB);
      expect(seenByA.at(-1)).toEqual([{ to: "0x01" }, "0x64"]);
      // Local eth_blockNumber also reports >= 100, never stale 99.
      expect(await pool.request({ method: "eth_blockNumber", params: [] })).toBe("0x64");
    } finally {
      pool.close();
    }
  });

  test("routes unpinned head reads away from lagging endpoints and skips caching stale answers before minBlock", async () => {
    let headA = 99;
    let headB = 99;
    let callsA = 0;
    let callsB = 0;

    const pool = createPool({
      endpoints: [
        {
          id: "a",
          url: "https://a.example",
          call: async ({ method }) => {
            if (method === "eth_chainId") return "0x1";
            if (method === "eth_blockNumber") return `0x${headA.toString(16)}`;
            callsA += 1;
            return headA >= 100 ? "0x02" : "0x01";
          },
        },
        {
          id: "b",
          url: "https://b.example",
          call: async ({ method }) => {
            if (method === "eth_chainId") return "0x1";
            if (method === "eth_blockNumber") return `0x${headB.toString(16)}`;
            callsB += 1;
            return headB >= 100 ? "0x02" : "0x01";
          },
        },
      ],
      policy: evmPolicy({ pin: false }),
      headLag: { maxLag: 2, probeInterval: false },
      race: false,
      routing: "best",
      cache: { maxStaleBlocks: 1, maxAgeMs: 5_000, refreshInterval: false },
    });

    try {
      await pool.probe();
      pool.invalidateCache({ minBlock: 100 });

      // While both endpoints are still at 99, a read succeeds for availability but must NOT populate cache.
      expect(await pool.request({ method: "eth_call", params: [{ to: "0x01" }, "latest"] })).toBe("0x01");
      expect(pool.cacheStats().entries).toBe(0);

      // Once endpoint A reaches 100, unpinned head reads route to A and skip lagging B.
      headA = 100;
      await pool.probe();
      const beforeB = callsB;
      expect(await pool.request({ method: "eth_call", params: [{ to: "0x01" }, "latest"] })).toBe("0x02");
      expect(callsA).toBeGreaterThan(0);
      expect(callsB).toBe(beforeB);
    } finally {
      pool.close();
    }
  });

  test("validates minBlock, rejects closed pools, and forwards through shared pool leases", async () => {
    const scope = createPoolScope();
    let head = 50;
    let reads = 0;
    const pool = createPool({
      endpoints: [
        {
          id: "solo",
          url: "https://solo.example",
          call: async ({ method }) => {
            if (method === "eth_chainId") return "0x1";
            if (method === "eth_blockNumber") return `0x${head.toString(16)}`;
            reads += 1;
            return `0x${reads.toString(16)}`;
          },
        },
      ],
      policy: evmPolicy(),
      headLag: { maxLag: 1, probeInterval: false },
      cache: { maxAgeMs: 5_000, refreshInterval: false, hotKeys: 0 },
      sharing: { scope, key: "lease-test" },
    });

    expect(() => pool.invalidateCache({ minBlock: -1 })).toThrow("non-negative safe integer");
    expect(() => pool.invalidateCache({ minBlock: 1.5 })).toThrow("non-negative safe integer");

    await pool.probe();
    expect(await pool.request({ method: "eth_call", params: [{ to: "0x01" }, "latest"] })).toBe("0x1");
    // Cached hit without invalidation.
    expect(await pool.request({ method: "eth_call", params: [{ to: "0x01" }, "latest"] })).toBe("0x1");
    expect(reads).toBe(1);

    // Invalidating through the shared lease forces a fresh upstream read.
    head = 51;
    pool.invalidateCache({ minBlock: 51 });
    await pool.probe();
    expect(await pool.request({ method: "eth_call", params: [{ to: "0x01" }, "latest"] })).toBe("0x2");
    expect(reads).toBe(2);

    pool.close();
    expect(() => pool.invalidateCache()).toThrow(TransportClosedError);
    scope.close();
  });
});
