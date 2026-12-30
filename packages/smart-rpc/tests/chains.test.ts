import { describe, expect, test } from "vitest";

import { ETHEREUM_MAINNET_REGISTRY, ethereum } from "../src/ethereum/index.js";
import {
  createSmartRpc,
  type RpcEvent,
  UnknownChainError,
} from "../src/index.js";
import {
  PULSECHAIN_MAINNET_REGISTRY,
  pulsechain,
} from "../src/pulsechain/index.js";

// Ported from bloxwap/smart-rpc packages/smart-rpc/tests/{public-defaults,routing}.test.ts.

type FetchFn = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

interface Call {
  url: string;
  id: unknown;
  method: string;
}

const canonical = (url: string): string => new URL(url).href;

function stubFetch(handler: (call: Call) => unknown, calls: Call[]): FetchFn {
  return async (input, init) => {
    const body = JSON.parse(String(init?.body)) as Omit<Call, "url">;
    const url = canonical(input instanceof Request ? input.url : String(input));
    const call = { url, id: body.id, method: body.method };
    calls.push(call);
    const result = handler(call);
    return result instanceof Response
      ? result
      : Response.json({ jsonrpc: "2.0", id: call.id, result });
  };
}

const deterministic = {
  routing: "best" as const,
  race: false,
  cache: false,
  headLag: { probeInterval: false as const },
  now: () => 10_000,
};

const chains = [
  {
    name: "Ethereum",
    chainId: "eip155:1",
    identity: "0x1",
    wrongIdentity: "0x171",
    registry: ETHEREUM_MAINNET_REGISTRY,
    create: ethereum,
  },
  {
    name: "PulseChain",
    chainId: "eip155:369",
    identity: "0x171",
    wrongIdentity: "0x1",
    registry: PULSECHAIN_MAINNET_REGISTRY,
    create: pulsechain,
  },
];

describe.each(chains)("$name public defaults", (chain) => {
  const read = {
    chainId: chain.chainId,
    method: "eth_blockNumber",
    params: [],
  };

  test.each([429, 503])("fail over an HTTP %i response", async (status) => {
    const calls: Call[] = [];
    const events: RpcEvent[] = [];
    let unavailable: string | undefined;
    const pool = chain.create({
      ...deterministic,
      onEvent: (event) => events.push(event),
      fetchFn: stubFetch((call) => {
        if (call.method === "eth_chainId") return chain.identity;
        unavailable ??= call.url;
        return call.url === unavailable
          ? new Response("down", { status, headers: { "retry-after": "30" } })
          : "0x1234";
      }, calls),
    });
    try {
      await expect(pool.request(read)).resolves.toBe("0x1234");
      const reads = calls.filter((call) => call.method === read.method);
      expect(reads).toHaveLength(2);
      expect(reads[0]?.url).not.toBe(reads[1]?.url);
      expect(events.some((event) => event.type === "failover")).toBe(true);
      const row = pool
        .snapshot()
        .find((entry) => canonical(entry.url) === unavailable);
      // A rate limit cools the endpoint down; only a failure ejects it.
      expect(row?.ejected).toBe(status === 503);
      if (status === 429) expect(row?.throttledMs).toBe(30_000);
    } finally {
      pool.close();
    }
  });

  test("quarantine an endpoint on the other chain before sending it reads", async () => {
    const calls: Call[] = [];
    let wrong: string | undefined;
    const pool = chain.create({
      ...deterministic,
      fetchFn: stubFetch((call) => {
        if (call.method !== "eth_chainId") return "0x1234";
        wrong ??= call.url;
        return call.url === wrong ? chain.wrongIdentity : chain.identity;
      }, calls),
    });
    try {
      await expect(pool.request(read)).resolves.toBe("0x1234");
      expect(
        calls.filter((call) => call.url === wrong).map((call) => call.method),
      ).toEqual(["eth_chainId"]);
    } finally {
      pool.close();
    }
  });
});

describe("createSmartRpc with both chains", () => {
  test("keeps each chain's requests on its own endpoints and rejects other chains", async () => {
    const calls: Call[] = [];
    const chainOf = new Map(
      chains.flatMap((chain) =>
        chain.registry.map((entry) => [canonical(entry.url), chain] as const),
      ),
    );
    const fetchFn = stubFetch((call) => {
      const chain = chainOf.get(call.url);
      if (!chain) throw new Error(`Unregistered endpoint: ${call.url}`);
      return call.method === "eth_chainId" ? chain.identity : chain.chainId;
    }, calls);
    const rpc = createSmartRpc({
      transports: chains.map((chain) =>
        chain.create({ ...deterministic, fetchFn }),
      ),
    });
    try {
      for (const { chainId } of chains) {
        calls.length = 0;
        await expect(
          rpc.request({ chainId, method: "eth_gasPrice", params: [] }),
        ).resolves.toBe(chainId);
        expect(calls.map((call) => chainOf.get(call.url)?.chainId)).toEqual([
          chainId,
          chainId,
        ]);
      }
      calls.length = 0;
      await expect(
        rpc.request({ chainId: "eip155:8453", method: "eth_blockNumber" }),
      ).rejects.toBeInstanceOf(UnknownChainError);
      expect(calls).toEqual([]);
    } finally {
      rpc.close();
    }
  });
});
