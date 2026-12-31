import type { Abi } from "viem";
import { describe, expect, it } from "vitest";
import { erc20Abi, usdcAbi } from "../src/abis/index.js";
import { type Contract, contracts, getToken } from "../src/index.js";
import {
  compareAbi,
  compareOnchain,
  compareSource,
} from "../verify/compare.js";
import { parseSource, parseSourcify } from "../verify/explorers.js";
import type { OnchainState } from "../verify/onchain.js";

const usdc = contracts.find((c) => c.name === "USD Coin") as Contract;
const token = getToken(1, usdc.address);
const other = `0x${"1".repeat(64)}` as const;
const good: OnchainState = {
  codeHash: usdc.codeHash,
  implementation: usdc.implementation,
  implementationCodeHash: usdc.implementationCodeHash,
  name: "USD Coin",
  symbol: "USDC",
  decimals: 6,
};
const source = { contractName: "FiatTokenProxy", abi: [] };
const implementation = { contractName: "FiatTokenV2_2", abi: usdcAbi as Abi };

describe("compareOnchain", () => {
  it("accepts a contract that matches", () => {
    expect(compareOnchain(usdc, token, good)).toEqual([]);
  });

  it.each([
    ["changed bytecode", { codeHash: other }],
    ["missing bytecode", { codeHash: undefined }],
    ["an upgraded proxy", { implementation: usdc.address }],
    ["a changed implementation", { implementationCodeHash: other }],
    ["another symbol", { symbol: "USDT" }],
    ["other decimals", { decimals: 18 }],
  ])("rejects %s", (_, change) => {
    expect(compareOnchain(usdc, token, { ...good, ...change })).toHaveLength(1);
  });

  it("rejects a pool that holds other tokens", () => {
    const pool = contracts.find((c) => c.type === "pool") as Contract;
    const { codeHash, tokens, fee } = pool;
    expect(compareOnchain(pool, undefined, { codeHash, tokens, fee })).toEqual(
      [],
    );
    const swapped = { codeHash, fee, tokens: [usdc.address, usdc.address] };
    expect(
      compareOnchain(pool, undefined, swapped as OnchainState),
    ).toHaveLength(1);
  });
});

describe("compareAbi", () => {
  it("ignores order", () => {
    expect(compareAbi(erc20Abi, [...erc20Abi].reverse())).toEqual([]);
  });

  it("reports missing, extra and changed functions", () => {
    const [first, ...rest] = erc20Abi as Abi;
    expect(compareAbi(rest, erc20Abi)).toHaveLength(1);
    expect(compareAbi(erc20Abi, rest)).toHaveLength(1);
    const payable = { ...first, stateMutability: "payable" } as Abi[number];
    expect(compareAbi([payable, ...rest], erc20Abi)).toHaveLength(2);
  });
});

describe("compareSource", () => {
  it("accepts a verified proxy and implementation", () => {
    expect(compareSource(usdc, usdcAbi, source, implementation)).toEqual([]);
  });

  it("rejects unverified source, for the proxy or its implementation", () => {
    expect(compareSource(usdc, usdcAbi, null, implementation)).toHaveLength(1);
    expect(compareSource(usdc, usdcAbi, source, null)).toHaveLength(1);
  });

  it("rejects another contract name", () => {
    const renamed = { ...source, contractName: "Fake" };
    expect(compareSource(usdc, usdcAbi, renamed, implementation)).toHaveLength(
      1,
    );
  });

  it("allows contracts marked unverified until they are verified", () => {
    const marked: Contract = { ...usdc, unverified: true };
    expect(compareSource(marked, usdcAbi, null, null)).toEqual([]);
    expect(compareSource(marked, usdcAbi, source, implementation)).toHaveLength(
      1,
    );
  });
});

describe("parseSource", () => {
  const answer = (result: object) => ({
    status: "1",
    message: "OK",
    result: [result],
  });

  it("reads how each explorer reports unverified source", () => {
    const etherscan = { ABI: "Contract source code not verified" };
    expect(parseSource(answer(etherscan))).toBeNull();
    expect(parseSource(answer({ Address: usdc.address }))).toBeNull();
  });

  it("does not mistake an API error for unverified source", () => {
    const error = { status: "0", message: "NOTOK", result: "Rate limited" };
    expect(() => parseSource(error)).toThrow("Rate limited");
    const keyless = { ok: false, error: "Rate limited" };
    expect(() => parseSource(keyless)).toThrow("Rate limited");
  });
});

describe("parseSourcify", () => {
  it("tells verified, unverified and broken answers apart", () => {
    const compilation = { name: "HEX" };
    expect(
      parseSourcify({ match: "match", abi: erc20Abi, compilation }),
    ).toEqual({ contractName: "HEX", abi: erc20Abi });
    expect(parseSourcify({ match: null })).toBeNull();
    const broken = {} as Parameters<typeof parseSourcify>[0];
    expect(() => parseSourcify(broken)).toThrow("unexpected answer");
  });
});
