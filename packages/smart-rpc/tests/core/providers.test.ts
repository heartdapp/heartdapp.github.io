import { describe, expect, test } from "vitest";

import {
  BUILTIN_PROVIDERS,
  createProviders,
  DEFAULT_KEYED_WEIGHT,
  DEFAULT_KEYED_WEIGHTING,
  type ProviderDefinition,
} from "../../src/core/index.js";

describe("createProviders", () => {
  test("returns an empty multi-chain bundle by default and ignores undefined or blank keys", () => {
    const empty = createProviders({ alchemy: undefined, drpc: "   ", dwellir: "" });
    expect(empty.includePublicDefaults).toBe(true);
    expect(empty.configuredProviders).toEqual([]);
    expect(empty.supports("eip155:369")).toBe(false);
    expect(empty.endpointsFor("eip155:369")).toEqual([]);
  });

  test("expands every key on Ethereum and only thirdweb on PulseChain, with redacted public URLs", () => {
    const providers = createProviders({
      alchemy: "alc-secret-1",
      drpc: "drpc-secret-2",
      dwellir: "dw-secret-3",
      thirdweb: "tw-secret-4",
      onfinality: "onf-secret-5",
    });

    const names = ["alchemy", "drpc", "dwellir", "thirdweb", "onfinality"];
    expect(BUILTIN_PROVIDERS.map((p) => p.name)).toEqual(names);
    expect(providers.configuredProviders).toEqual(names);

    const ethereum = providers.endpointsFor("eip155:1");
    expect(ethereum.map((e) => e.id)).toEqual(names.map((name) => `${name}:eip155:1`));
    for (const endpoint of ethereum) {
      expect(endpoint.weight).toBe(DEFAULT_KEYED_WEIGHT);
      expect(endpoint.weighting).toBe(DEFAULT_KEYED_WEIGHTING);
      expect(endpoint.publicUrl).not.toContain("secret");
    }
    expect(ethereum.map((e) => e.url)).toEqual([
      "https://eth-mainnet.g.alchemy.com/v2/alc-secret-1",
      "https://lb.drpc.org/ogrpc?network=ethereum&dkey=drpc-secret-2",
      "https://api-ethereum-mainnet.n.dwellir.com/dw-secret-3",
      "https://1.rpc.thirdweb.com/tw-secret-4",
      "https://eth.api.onfinality.io/rpc?apikey=onf-secret-5",
    ]);
    expect(ethereum[1]?.unsupportedMethods).toContain("eth_newFilter");

    const pulsechain = providers.endpointsFor("eip155:369");
    expect(pulsechain.map((e) => e.url)).toEqual(["https://369.rpc.thirdweb.com/tw-secret-4"]);
    expect(pulsechain[0]?.publicUrl).toBe("https://369.rpc.thirdweb.com/[redacted]");

    for (const other of ["eip155:56", "eip155:8453", "eip155:3690", "solana:mainnet"]) {
      expect(providers.supports(other)).toBe(false);
      expect(providers.endpointsFor(other)).toEqual([]);
    }
  });

  test("orders endpoints by descending weight and applies per-provider overrides, chain allowlists, and shared budgets", () => {
    const providers = createProviders({
      weight: 2,
      weighting: "fixed",
      includePublicDefaults: false,
      alchemy: {
        key: "alc-key",
        weight: 2,
        weighting: "prior",
        rps: 10,
        headers: { "x-app": "bloxwap" },
        providerBudget: { rps: 15, burst: 25 },
      },
      dwellir: {
        key: "dw-key",
        weight: 4,
        rps: 18,
        burst: 24,
        chains: ["eip155:1"],
      },
      custom: {
        "eip155:1": [
          {
            url: "https://eth.chainstack.example/secret-token-123",
            label: "chainstack:1",
            weight: 3,
            rps: 20,
            burst: 25,
          },
          {
            url: "https://backup.example/path?key=abc",
            publicUrl: "https://backup.example/[redacted]",
            weight: 2,
            weighting: "prior",
          },
        ],
        "eip155:369": [],
      },
    });

    expect(providers.includePublicDefaults).toBe(false);
    expect(providers.configuredProviders).toEqual(["alchemy", "dwellir", "custom"]);

    const ethereum = providers.endpointsFor("eip155:1");
    expect(ethereum.map((e) => [e.id, e.weight, e.weighting])).toEqual([
      ["dwellir:eip155:1", 4, "fixed"],
      ["chainstack:1", 3, "fixed"],
      ["alchemy:eip155:1", 2, "prior"],
      ["custom:eip155:1:2", 2, "prior"],
    ]);
    expect(ethereum[1]?.publicUrl).toBe("https://eth.chainstack.example");
    expect(ethereum[2]?.providerGroup).toBe("provider:alchemy");
    expect(ethereum[2]?.providerBudget).toEqual({ rps: 15, burst: 25 });
    expect(ethereum[2]?.burst).toBeUndefined();
    expect(ethereum[2]?.headers).toEqual({ "x-app": "bloxwap" });
    expect(ethereum[3]?.publicUrl).toBe("https://backup.example/[redacted]");

    // Neither key covers PulseChain, and its custom list is empty.
    expect(providers.supports("eip155:369")).toBe(false);
  });

  test("supports registering additional custom multi-chain provider definitions", () => {
    const quicknode: ProviderDefinition = {
      name: "solidrpc",
      defaultWeight: 3.5,
      defaultRps: 25,
      defaultBurst: 40,
      resolve(chainId, key) {
        if (chainId !== "eip155:369") return undefined;
        return {
          url: `https://rpc.solidrpc.io/${key}/evm/369`,
          publicUrl: "https://rpc.solidrpc.io/[redacted]/evm/369",
        };
      },
    };
    const providers = createProviders({
      definitions: [quicknode],
      keys: { solidrpc: "solid-key-99", alchemy: undefined },
    });
    expect(providers.configuredProviders).toEqual(["solidrpc"]);
    expect(providers.endpointsFor("eip155:369")).toEqual([
      expect.objectContaining({
        provider: "solidrpc",
        id: "solidrpc:eip155:369",
        url: "https://rpc.solidrpc.io/solid-key-99/evm/369",
        publicUrl: "https://rpc.solidrpc.io/[redacted]/evm/369",
        weight: 3.5,
        weighting: "fixed",
        rps: 25,
        burst: 40,
      }),
    ]);
    expect(providers.endpointsFor("eip155:1")).toEqual([]);
  });

  test("validates provider definitions, keys, weights, weighting modes, and custom URLs", () => {
    expect(() => createProviders({ weight: 0 })).toThrow(/weight/);
    expect(() => createProviders({ weighting: "bad" as "fixed" })).toThrow(/weighting/);
    expect(() => createProviders({ alchemy: { key: "k", weight: -1 } })).toThrow(/alchemy\.weight/);
    expect(() => createProviders({ alchemy: { key: "k", weighting: "bad" as "fixed" } })).toThrow(/alchemy\.weighting/);
    expect(() => createProviders({ alchemy: " padded " })).toThrow(/whitespace/);
    expect(() => createProviders({ keys: { nope: "k" } })).toThrow(/unknown provider "nope"/);
    expect(() => createProviders({ definitions: [{ name: " ", resolve: () => undefined }] })).toThrow(/must not be empty/);
    expect(() => createProviders({
      definitions: [
        { name: "dup", resolve: () => undefined },
        { name: "dup", resolve: () => undefined },
      ],
    })).toThrow(/duplicate definition "dup"/);
    expect(() => createProviders({ custom: { "eip155:369": [{ url: "not-a-url" }] } })).toThrow(/valid URL/);
    expect(() => createProviders({ custom: { "eip155:369": [{ url: "https://a.example", weight: Number.NaN }] } })).toThrow(/weight/);
    expect(() => createProviders({ custom: { "eip155:369": [{ url: "https://a.example", weighting: "bad" as "fixed" }] } })).toThrow(/weighting/);
    expect(() => createProviders({ scope: ["invalid" as "state"] })).toThrow(/unknown request category/);
    expect(() => createProviders({ alchemy: { key: "k", scope: ["invalid" as "state"] } })).toThrow(/unknown request category/);
    expect(() => createProviders({ custom: { "eip155:369": [{ url: "https://a.example", scope: ["invalid" as "state"] }] } })).toThrow(/unknown request category/);
  });

  test("applies bundle-wide and per-provider request scopes", () => {
    const providers = createProviders({
      scope: ["state", "writes"],
      alchemy: "alc-key",
      dwellir: { key: "dw-key", scope: ["state", "gas"] },
      custom: {
        "eip155:1": [
          { url: "https://a.example/k" },
          { url: "https://b.example/k", scope: ["logs"] },
        ],
      },
    });
    const endpoints = providers.endpointsFor("eip155:1");
    expect(endpoints.find((e) => e.provider === "alchemy")?.scope).toEqual(["state", "writes"]);
    expect(endpoints.find((e) => e.provider === "dwellir")?.scope).toEqual(["state", "gas"]);
    expect(endpoints.find((e) => e.id === "custom:eip155:1:1")?.scope).toEqual(["state", "writes"]);
    expect(endpoints.find((e) => e.id === "custom:eip155:1:2")?.scope).toEqual(["logs"]);
  });

  test("ignores Object.prototype keys in chain lookup and rejects lone surrogates or non-string keys upfront", () => {
    const providers = createProviders({
      alchemy: "key",
      drpc: "key",
      dwellir: "key",
      onfinality: "key",
    });
    for (const key of ["__proto__", "toString", "constructor", "valueOf"]) {
      expect(providers.endpointsFor(key)).toEqual([]);
      expect(providers.supports(key)).toBe(false);
    }

    expect(() => createProviders({ alchemy: "key\uD800bad" })).toThrow(/lone surrogates/);
    expect(() => createProviders({ alchemy: null as unknown as string })).toThrow(/must be a string/);
    expect(() => createProviders({ alchemy: { key: 123 as unknown as string } })).toThrow(/must be a string/);
  });
});
