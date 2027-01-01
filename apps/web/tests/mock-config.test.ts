import { readContract } from "@wagmi/core";
import {
  type Address,
  decodeAbiParameters,
  encodeAbiParameters,
  type Hex,
  parseAbi,
  RpcRequestError,
} from "viem";
import { describe, expect, it } from "vitest";
import { DEMO_ACCOUNT } from "../src/lib/demo";
import type { RpcRequest } from "../src/mock/chain";
import { createMockConfig, withMicrotaskBatch } from "../src/mock/config";

const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11" as Address;
const AGGREGATE3_SELECTOR = "0x82ad56cb";
const TARGET_A = "0x1111111111111111111111111111111111111111" as Address;
const TARGET_B = "0x2222222222222222222222222222222222222222" as Address;
const TARGET_C = "0x3333333333333333333333333333333333333333" as Address;

const AGGREGATE3_INPUT = [
  {
    type: "tuple[]",
    components: [
      { name: "target", type: "address" },
      { name: "allowFailure", type: "bool" },
      { name: "callData", type: "bytes" },
    ],
  },
] as const;

const AGGREGATE3_OUTPUT = [
  {
    type: "tuple[]",
    components: [
      { name: "success", type: "bool" },
      { name: "returnData", type: "bytes" },
    ],
  },
] as const;

const encodeAgg3Call = (
  calls: { target: Address; allowFailure: boolean; callData: Hex }[],
): Hex =>
  (AGGREGATE3_SELECTOR +
    encodeAbiParameters(AGGREGATE3_INPUT, [calls]).slice(2)) as Hex;

const encodeAgg3Out = (results: { success: boolean; returnData: Hex }[]): Hex =>
  encodeAbiParameters(AGGREGATE3_OUTPUT, [results]);

const word = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}` as Hex;

const firstCall = (req: RpcRequest | undefined) =>
  (req?.params as [{ to?: string; data?: Hex }, string?] | undefined)?.[0];

const blockParam = (req: RpcRequest | undefined) =>
  (req?.params as [unknown, string?] | undefined)?.[1];

function makeMockRpc(
  handlers: Record<string, Hex | { revert: Hex }>,
  options: { failAggregate3?: boolean } = {},
) {
  const seen: RpcRequest[] = [];
  const request = async (req: RpcRequest): Promise<unknown> => {
    seen.push(req);
    if (req.method !== "eth_call") return `ok:${req.method}`;
    const [call] = (req.params as [{ to: string; data?: Hex }]) ?? [];
    const to = call?.to.toLowerCase();
    const data = (call?.data ?? "0x").toLowerCase() as Hex;
    if (to === MULTICALL3 && data.startsWith(AGGREGATE3_SELECTOR)) {
      if (options.failAggregate3) throw new Error("Multicall3 unavailable");
      const [calls] = decodeAbiParameters(
        AGGREGATE3_INPUT,
        `0x${data.slice(10)}` as Hex,
      );
      const out = calls.map(({ target, callData }) => {
        const key = `${target.toLowerCase()}:${callData.toLowerCase()}`;
        const hit = handlers[key];
        if (!hit) return { success: false, returnData: "0x" as Hex };
        if (typeof hit === "string") return { success: true, returnData: hit };
        return { success: false, returnData: hit.revert };
      });
      return encodeAgg3Out(out);
    }
    const key = `${to}:${data}`;
    const hit = handlers[key];
    if (hit && typeof hit === "object" && "revert" in hit) {
      throw new RpcRequestError({
        body: { ...req },
        error: { code: 3, message: "execution reverted", data: hit.revert },
        url: "",
      });
    }
    return hit ?? "0x";
  };
  return { request, seen };
}

describe("withMicrotaskBatch", () => {
  it("forwards a single plain eth_call directly without Multicall3 overhead", async () => {
    const { request, seen } = makeMockRpc({
      [`${TARGET_A}:0x12345678`]: word(42),
    });
    const batched = withMicrotaskBatch(request);
    const res = await batched({
      method: "eth_call",
      params: [{ to: TARGET_A, data: "0x12345678" }, "latest"],
    });
    expect(res).toBe(word(42));
    expect(seen).toHaveLength(1);
    expect(firstCall(seen[0])?.to).toBe(TARGET_A);
  });

  it("batches multiple plain eth_calls in the same microtask wave before setTimeout(0)", async () => {
    const { request, seen } = makeMockRpc({
      [`${TARGET_A}:0xaaaaaaaa`]: word(1),
      [`${TARGET_B}:0xbbbbbbbb`]: word(2),
      [`${TARGET_C}:0xcccccccc`]: word(3),
    });
    const batched = withMicrotaskBatch(request);
    let timerFired = false;
    setTimeout(() => {
      timerFired = true;
    }, 0);

    const results = await Promise.all([
      batched({
        method: "eth_call",
        params: [{ to: TARGET_A, data: "0xaaaaaaaa" }, "latest"],
      }),
      batched({
        method: "eth_call",
        params: [{ to: TARGET_B, data: "0xbbbbbbbb" }, "latest"],
      }),
      // Arrives 1 microtask later (e.g. after Promise.all/.then continuation)
      Promise.resolve().then(() =>
        batched({
          method: "eth_call",
          params: [{ to: TARGET_C, data: "0xcccccccc" }, "latest"],
        }),
      ),
    ]);

    expect(timerFired).toBe(false);
    expect(results).toEqual([word(1), word(2), word(3)]);
    expect(seen).toHaveLength(1);
    expect(firstCall(seen[0])?.to).toBe(MULTICALL3);
  });

  it("batches pinned-block eth_calls separately from latest calls", async () => {
    const { request, seen } = makeMockRpc({
      [`${TARGET_A}:0xaaaaaaaa`]: word(1),
      [`${TARGET_B}:0xbbbbbbbb`]: word(2),
      [`${TARGET_C}:0xcccccccc`]: word(3),
    });
    const batched = withMicrotaskBatch(request);
    const results = await Promise.all([
      batched({
        method: "eth_call",
        params: [{ to: TARGET_A, data: "0xaaaaaaaa" }, "0x10"],
      }),
      batched({
        method: "eth_call",
        params: [{ to: TARGET_B, data: "0xbbbbbbbb" }, "0x10"],
      }),
      batched({
        method: "eth_call",
        params: [{ to: TARGET_C, data: "0xcccccccc" }, "latest"],
      }),
    ]);

    expect(results).toEqual([word(1), word(2), word(3)]);
    expect(seen).toHaveLength(2);
    expect(firstCall(seen[0])?.to).toBe(MULTICALL3);
    expect(blockParam(seen[0])).toBe("0x10");
    expect(firstCall(seen[1])?.to).toBe(TARGET_C);
    expect(blockParam(seen[1])).toBe("latest");
  });

  it("deduplicates identical (to, data) calls regardless of hex casing", async () => {
    const { request, seen } = makeMockRpc({
      [`${TARGET_A}:0xdeadbeef`]: word(99),
    });
    const batched = withMicrotaskBatch(request);
    const [r1, r2] = await Promise.all([
      batched({
        method: "eth_call",
        params: [{ to: TARGET_A, data: "0xdeadbeef" }, "latest"],
      }),
      batched({
        method: "eth_call",
        params: [
          {
            to: TARGET_A.toUpperCase().replace("0X", "0x"),
            data: "0xDEADBEEF",
            value: "0x0",
          },
          "latest",
        ],
      }),
    ]);
    expect(r1).toBe(word(99));
    expect(r2).toBe(word(99));
    // Only 1 unique call -> forwarded directly without Multicall3
    expect(seen).toHaveLength(1);
    expect(firstCall(seen[0])?.to?.toLowerCase()).toBe(TARGET_A);
  });

  it("re-runs failed plain subcalls directly so viem receives exact RpcRequestError revert payloads", async () => {
    const revertData = "0x08c379a0deadbeef" as Hex;
    const { request, seen } = makeMockRpc({
      [`${TARGET_A}:0x11111111`]: word(7),
      [`${TARGET_B}:0x22222222`]: { revert: revertData },
    });
    const batched = withMicrotaskBatch(request);
    const [ok, fail] = await Promise.allSettled([
      batched({
        method: "eth_call",
        params: [{ to: TARGET_A, data: "0x11111111" }, "latest"],
      }),
      batched({
        method: "eth_call",
        params: [{ to: TARGET_B, data: "0x22222222" }, "latest"],
      }),
    ]);
    expect(ok).toEqual({ status: "fulfilled", value: word(7) });
    expect(fail.status).toBe("rejected");
    if (fail.status === "rejected") {
      expect(fail.reason).toBeInstanceOf(RpcRequestError);
      expect((fail.reason as RpcRequestError).code).toBe(3);
      expect((fail.reason as RpcRequestError).data).toBe(revertData);
    }
    // 1 aggregate3 + 1 direct retry of TARGET_B
    expect(seen).toHaveLength(2);
    expect(firstCall(seen[0])?.to).toBe(MULTICALL3);
    expect(firstCall(seen[1])?.to).toBe(TARGET_B);
  });

  it("coalesces and deduplicates concurrent aggregate3 calls while preserving subcall failures", async () => {
    const revertData = "0x4e487b71" as Hex;
    const { request, seen } = makeMockRpc({
      [`${TARGET_A}:0x01010101`]: word(10),
      [`${TARGET_B}:0x02020202`]: word(20),
      [`${TARGET_C}:0x03030303`]: { revert: revertData },
    });
    const batched = withMicrotaskBatch(request);
    const agg1 = encodeAgg3Call([
      { target: TARGET_A, allowFailure: true, callData: "0x01010101" },
      { target: TARGET_B, allowFailure: true, callData: "0x02020202" },
    ]);
    const agg2 = encodeAgg3Call([
      { target: TARGET_B, allowFailure: true, callData: "0x02020202" },
      { target: TARGET_C, allowFailure: true, callData: "0x03030303" },
    ]);

    const [raw1, raw2] = (await Promise.all([
      batched({
        method: "eth_call",
        params: [{ to: MULTICALL3, data: agg1 }, "latest"],
      }),
      batched({
        method: "eth_call",
        params: [{ to: MULTICALL3, data: agg2 }, "latest"],
      }),
    ])) as [Hex, Hex];

    expect(seen).toHaveLength(1);
    const sentData = firstCall(seen[0])?.data;
    expect(sentData).toBeDefined();
    const [sentCalls] = decodeAbiParameters(
      AGGREGATE3_INPUT,
      `0x${(sentData ?? "0x").slice(10)}` as Hex,
    );
    // TARGET_B deduplicated: 3 unique subcalls instead of 4
    expect(sentCalls).toHaveLength(3);

    const [out1] = decodeAbiParameters(AGGREGATE3_OUTPUT, raw1);
    const [out2] = decodeAbiParameters(AGGREGATE3_OUTPUT, raw2);
    expect(out1).toEqual([
      { success: true, returnData: word(10) },
      { success: true, returnData: word(20) },
    ]);
    expect(out2).toEqual([
      { success: true, returnData: word(20) },
      { success: false, returnData: revertData },
    ]);
  });

  it("bypasses batching for calls with from, non-zero value, gas, object block tag, or allowFailure=false", async () => {
    const { request, seen } = makeMockRpc({
      [`${TARGET_A}:0x11111111`]: word(1),
      [`${TARGET_B}:0x22222222`]: word(2),
    });
    const batched = withMicrotaskBatch(request);
    const strictAgg = encodeAgg3Call([
      { target: TARGET_A, allowFailure: false, callData: "0x11111111" },
    ]);
    await Promise.all([
      batched({
        method: "eth_call",
        params: [{ from: DEMO_ACCOUNT, to: TARGET_A, data: "0x11111111" }],
      }),
      batched({
        method: "eth_call",
        params: [{ to: TARGET_A, data: "0x11111111", value: "0x1" }],
      }),
      batched({
        method: "eth_call",
        params: [{ to: TARGET_A, data: "0x11111111", gas: "0x5208" }],
      }),
      batched({
        method: "eth_call",
        params: [{ to: TARGET_A, data: "0x11111111" }, { blockNumber: "0x10" }],
      }),
      batched({
        method: "eth_call",
        params: [{ to: MULTICALL3, data: strictAgg }, "latest"],
      }),
    ]);
    expect(seen).toHaveLength(5);
  });

  it("flushes queued reads synchronously before forwarding a mutating RPC", async () => {
    const order: string[] = [];
    const { request } = makeMockRpc({
      [`${TARGET_A}:0x11111111`]: word(1),
      [`${TARGET_B}:0x22222222`]: word(2),
    });
    const tracked = withMicrotaskBatch(async (req) => {
      order.push(req.method);
      return request(req);
    });

    const p1 = tracked({
      method: "eth_call",
      params: [{ to: TARGET_A, data: "0x11111111" }, "latest"],
    });
    const p2 = tracked({
      method: "eth_call",
      params: [{ to: TARGET_B, data: "0x22222222" }, "latest"],
    });
    const pTx = tracked({
      method: "eth_sendTransaction",
      params: [{ to: TARGET_A, value: "0x1" }],
    });
    const p3 = tracked({
      method: "eth_call",
      params: [{ to: TARGET_A, data: "0x11111111" }, "latest"],
    });

    expect(await Promise.all([p1, p2, pTx, p3])).toEqual([
      word(1),
      word(2),
      "ok:eth_sendTransaction",
      word(1),
    ]);
    expect(order).toEqual(["eth_call", "eth_sendTransaction", "eth_call"]);
  });

  it("falls back to direct calls if aggregate3 itself rejects", async () => {
    const { request, seen } = makeMockRpc(
      {
        [`${TARGET_A}:0x11111111`]: word(5),
        [`${TARGET_B}:0x22222222`]: word(6),
      },
      { failAggregate3: true },
    );
    const batched = withMicrotaskBatch(request);
    const res = await Promise.all([
      batched({
        method: "eth_call",
        params: [{ to: TARGET_A, data: "0x11111111" }, "latest"],
      }),
      batched({
        method: "eth_call",
        params: [{ to: TARGET_B, data: "0x22222222" }, "latest"],
      }),
    ]);
    expect(res).toEqual([word(5), word(6)]);
    // 1 failed aggregate3 + 2 direct fallbacks
    expect(seen).toHaveLength(3);
  });

  it("splits oversized batches across MAX_BATCH_HEX chunks", async () => {
    const bigData1 = `0x${"ab".repeat(10_000)}` as Hex;
    const bigData2 = `0x${"cd".repeat(10_000)}` as Hex;
    const { request, seen } = makeMockRpc({
      [`${TARGET_A}:${bigData1}`]: word(11),
      [`${TARGET_B}:${bigData2}`]: word(22),
    });
    const batched = withMicrotaskBatch(request);
    const res = await Promise.all([
      batched({
        method: "eth_call",
        params: [{ to: TARGET_A, data: bigData1 }, "latest"],
      }),
      batched({
        method: "eth_call",
        params: [{ to: TARGET_B, data: bigData2 }, "latest"],
      }),
    ]);
    expect(res).toEqual([word(11), word(22)]);
    // Each call is 10,000 bytes (20,000 hex chars), so together > 32,768 hex chars -> 2 single-item chunks
    expect(seen).toHaveLength(2);
  });

  it("configures createMockConfig with viem batch.multicall disabled and microtask batching active", async () => {
    const abi = parseAbi(["function totalSupply() view returns (uint256)"]);
    const selector = "0x18160ddd" as Hex;
    const { request, seen } = makeMockRpc({
      [`${TARGET_A}:${selector}`]: word(100),
      [`${TARGET_B}:${selector}`]: word(200),
    });
    const config = createMockConfig(DEMO_ACCOUNT, {
      1: request,
      369: request,
    });
    expect(config.getClient({ chainId: 1 }).batch?.multicall).toBe(false);
    expect(config.getClient({ chainId: 369 }).batch?.multicall).toBe(false);

    let timerFired = false;
    setTimeout(() => {
      timerFired = true;
    }, 0);
    const [a, b] = await Promise.all([
      readContract(config, {
        chainId: 1,
        address: TARGET_A,
        abi,
        functionName: "totalSupply",
      }),
      readContract(config, {
        chainId: 1,
        address: TARGET_B,
        abi,
        functionName: "totalSupply",
      }),
    ]);
    expect(timerFired).toBe(false);
    expect([a, b]).toEqual([100n, 200n]);
    expect(seen).toHaveLength(1);
    expect(firstCall(seen[0])?.to).toBe(MULTICALL3);
  });
});
