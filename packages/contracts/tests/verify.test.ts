import { type Abi, type Hex, parseAbi, toEventSelector } from "viem";
import { describe, expect, it } from "vitest";
import { erc20Abi, usdcAbi } from "../src/abis/index.js";
import { type Contract, contracts, getToken } from "../src/index.js";
import { compareBytecode, readBytecode } from "../verify/bytecode.js";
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

  it.each([
    ["an input's name", "function f(uint256 b) returns (uint256 x)"],
    ["an input's type", "function f(uint8 a) returns (uint256 x)"],
    ["an output's name", "function f(uint256 a) returns (uint256 y)"],
    ["an output's type", "function f(uint256 a) returns (bool x)"],
  ])("reports another name or type: %s", (_, changed) => {
    const f = parseAbi(["function f(uint256 a) returns (uint256 x)"]);
    expect(compareAbi(f, f)).toEqual([]);
    expect(compareAbi(parseAbi([changed]) as Abi, f)).toHaveLength(2);
  });

  it("reports what a struct, an event or an error has inside", () => {
    const struct = (name: string) =>
      parseAbi([`struct S { uint40 ${name}; }`, "function f() returns (S)"]);
    expect(compareAbi(struct("id"), struct("day"))).toHaveLength(2);
    const event = parseAbi(["event E(address indexed a)"]);
    expect(compareAbi(event, parseAbi(["event E(address a)"]))).toHaveLength(2);
    expect(compareAbi([], parseAbi(["error Paused(uint256 day)"]))).toEqual([
      "missing from our ABI: error Paused(uint256 day)",
    ]);
  });
});

describe("compareBytecode", () => {
  const abi = parseAbi([
    "function transfer(address to, uint256 amount) returns (bool)",
    "function balanceOf(address owner) view returns (uint256)",
    "event Sent(address to)",
  ]);
  const topic = toEventSelector("event Sent(address to)").slice(2);
  // Each compares the call's selector, and then jumps: DUP1 PUSH4 EQ PUSH2 JUMPI, or DUP2 in between.
  const transfer = "8063a9059cbb1461010057";
  const balanceOf = "6370a0823181146100aa57";
  const sent = `7f${topic}a1`;
  const code = `0x${transfer}${balanceOf}${sent}` as Hex;

  it("finds the functions", () => {
    expect([...readBytecode(code).functions]).toEqual([
      "0xa9059cbb",
      "0x70a08231",
    ]);
  });

  it("isn't fooled by the same bytes inside another number", () => {
    const hidden = `0x7f${transfer.padEnd(64, "0")}` as Hex;
    expect(readBytecode(hidden).functions.size).toBe(0);
  });

  it("finds selectors that start with zeros, which take fewer bytes", () => {
    const { functions } = readBytecode("0x80620abcde1461010057");
    expect([...functions]).toEqual(["0x000abcde"]);
  });

  it("accepts an ABI that matches", () => {
    expect(compareBytecode({}, abi, code)).toEqual([]);
    expect(compareBytecode({ unverified: true }, abi, code)).toEqual([]);
  });

  it("reports a function that isn't there", () => {
    expect(compareBytecode({}, abi, `0x${transfer}${sent}`)).toEqual([
      "balanceOf (0x70a08231) is not in the bytecode",
    ]);
  });

  it("wants all of it when no explorer has the source", () => {
    const [first, second, event] = abi;
    const unverified = true;
    // Explorers report these for the others. Bytecode can leave events out, or have the functions of a contract it creates.
    expect(compareBytecode({}, [first, event], code)).toEqual([]);
    expect(compareBytecode({ unverified }, [first, event], code)).toEqual([
      "the bytecode has 0x70a08231, which our ABI lacks",
    ]);
    const silent = `0x${transfer}${balanceOf}` as Hex;
    expect(compareBytecode({}, abi, silent)).toEqual([]);
    expect(compareBytecode({ unverified }, abi, silent)).toEqual([
      "event Sent is not in the bytecode",
    ]);
    expect(second.name).toBe("balanceOf");
  });

  it("ignores other small numbers it compares", () => {
    const zero = `${code}8063000000011461010057` as Hex;
    expect(compareBytecode({ unverified: true }, abi, zero)).toEqual([]);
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
