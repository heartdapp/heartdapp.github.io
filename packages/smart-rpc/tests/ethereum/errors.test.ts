import { describe, expect, test, vi } from "vitest";

import type { RpcEvent } from "../../src/core/index.js";

import { ethereum } from "../../src/ethereum/index.js";

type Answer = Response | unknown;

/** A fetch that answers per URL and method; non-Response answers become JSON-RPC results. */
function wire(answer: (url: string, method: string) => Answer) {
  const calls: { url: string; method: string }[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)).href;
    const body = JSON.parse(String(init?.body)) as { id: number; method: string };
    calls.push({ url, method: body.method });
    const value = answer(url, body.method);
    if (value instanceof Response) return value;
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: value }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchFn, calls };
}

const quiet = { headLag: { probeInterval: false as const }, race: false, cache: false, routing: "best" as const };
const logs = { method: "eth_getLogs", params: [{ fromBlock: "0x1", toBlock: "0x900" }] };

describe("provider error bodies", () => {
  test.each(["application/json", "text/plain; charset=utf-8"])("Sentio's HTTP 429 log-range body (%s) is a restriction: it fails over without a cooldown or a strike", async (contentType) => {
    const events: RpcEvent[] = [];
    const { fetchFn, calls } = wire((url, method) => {
      if (method === "eth_chainId") return "0x1";
      if (new URL(url).hostname === "sentio.example") {
        return new Response(JSON.stringify({ code: 8, message: "public eth_getLogs is limited to 1000 blocks" }), {
          status: 429, headers: { "content-type": contentType, "content-length": "77" },
        });
      }
      return [];
    });
    const pool = ethereum({
      ...quiet, fetchFn, onEvent: (event) => events.push(event),
      endpoints: ["https://sentio.example/rpc", "https://other.example/rpc"],
    });
    try {
      await expect(pool.request(logs)).resolves.toEqual([]);
      expect(calls.filter((call) => call.method === "eth_getLogs").map((call) => new URL(call.url).host))
        .toEqual(["sentio.example", "other.example"]);
      expect(events.some((event) => event.type === "throttle" || event.type === "eject")).toBe(false);
      const refused = events.find((event) => event.type === "error" && event.endpoint === "https://sentio.example/rpc");
      expect(refused?.type === "error" ? String(refused.error.message) : "").toContain("limited to 1000 blocks");
      const row = pool.snapshot().find((entry) => entry.url === "https://sentio.example/rpc");
      expect(row).toMatchObject({ ejected: false, throttledMs: 0 });
    } finally {
      pool.close();
    }
  });

  test("a plain HTTP 429 is a rate limit: the endpoint cools down for its Retry-After and is not ejected", async () => {
    const events: RpcEvent[] = [];
    const { fetchFn } = wire((url, method) => {
      if (method === "eth_chainId") return "0x1";
      if (new URL(url).hostname === "busy.example") {
        return new Response(JSON.stringify({ message: "You reached Public endpoint rate limit" }), {
          status: 429, headers: { "content-type": "application/json", "retry-after": "7" },
        });
      }
      return "0x5";
    });
    const pool = ethereum({
      ...quiet, fetchFn, onEvent: (event) => events.push(event),
      endpoints: ["https://busy.example/rpc", "https://other.example/rpc"],
    });
    try {
      await expect(pool.request({ method: "eth_getBalance", params: ["0x0000000000000000000000000000000000000001", "latest"] }))
        .resolves.toBe("0x5");
      expect(events).toContainEqual(expect.objectContaining({ type: "throttle", endpoint: "https://busy.example/rpc", cooldownMs: 7_000 }));
      expect(pool.snapshot().find((entry) => entry.url === "https://busy.example/rpc")?.ejected).toBe(false);
    } finally {
      pool.close();
    }
  });
});

describe("blockTimeMs", () => {
  test("sets the lag tolerance to about one second of blocks", async () => {
    // Two endpoints whose heads differ by four blocks. At 250ms blocks that is one second: caught up.
    // Without an explicit value chain 1 uses its 12s default (one block of lag), so the behind endpoint does not
    // lead head reads.
    const leader = async (blockTimeMs: number | undefined): Promise<string | undefined> => {
      const reads: string[] = [];
      const { fetchFn } = wire((url, method) => {
        if (method === "eth_chainId") return "0x1";
        if (method === "eth_blockNumber") return new URL(url).hostname === "behind.example" ? "0x60" : "0x64";
        if (method === "eth_getBalance") reads.push(new URL(url).host);
        return "0x0";
      });
      const pool = ethereum({
        ...quiet, fetchFn, pinLatest: false, blockTimeMs,
        endpoints: [{ url: "https://behind.example/rpc", weight: 100 }, "https://ahead.example/rpc"],
      });
      try {
        await pool.probe();
        await pool.request({ method: "eth_getBalance", params: ["0x0000000000000000000000000000000000000002", "latest"] });
        return reads[0];
      } finally {
        pool.close();
      }
    };
    expect(await leader(250)).toBe("behind.example");
    expect(await leader(undefined)).toBe("ahead.example");
  });
});

describe("HTTP error envelope boundaries", () => {
  test.each([null, [], 5, { result: "0x1" }, {}, { message: 5 }])("preserves an unrecognized error body %j", async (body) => {
    const pool = ethereum({
      ...quiet, endpoints: ["https://error.example"], verifyIdentity: false, retryCount: 0,
      fetchFn: async () => Response.json(body, { status: 503 }),
    });
    try { await expect(pool.request({ method: "eth_getBalance", params: ["0x1", "latest"] })).rejects.toThrow(); }
    finally { pool.close(); }
  });

  test.each([
    ["wrong numeric id on result", (id: number) => ({ jsonrpc: "2.0", id: id + 1, result: "0xbad" })],
    ["null id on result", () => ({ jsonrpc: "2.0", id: null, result: "0xbad" })],
    ["missing id on result", () => ({ jsonrpc: "2.0", result: "0xbad" })],
    ["mismatched id on terminal error", (id: number) => ({ jsonrpc: "2.0", id: id + 1, error: { code: -32602, message: "execution reverted" } })],
  ])("G3-6: rejects %s and fails over to a healthy endpoint without caching", async (_name, makeBad) => {
    const seen: string[] = [];
    const pool = ethereum({
      ...quiet,
      endpoints: ["https://desync.example", "https://good.example"],
      verifyIdentity: false,
      retryCount: 1,
      cache: { refreshInterval: false },
      fetchFn: async (input, init) => {
        const host = new URL(String(input)).host;
        seen.push(host);
        const { id } = JSON.parse(String(init?.body)) as { id: number };
        if (host === "desync.example") return Response.json(makeBad(id));
        return Response.json({ jsonrpc: "2.0", id, result: "0x2a" });
      },
    });
    try {
      await expect(pool.request({ method: "eth_getBalance", params: ["0x0000000000000000000000000000000000000001", "latest"] }))
        .resolves.toBe("0x2a");
      expect(seen).toEqual(["desync.example", "good.example"]);
    } finally {
      pool.close();
    }
  });

  test("G3-6: error envelope with id: null still surfaces the RPC error", async () => {
    const pool = ethereum({
      ...quiet,
      endpoints: ["https://parse-err.example"],
      verifyIdentity: false,
      retryCount: 0,
      fetchFn: async () => Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }),
    });
    try {
      await expect(pool.request({ method: "eth_blockNumber" })).rejects.toThrow("Parse error");
    } finally {
      pool.close();
    }
  });
});


test("the default fetch path preserves provider errors", async () => {
  const previous = globalThis.fetch;
  vi.stubGlobal("fetch", async () => Response.json({ message: "provider unavailable" }, { status: 503 }));
  const pool = ethereum({ ...quiet, endpoints: ["https://default-fetch.example"], verifyIdentity: false, retryCount: 0 });
  try { await expect(pool.request({ method: "eth_getBalance", params: ["0x1", "latest"] })).rejects.toThrow(); }
  finally { pool.close(); vi.stubGlobal("fetch", previous); }
});
