import { createPublicClient } from "viem";
import { pulsechain as viemPulsechain } from "viem/chains";
import { describe, expect, test } from "vitest";

import { asViemTransport } from "../../src/ethereum/index.js";
import { createProviders } from "../../src/index.js";
import {
  PULSECHAIN_MAINNET_ENDPOINTS,
  PULSECHAIN_MAINNET_REGISTRY,
  type PulseChainOptions,
  pulsechain,
} from "../../src/pulsechain/index.js";

const ADDRESS = "0x000000000000000000000000000000000000dEaD";
const url = (id: string): string => {
  const entry = PULSECHAIN_MAINNET_REGISTRY.find((item) => item.id === id);
  if (!entry) throw new Error(`No registry entry ${id}`);
  return entry.url;
};
const OFFICIAL = url("pulsechain-official");
const PUBLICNODE = url("pulsechain-publicnode");
const PULSONIC = url("pulsechain-pulsonic");
const PULSECHAINRPC = url("pulsechain-pulsechainrpc");

type Handler = (call: { url: string; method: string }) => unknown;

function open(handler: Handler, options: PulseChainOptions = {}) {
  const calls: { url: string; method: string }[] = [];
  const pool = pulsechain({
    headLag: { probeInterval: false },
    routing: "best",
    race: false,
    cache: false,
    ...options,
    fetchFn: async (input, init) => {
      const target = (
        input instanceof Request ? input.url : String(input)
      ).replace(/\/$/, "");
      const body = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
      };
      const call = { url: target, method: body.method };
      calls.push(call);
      const result = handler(call);
      return result instanceof Response
        ? result
        : Response.json({ jsonrpc: "2.0", id: body.id, result });
    },
  });
  return { calls, pool };
}

/** Every default that is ever sent `request`, found by failing each one in turn. */
async function servers(request: {
  method: string;
  params: unknown[];
}): Promise<string[]> {
  const { calls, pool } = open(
    ({ method }) =>
      method === "eth_chainId"
        ? "0x171"
        : new Response("down", { status: 503 }),
    { retryCount: 10, retryDelay: 0 },
  );
  try {
    await pool.request(request).catch(() => undefined);
    return [
      ...new Set(
        calls.filter((c) => c.method === request.method).map((c) => c.url),
      ),
    ].sort();
  } finally {
    pool.close();
  }
}

describe("pulsechain()", () => {
  test("serves eip155:369 from the registry without connecting on construction", () => {
    const { calls, pool } = open(() => "0x1");
    try {
      expect(pool.chainIds).toEqual(["eip155:369"]);
      expect(pool.endpoints.map((e) => e.url)).toEqual(
        PULSECHAIN_MAINNET_ENDPOINTS,
      );
      expect(calls).toEqual([]);
    } finally {
      pool.close();
    }
  });

  test("quarantines an endpoint that answers for Ethereum", async () => {
    const wrong = "https://wrong.example";
    const { calls, pool } = open(
      (call) =>
        call.method !== "eth_chainId"
          ? "0x10"
          : call.url === wrong
            ? "0x1"
            : "0x171",
      { endpoints: [wrong, OFFICIAL] },
    );
    try {
      await expect(pool.request({ method: "eth_blockNumber" })).resolves.toBe(
        "0x10",
      );
      expect(calls.filter((c) => c.url === wrong).map((c) => c.method)).toEqual(
        ["eth_chainId"],
      );
      expect(pool.snapshot().find((e) => e.url === wrong)?.quarantined).toBe(
        true,
      );
    } finally {
      pool.close();
    }
  });

  test("an endpoint one block behind still leads and two behind does not", async () => {
    const leader = async (behind: number): Promise<string | undefined> => {
      const { calls, pool } = open(
        (call) =>
          call.method === "eth_blockNumber"
            ? `0x${(1_000_000 - (call.url.includes("behind") ? behind : 0)).toString(16)}`
            : "0x0",
        {
          endpoints: [
            { url: "https://behind.example", weight: 100 },
            { url: "https://ahead.example" },
          ],
          verifyIdentity: false,
          pinLatest: false,
          now: () => 1_000,
        },
      );
      try {
        await pool.probe();
        await pool.request({
          method: "eth_getBalance",
          params: [ADDRESS, "latest"],
        });
        return calls.find((c) => c.method === "eth_getBalance")?.url;
      } finally {
        pool.close();
      }
    };
    expect(await leader(1)).toBe("https://behind.example");
    expect(await leader(2)).toBe("https://ahead.example");
  });

  test("a viem client on PulseChain uses the PulseChain defaults", async () => {
    const hosts: string[] = [];
    const client = createPublicClient({
      chain: viemPulsechain,
      transport: asViemTransport({
        headLag: false,
        fetchFn: async (input, init) => {
          hosts.push(new URL(String(input)).host);
          const { id, method } = JSON.parse(String(init?.body));
          const result = method === "eth_chainId" ? "0x171" : "0x10";
          return Response.json({ jsonrpc: "2.0", id, result });
        },
      }),
    });
    try {
      await expect(client.getBlockNumber()).resolves.toBe(16n);
      const defaults = PULSECHAIN_MAINNET_ENDPOINTS.map((e) => new URL(e).host);
      expect(hosts.every((host) => defaults.includes(host))).toBe(true);
    } finally {
      client.transport.close();
    }
  });

  test("keyed-only providers replace the public defaults", () => {
    const providers = createProviders({
      thirdweb: "secret",
      includePublicDefaults: false,
    });
    const { pool } = open(() => "0x1", { providers });
    try {
      expect(pool.endpoints.map((e) => e.url)).toEqual([
        "https://369.rpc.thirdweb.com/[redacted]",
      ]);
    } finally {
      pool.close();
    }
  });
});

describe("default endpoints only receive calls they can answer", () => {
  test("latest state can go to all of them", async () => {
    expect(
      await servers({ method: "eth_getBalance", params: [ADDRESS, "latest"] }),
    ).toEqual([...PULSECHAIN_MAINNET_ENDPOINTS].sort());
  });

  test("logs never reach the endpoint that hangs on them", async () => {
    const used = await servers({
      method: "eth_getLogs",
      params: [{ fromBlock: "0x1", toBlock: "0x2" }],
    });
    expect(used).toEqual([OFFICIAL, PUBLICNODE, PULSONIC].sort());
    expect(used).not.toContain(PULSECHAINRPC);
  });

  test("historical state reaches only the archive node", async () => {
    expect(
      await servers({
        method: "eth_getBalance",
        params: [ADDRESS, "0x107f7a0"],
      }),
    ).toEqual([OFFICIAL]);
  });

  test("the pending tag skips the node with a stale pending block", async () => {
    expect(
      await servers({ method: "eth_getBalance", params: [ADDRESS, "pending"] }),
    ).not.toContain(OFFICIAL);
  });

  test("log filters are created only where they can be read back", async () => {
    expect(await servers({ method: "eth_newFilter", params: [{}] })).toEqual([
      PUBLICNODE,
    ]);
  });

  test("G3-1: probed pulsechain() fails over latest state reads when official returns 503 and does not downgrade eth_blockNumber", async () => {
    const { calls, pool } = open(
      ({ url: target, method }) => {
        if (method === "eth_chainId") return "0x171";
        if (method === "eth_blockNumber")
          return target === OFFICIAL ? "0x64" : "0x96";
        if (method === "eth_call" && target === OFFICIAL)
          return new Response("down", { status: 503 });
        return "0xdeadbeef";
      },
      { now: () => 0, retryCount: 3, retryDelay: 0 },
    );
    try {
      await pool.probe();
      // Fresher non-archive full nodes (0x96) must not be downgraded to lagging official (0x64).
      await expect(pool.request({ method: "eth_blockNumber" })).resolves.toBe(
        "0x96",
      );
      // Latest state read must fail over to a verified full node instead of collapsing to OFFICIAL.
      await expect(
        pool.request({
          method: "eth_call",
          params: [{ to: ADDRESS, data: "0x" }, "latest"],
        }),
      ).resolves.toBe("0xdeadbeef");
      const servedBy = calls
        .filter((c) => c.method === "eth_call")
        .map((c) => c.url);
      expect(servedBy.some((u) => u !== OFFICIAL)).toBe(true);
    } finally {
      pool.close();
    }
  });
});
