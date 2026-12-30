import { afterEach, describe, expect, test, vi } from "vitest";

import {
  categorizeEvmMethod,
  compileEvmRequestScope,
  createPool,
  createPoolScope,
  EVM_CATEGORY_METHODS,
  validateRequestScope,
  type RequestCategory,
} from "../../src/core/index.js";
import { evmPolicy, pool } from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("request scoping", () => {
  test("categorizes methods including debug/trace prefixes", () => {
    expect(Object.keys(EVM_CATEGORY_METHODS)).toContain("state");
    expect(categorizeEvmMethod("eth_call")).toBe("state");
    expect(categorizeEvmMethod("eth_gasPrice")).toBe("gas");
    expect(categorizeEvmMethod("eth_sendRawTransaction")).toBe("writes");
    expect(categorizeEvmMethod("eth_getBlockByNumber")).toBe("blocks");
    expect(categorizeEvmMethod("eth_getTransactionReceipt")).toBe("transactions");
    expect(categorizeEvmMethod("eth_getLogs")).toBe("logs");
    expect(categorizeEvmMethod("eth_newFilter")).toBe("filters");
    expect(categorizeEvmMethod("eth_chainId")).toBe("meta");
    expect(categorizeEvmMethod("debug_traceCall")).toBe("debug");
    expect(categorizeEvmMethod("trace_block")).toBe("trace");
    expect(categorizeEvmMethod("custom_method")).toBeUndefined();
  });

  test("compiles allowlists, denylists, exact method overrides, and identity exemptions", () => {
    expect(compileEvmRequestScope(undefined)).toBeUndefined();

    const wsCompanion = compileEvmRequestScope(["state", "gas", "writes"], "eth_chainId")!;
    expect(wsCompanion("eth_call")).toBe(true);
    expect(wsCompanion("eth_gasPrice")).toBe(true);
    expect(wsCompanion("eth_sendRawTransaction")).toBe(true);
    expect(wsCompanion("eth_chainId")).toBe(true); // preserved for identity verification
    expect(wsCompanion("eth_getLogs")).toBe(false);
    expect(wsCompanion("eth_getBlockByNumber")).toBe(false);
    expect(wsCompanion("custom_unknown")).toBe(false);

    const fineGrained = compileEvmRequestScope(
      {
        allow: ["state", "blocks"],
        deny: ["blocks"],
        allowMethods: ["custom_read"],
        denyMethods: ["eth_getProof", "eth_chainId"],
      },
      "eth_chainId",
    )!;
    expect(fineGrained("eth_call")).toBe(true);
    expect(fineGrained("custom_read")).toBe(true);
    expect(fineGrained("eth_getBlockByNumber")).toBe(false); // deny overrides allow
    expect(fineGrained("eth_getProof")).toBe(false); // denyMethods overrides allow
    expect(fineGrained("eth_chainId")).toBe(false); // explicit denyMethods overrides identityMethod

    const denyOnly = compileEvmRequestScope({ deny: ["logs", "filters"], denyMethods: ["eth_syncing"] })!;
    expect(denyOnly("eth_call")).toBe(true);
    expect(denyOnly("custom_read")).toBe(true);
    expect(denyOnly("eth_getLogs")).toBe(false);
    expect(denyOnly("eth_newFilter")).toBe(false);
    expect(denyOnly("eth_syncing")).toBe(false);

    // Exact allowMethods only without category allowlist.
    const exactOnly = compileEvmRequestScope({ allowMethods: ["eth_getBalance"] }, "eth_chainId")!;
    expect(exactOnly("eth_getBalance")).toBe(true);
    expect(exactOnly("eth_chainId")).toBe(true);
    expect(exactOnly("eth_call")).toBe(false);
  });

  test("rejects unknown categories in allow or deny", () => {
    expect(() => validateRequestScope(["bogus" as RequestCategory])).toThrow(/unknown request category "bogus"/);
    expect(() => validateRequestScope({ deny: ["nope" as RequestCategory] })).toThrow(/unknown request category "nope"/);
  });
});

describe("onDemand zero-background-chatter mode", () => {
  test("suppresses periodic probes, background cache refreshes, and racing while preserving foreground cache", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let head = 100;
    const calls: { id: string; method: string }[] = [];
    const makeNode = (id: string) => ({
      id,
      url: id,
      call: async ({ method }: { method: string }) => {
        calls.push({ id, method });
        if (method === "eth_chainId") return "0x1";
        if (method === "eth_blockNumber") return `0x${head.toString(16)}`;
        return "0x2a";
      },
    });
    const client = createPool({
      endpoints: [makeNode("a"), makeNode("b")],
      policy: evmPolicy(1, true),
      onDemand: true,
      routing: "best",
      now: () => Date.now(),
    });
    try {
      // Single foreground call: no race rival, only one endpoint queried.
      await expect(client.request({ method: "eth_getBalance", params: ["0x1", "latest"] })).resolves.toBe("0x2a");
      expect(calls).toEqual([{ id: "a", method: "eth_chainId" }, { id: "a", method: "eth_getBalance" }]);
      expect(client.cacheStats()).toMatchObject({ hotKeys: 0, refreshes: 0, entries: 1 });

      // Foreground cache hit still serves locally.
      await expect(client.request({ method: "eth_getBalance", params: ["0x1", "latest"] })).resolves.toBe("0x2a");
      expect(calls).toHaveLength(2);

      // Advancing time triggers neither headLag probeInterval nor cache refreshInterval.
      await vi.advanceTimersByTimeAsync(15_000);
      expect(calls).toHaveLength(2);

      // Even after an explicit head move, hotKeys=0 ensures zero background refreshes fire.
      head = 101;
      await client.request({ method: "eth_blockNumber" });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(calls.filter((c) => c.method === "eth_getBalance")).toHaveLength(1);
    } finally {
      client.close();
    }
  });

  test("merges partial headLag/cache objects, respects boolean overrides, handles cacheless policies, and isolates sharing", async () => {
    const calls: string[] = [];
    const node = {
      id: "a",
      url: "a",
      call: async ({ method }: { method: string }) => {
        calls.push(method);
        return method === "eth_chainId" ? "0x1" : "0x10";
      },
    };
    const merged = pool(
      [node],
      { onDemand: true, headLag: { maxLag: 5 }, cache: { maxAgeMs: 5_000 }, race: false },
      evmPolicy(1, true),
    );
    const booleans = pool(
      [node],
      { onDemand: true, headLag: false, cache: false, race: true },
      evmPolicy(1, true),
    );
    const noCachePolicy = { ...evmPolicy(1, false), cachePolicy: undefined };
    const cacheless = pool([node], { onDemand: true }, noCachePolicy);
    try {
      await expect(merged.request({ method: "eth_getBalance", params: ["0x1", "latest"] })).resolves.toBe("0x10");
      expect(merged.cacheStats().hotKeys).toBe(0);
      await expect(booleans.request({ method: "eth_blockNumber" })).resolves.toBe("0x10");
      await expect(cacheless.request({ method: "eth_blockNumber" })).resolves.toBe("0x10");
    } finally {
      merged.close();
      booleans.close();
      cacheless.close();
    }

    const scope = createPoolScope();
    const first = pool([node], { onDemand: true, sharing: { scope, key: "od" } }, evmPolicy(1, false));
    try {
      expect(() => pool([node], { onDemand: false, sharing: { scope, key: "od" } }, evmPolicy(1, false)))
        .toThrow(/incompatible|different|conflict/i);
    } finally {
      first.close();
      scope.close();
    }
  });
});
