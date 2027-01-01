import { type Abi, type Hex, parseAbi, toEventSelector } from "viem";
import { describe, expect, it } from "vitest";
import { erc20Abi, usdcAbi } from "../src/abis/index.js";
import {
  type Address,
  type Contract,
  contracts,
  getToken,
} from "../src/index.js";
import { compareBytecode, readBytecode } from "../verify/bytecode.js";
import {
  abiOf,
  checkExplorer,
  checkOnchain,
  checkTokenParity,
  evaluateExit,
  type Report,
} from "../verify/cli.js";
import {
  compareAbi,
  compareOnchain,
  compareSource,
} from "../verify/compare.js";
import {
  type ExplorerClients,
  type ExplorerState,
  getVerifiedSource,
  parseSource,
  parseSourcify,
  parseSseJsonRpc,
  RateLimitCapError,
  readBoundedText,
} from "../verify/explorers.js";
import {
  BEACON_SLOT,
  IMPLEMENTATION_SLOTS,
  type OnchainState,
  parseSlotAddress,
  resolveProxyImplementation,
  rpcUrls,
  WrongChainError,
} from "../verify/onchain.js";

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

  it("does not follow bogus forward jumps on opcodes > PUSH4 (M93)", () => {
    // PUSH4 0xdeadbeef; EQ (0x14); DUP1 (0x80 — NOT PUSH1..PUSH4); ...; JUMPI (0x57) at offset +33
    const pad = "00".repeat(32);
    const bogus = `0x63deadbeef1480${pad}57` as Hex;
    expect(readBytecode(bogus).functions.size).toBe(0);
  });

  it("extracts selectors from modern EQ; ISZERO; PUSH*; JUMPI dispatchers (M93)", () => {
    // Offset 0: DUP1 PUSH4 a9059cbb EQ ISZERO PUSH2 0x0011 JUMPI (12 bytes) | body: PUSH1 0x01 PUSH1 0x00 RETURN (5 bytes -> JUMPDEST at 17 = 0x0011)
    // Offset 17 (0x0011): JUMPDEST DUP1 PUSH4 70a08231 EQ ISZERO PUSH2 0x001f JUMPI | body: STOP
    const modern =
      "0x8063a9059cbb14156100115760016000f35b806370a08231141561001f5700" as Hex;
    expect([...readBytecode(modern).functions]).toEqual([
      "0xa9059cbb",
      "0x70a08231",
    ]);
  });

  it("catches < 0x10000 backdoor selectors in the dispatcher preamble on unverified contracts (M93)", () => {
    const lowBackdoor = "8063000012341461010057";
    const withBackdoor =
      `0x${transfer}${balanceOf}${lowBackdoor}${sent}` as Hex;
    expect(compareBytecode({ unverified: true }, abi, withBackdoor)).toEqual([
      "the bytecode has 0x00001234, which our ABI lacks",
    ]);
  });

  it("checks LOGn topic arity and CALLVALUE mutability on unverified contracts (M93)", () => {
    // Event ABI declares 1 indexed input (expects LOG2 = 0xa2), but bytecode emits LOG1 (0xa1).
    const indexedEventAbi = parseAbi([
      "function transfer(address to, uint256 amount) returns (bool)",
      "function balanceOf(address owner) view returns (uint256)",
      "event Sent(address indexed to)",
    ]);
    expect(
      compareBytecode({ unverified: true }, indexedEventAbi, code),
    ).toEqual([
      "event Sent has 1 indexed inputs in our ABI, but bytecode emits LOG1",
    ]);

    // Dispatcher jumps to offset 0x000b (11): JUMPDEST CALLVALUE DUP1 ISZERO PUSH2 0x0018 JUMPI PUSH1 0x00 DUP1 REVERT
    // ABI claims `transfer` is payable, but bytecode has nonpayable CALLVALUE guard.
    const nonPayableBytecode =
      "0x8063a9059cbb1461000b575b34801561001857600080fd5b00" as Hex;
    const payableAbi = parseAbi([
      "function transfer(address to, uint256 amount) payable returns (bool)",
    ]);
    expect(
      compareBytecode({ unverified: true }, payableAbi, nonPayableBytecode),
    ).toEqual([
      "transfer (0xa9059cbb) is payable in our ABI, but bytecode rejects ETH",
    ]);

    // Bytecode has NO CALLVALUE guard at JUMPDEST (accepts ETH), but ABI claims nonpayable.
    const payableBytecode = "0x8063a9059cbb1461000b575b60016000f3" as Hex;
    const nonPayableAbi = parseAbi([
      "function transfer(address to, uint256 amount) returns (bool)",
    ]);
    expect(
      compareBytecode({ unverified: true }, nonPayableAbi, payableBytecode),
    ).toEqual([
      "transfer (0xa9059cbb) is nonpayable in our ABI, but bytecode accepts ETH",
    ]);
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

  it("still verifies implementation ABI when proxy source is null (M92)", () => {
    const marked: Contract = { ...usdc, unverified: true };
    const wrongImpl = { contractName: "FiatTokenV2_2", abi: erc20Abi as Abi };
    expect(
      compareSource(marked, usdcAbi, null, wrongImpl).length,
    ).toBeGreaterThan(0);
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
    const hourlyCap = {
      ok: false,
      error: "Etherscan API proxy rate limit exceeded",
      details: {
        rateLimitScope: "hourly",
        bodySnippet: "rate limit exceeded (hourly cap)",
      },
    };
    expect(() => parseSource(hourlyCap)).toThrow(RateLimitCapError);
  });

  it("validates ABI array shape and item structure (M94)", () => {
    expect(() => parseSource(answer({ ABI: "{}" }))).toThrow(
      /ABI is not an array/,
    );
    expect(() =>
      parseSource(answer({ ABI: JSON.stringify([{ type: "bogus" }]) })),
    ).toThrow(/invalid ABI item type/);
  });
});

describe("parseSourcify", () => {
  it("tells verified, partial, unverified and broken answers apart (M94)", () => {
    const compilation = { name: "HEX" };
    expect(
      parseSourcify({ match: "exact_match", abi: erc20Abi, compilation }),
    ).toEqual({ contractName: "HEX", abi: erc20Abi });
    expect(
      parseSourcify({ match: "match", abi: erc20Abi, compilation }),
    ).toEqual({ contractName: "HEX", abi: erc20Abi, partial: true });
    expect(parseSourcify({ match: null })).toBeNull();
    const broken = {} as Parameters<typeof parseSourcify>[0];
    expect(() => parseSourcify(broken)).toThrow("unexpected answer");
    expect(() =>
      parseSourcify({ match: "arbitrary_truthy", abi: erc20Abi, compilation }),
    ).toThrow("unexpected answer");
    expect(() =>
      parseSourcify({ match: "exact_match", abi: {}, compilation }),
    ).toThrow(/ABI is not an array/);
  });
});

describe("explorers SSE and bounded reads (M94)", () => {
  it("parses multi-line SSE data and skips leading ping/notification events", () => {
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ text: '{"status":"1","result":[{}]}' }] },
    });
    const half = Math.floor(payload.length / 2);
    const sse = [
      ": keepalive comment",
      "",
      "event: notification",
      `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress" })}`,
      "",
      "event: message",
      `data: ${payload.slice(0, half)}`,
      `data: ${payload.slice(half)}`,
      "",
    ].join("\r\n");
    expect(
      parseSseJsonRpc(sse, "text/event-stream").result?.content?.[0]?.text,
    ).toBe('{"status":"1","result":[{}]}');
  });

  it("enforces max byte limits on HTTP responses", async () => {
    const bigHeader = new Response("small", {
      headers: { "content-length": "1000" },
    });
    await expect(readBoundedText(bigHeader, 100)).rejects.toThrow(
      /exceeds 100 bytes/,
    );
    const bigStream = new Response("x".repeat(250));
    await expect(readBoundedText(bigStream, 100)).rejects.toThrow(
      /exceeds 100 bytes/,
    );
    const okStream = new Response("hello");
    expect(await readBoundedText(okStream, 100)).toBe("hello");
  });
});

describe("proxy storage-slot verification (M92)", () => {
  const evilImpl = "0x000000000000000000000000000000000000dead" as Address;

  it("checks EIP-1967 before OZ-legacy, followed by EternalStorage and Beacon", () => {
    expect(IMPLEMENTATION_SLOTS[0]).toBe(
      "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
    );
    expect(IMPLEMENTATION_SLOTS[1]).toBe(
      "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3",
    );
    expect(IMPLEMENTATION_SLOTS[2]).toBe(
      "0x8ba0ed1f62da1d3048614c2c1feb566f041c8467eb00fb8294776a9179dc1643",
    );
    expect(BEACON_SLOT).toBe(
      "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
    );
  });

  it("pads short storage words and rejects non-zero upper 12 bytes", () => {
    const impl = usdc.implementation;
    if (!impl) throw new Error("USDC must declare implementation");
    expect(parseSlotAddress(`0x${impl.slice(2)}` as Hex)).toEqual({
      address: impl,
    });
    expect(parseSlotAddress("0x0")).toEqual({});
    expect(
      parseSlotAddress(`0x000000000000000000000001${impl.slice(2)}` as Hex)
        .error,
    ).toMatch(/non-zero upper bytes/);
  });

  it("prefers storage slot over lying implementation() getter and flags disagreement (USDC attack)", async () => {
    const ozSlot = IMPLEMENTATION_SLOTS[1];
    const client = {
      getStorageAt: async ({ slot }: { address: Address; slot: Hex }) =>
        slot === ozSlot
          ? (`0x${evilImpl.slice(2).padStart(64, "0")}` as Hex)
          : ("0x0" as Hex),
      readContract: async () =>
        "0x0000000000000000000000000000000000000000" as Address,
    };
    // Malicious implementation returns the OLD USDC implementation address from implementation()
    const resolved = await resolveProxyImplementation(
      client,
      usdc,
      usdc.implementation,
    );
    expect(resolved.implementation).toBe(evilImpl);
    expect(resolved.issues).toEqual([
      `implementation() getter (${usdc.implementation}) disagrees with storage slot (${evilImpl})`,
    ]);
  });

  it("flags multi-slot proxy shadowing when unused EIP-1967 slot 0 holds benign impl and OZ-legacy slot 1 holds evil impl", async () => {
    const eip1967Slot = IMPLEMENTATION_SLOTS[0];
    const ozSlot = IMPLEMENTATION_SLOTS[1];
    const client = {
      getStorageAt: async ({ slot }: { address: Address; slot: Hex }) => {
        if (slot === eip1967Slot) {
          return `0x${usdc.implementation?.slice(2).padStart(64, "0")}` as Hex;
        }
        if (slot === ozSlot) {
          return `0x${evilImpl.slice(2).padStart(64, "0")}` as Hex;
        }
        return "0x0" as Hex;
      },
      readContract: async () =>
        "0x0000000000000000000000000000000000000000" as Address,
    };
    const resolved = await resolveProxyImplementation(
      client,
      usdc,
      usdc.implementation,
    );
    expect(
      resolved.issues.some((i) =>
        /multiple proxy implementation slots disagree/.test(i),
      ),
    ).toBe(true);
  });

  it("discovers undeclared backdoor selectors in resumed dispatcher branches located after an earlier handler body", () => {
    // Bytecode layout:
    //   0x00: PUSH4 a9059cbb EQ PUSH1 0x10 JUMPI   (declared transfer -> handler at 0x10)
    //   0x09: PUSH4 b0000000 GT PUSH1 0x12 JUMPI   (binary-search branch -> resumed dispatcher at 0x12)
    //   0x10: JUMPDEST STOP                         (handler body for transfer)
    //   0x12: JUMPDEST PUSH4 deadbeef EQ PUSH1 0x1e JUMPI STOP (resumed dispatcher with undeclared 0xdeadbeef)
    //   0x1e: JUMPDEST STOP
    const code =
      "0x63a9059cbb1460105763b0000000116012575b005b63deadbeef14601e57005b00" as Hex;
    const abi = parseAbi([
      "function transfer(address to, uint256 value) payable returns (bool)",
    ]);
    const problems = compareBytecode({ unverified: true }, abi, code);
    expect(problems.some((p) => p.includes("0xdeadbeef"))).toBe(true);
  });

  it("detects undeclared proxies and undeclared pool fees", async () => {
    const eip1967Slot = IMPLEMENTATION_SLOTS[0];
    const hex = contracts.find((c) => c.chainId === 1 && c.name === "HEX");
    if (!hex) throw new Error("Missing HEX fixture");
    const client = {
      getStorageAt: async ({ slot }: { address: Address; slot: Hex }) =>
        slot === eip1967Slot
          ? (`0x${evilImpl.slice(2).padStart(64, "0")}` as Hex)
          : ("0x0" as Hex),
      readContract: async () =>
        "0x0000000000000000000000000000000000000000" as Address,
    };
    const resolved = await resolveProxyImplementation(client, hex, undefined);
    expect(resolved.implementation).toBe(evilImpl);
    const problems = compareOnchain(hex, getToken(1, hex.address), {
      codeHash: hex.codeHash,
      name: hex.name,
      symbol: "HEX",
      decimals: 8,
      implementation: resolved.implementation,
    });
    expect(problems).toContain(
      `implementation is "${evilImpl}", expected nothing`,
    );

    const v2Pool = contracts.find(
      (c) => c.type === "pool" && c.fee === undefined,
    );
    if (!v2Pool) throw new Error("Missing V2 pool fixture");
    expect(
      compareOnchain(v2Pool, undefined, {
        codeHash: v2Pool.codeHash,
        tokens: v2Pool.tokens,
        fee: 3000,
      }),
    ).toContain("fee is 3000, expected nothing");
  });
});

describe("cli verification gates and error handling (M90, M94, M96)", () => {
  const mkReport = (): Report => ({
    problems: [],
    unchecked: [],
    explorers: [],
  });

  it("uses audited Ethereum RPCs instead of rpc.mevblocker.io (M90)", () => {
    expect(rpcUrls[1]).not.toContain("https://rpc.mevblocker.io");
    expect(rpcUrls[1]).not.toContain("https://ethereum-public.nodies.app");
    expect(rpcUrls[1].length).toBeGreaterThanOrEqual(2);
    expect(rpcUrls[1]).toContain("https://ethereum-rpc.publicnode.com");
    expect(rpcUrls[1]).toContain("https://mainnet.rpc.sentio.xyz");
    expect(rpcUrls[1]).toContain("https://eth.drpc.org");
  });

  it("records WrongChainError and comparison exceptions as hard problems, never unchecked (M90)", async () => {
    const reports = [mkReport()];
    const onchain = await checkOnchain(
      1,
      [usdc],
      reports,
      async (url) => {
        if (url.includes("publicnode")) throw new WrongChainError(1, 369);
        throw new Error("socket hang up");
      },
      ["https://ethereum-rpc.publicnode.com", "https://eth.drpc.org"],
    );
    expect(onchain.succeededOperators).toBe(0);
    expect(reports[0]?.problems).toEqual([
      "ethereum-rpc.publicnode.com: serves chain 369, expected 1",
    ]);
    expect(reports[0]?.unchecked).toEqual(["eth.drpc.org: socket hang up"]);

    // Audited backup completes the 2-operator quorum on transient outage without marking contracts unchecked.
    const backupReports = [mkReport()];
    const backup = await checkOnchain(
      1,
      [usdc],
      backupReports,
      async (url) => {
        if (url.includes("drpc")) throw new Error("HTTP 429");
        return [good];
      },
      [
        "https://ethereum-rpc.publicnode.com",
        "https://eth.drpc.org",
        "https://mainnet.rpc.sentio.xyz",
      ],
    );
    expect(backup.succeededOperators).toBe(2);
    expect(backup.expectedOperators).toBe(2);
    expect(backup.skippedOperators).toEqual(["eth.drpc.org: HTTP 429"]);
    expect(backupReports[0]?.problems).toEqual([]);
    expect(backupReports[0]?.unchecked).toEqual([]);

    // WrongChainError is NEVER masked by audited backup operators.
    const wrongChainReports = [mkReport()];
    await checkOnchain(
      1,
      [usdc],
      wrongChainReports,
      async (url) => {
        if (url.includes("publicnode")) throw new WrongChainError(1, 369);
        return [good];
      },
      [
        "https://ethereum-rpc.publicnode.com",
        "https://eth.drpc.org",
        "https://mainnet.rpc.sentio.xyz",
      ],
    );
    expect(wrongChainReports[0]?.problems).toEqual([
      "ethereum-rpc.publicnode.com: serves chain 369, expected 1",
    ]);

    // Comparison exception (bad ABI name) is also a hard problem, not unchecked.
    const badAbiContract = {
      ...usdc,
      abi: "nonExistentAbiName" as Contract["abi"],
    };
    const reports2 = [mkReport()];
    await checkOnchain(1, [badAbiContract], reports2, async () => [good], [
      "https://ethereum-rpc.publicnode.com",
    ]);
    expect(reports2[0]?.unchecked).toEqual([]);
    expect(reports2[0]?.problems[0]).toMatch(
      /comparison error: Unknown ABI export/,
    );
  });

  it("enforces release-gate floor under --allow-outage (M90)", () => {
    // 0% verified overall -> FAIL
    expect(
      evaluateExit(
        [
          {
            chainId: 1,
            total: 10,
            verified: 0,
            failed: 0,
            unchecked: 10,
            onchainOperators: 2,
            expectedOperators: 2,
          },
          {
            chainId: 369,
            total: 10,
            verified: 0,
            failed: 0,
            unchecked: 10,
            onchainOperators: 2,
            expectedOperators: 2,
          },
        ],
        { allowOutage: true },
      ).exitCode,
    ).toBe(1);

    // On-chain collapsed to 1/2 operators -> FAIL even with --allow-outage
    expect(
      evaluateExit(
        [
          {
            chainId: 1,
            total: 10,
            verified: 9,
            failed: 0,
            unchecked: 1,
            onchainOperators: 1,
            expectedOperators: 2,
          },
          {
            chainId: 369,
            total: 10,
            verified: 10,
            failed: 0,
            unchecked: 0,
            onchainOperators: 2,
            expectedOperators: 2,
          },
        ],
        { allowOutage: true },
      ).exitCode,
    ).toBe(1);

    // Unchecked covers all contracts on one chain -> FAIL even with --allow-outage
    expect(
      evaluateExit(
        [
          {
            chainId: 1,
            total: 10,
            verified: 0,
            failed: 0,
            unchecked: 10,
            onchainOperators: 2,
            expectedOperators: 2,
          },
          {
            chainId: 369,
            total: 10,
            verified: 10,
            failed: 0,
            unchecked: 0,
            onchainOperators: 2,
            expectedOperators: 2,
          },
        ],
        { allowOutage: true },
      ).exitCode,
    ).toBe(1);

    // Bounded transient explorer outage with 2/2 on-chain operators and verified > 0 on both chains -> PASS
    expect(
      evaluateExit(
        [
          {
            chainId: 1,
            total: 10,
            verified: 8,
            failed: 0,
            unchecked: 2,
            onchainOperators: 2,
            expectedOperators: 2,
          },
          {
            chainId: 369,
            total: 10,
            verified: 10,
            failed: 0,
            unchecked: 0,
            onchainOperators: 2,
            expectedOperators: 2,
          },
        ],
        { allowOutage: true },
      ).exitCode,
    ).toBe(0);

    // Strict mode rejects any unchecked
    expect(
      evaluateExit(
        [
          {
            chainId: 1,
            total: 10,
            verified: 8,
            failed: 0,
            unchecked: 2,
            onchainOperators: 2,
            expectedOperators: 2,
          },
          {
            chainId: 369,
            total: 10,
            verified: 10,
            failed: 0,
            unchecked: 0,
            onchainOperators: 2,
            expectedOperators: 2,
          },
        ],
        { allowOutage: false },
      ).exitCode,
    ).toBe(1);
  });

  it("marks unverified: true contracts unchecked on Sourcify null fallback (M94)", async () => {
    const unverifiedDist = contracts.find(
      (c) => c.chainId === 1 && c.unverified,
    );
    if (!unverifiedDist) throw new Error("Missing unverified contract fixture");
    const reports = [mkReport()];
    await checkExplorer(1, [unverifiedDist], reports, async () => ({
      explorer: "Sourcify",
      source: null,
    }));
    expect(reports[0]?.problems).toEqual([]);
    expect(reports[0]?.unchecked).toEqual([
      "Etherscan: busy, and Sourcify has no source",
    ]);
  });

  it("falls back Etherscan -> Sourcify -> Routescan and fast-fails on hourly quota cap", async () => {
    const calls: string[] = [];
    const state: ExplorerState = {};
    const clients: ExplorerClients = {
      etherscan: async () => {
        calls.push("etherscan");
        throw new RateLimitCapError("hourly cap");
      },
      sourcify: async () => {
        calls.push("sourcify");
        return null;
      },
      routescan: async () => {
        calls.push("routescan");
        return source;
      },
      pulsechainExplorer: async () => null,
    };

    // First call hits hourly cap -> immediately falls back to Sourcify -> Routescan verified source.
    const first = await getVerifiedSource(
      1,
      usdc.address,
      Date.now() + 10_000,
      state,
      clients,
    );
    expect(first).toEqual({ explorer: "Routescan", source });
    expect(state.etherscanCapped).toBe(true);
    expect(calls).toEqual(["etherscan", "sourcify", "routescan"]);

    // Subsequent call skips Etherscan completely once capped; Sourcify verified hit skips Routescan.
    calls.length = 0;
    const second = await getVerifiedSource(
      1,
      usdc.address,
      Date.now() + 10_000,
      state,
      {
        ...clients,
        sourcify: async () => {
          calls.push("sourcify");
          return source;
        },
      },
    );
    expect(second).toEqual({ explorer: "Sourcify", source });
    expect(calls).toEqual(["sourcify"]);

    // When both Sourcify and Routescan answer null cleanly, returns alsoChecked: "Sourcify".
    const bothNull = await getVerifiedSource(
      1,
      usdc.address,
      Date.now() + 10_000,
      state,
      { ...clients, routescan: async () => null },
    );
    expect(bothNull).toEqual({
      explorer: "Routescan",
      source: null,
      alsoChecked: "Sourcify",
    });

    // When Sourcify returns null and Routescan fails, returns Sourcify null so cli marks it unchecked.
    const routescanDown = await getVerifiedSource(
      1,
      usdc.address,
      Date.now() - 100_000,
      state,
      {
        ...clients,
        routescan: async () => {
          throw new Error("HTTP 503");
        },
      },
    );
    expect(routescanDown).toEqual({ explorer: "Sourcify", source: null });
  });

  it("handles Routescan fallback in checkExplorer without false failures or unchecked unverified regressions", async () => {
    const unverifiedDist = contracts.find(
      (c) => c.chainId === 1 && c.unverified,
    );
    if (!unverifiedDist) throw new Error("Missing unverified contract fixture");

    // 1. unverified: true confirmed null by BOTH Sourcify and Routescan -> ok (unpublished), not unchecked.
    const r1 = [mkReport()];
    await checkExplorer(1, [unverifiedDist], r1, async () => ({
      explorer: "Routescan",
      source: null,
      alsoChecked: "Sourcify",
    }));
    expect(r1[0]?.problems).toEqual([]);
    expect(r1[0]?.unchecked).toEqual([]);
    expect(r1[0]?.explorers).toEqual(["Sourcify", "Routescan"]);

    // 2. unverified: true with lone Routescan null (Sourcify threw) -> stays unchecked.
    const r2 = [mkReport()];
    await checkExplorer(1, [unverifiedDist], r2, async () => ({
      explorer: "Routescan",
      source: null,
    }));
    expect(r2[0]?.problems).toEqual([]);
    expect(r2[0]?.unchecked).toEqual([
      "Etherscan: busy, and Routescan has no source",
    ]);

    // 3. Verified contract with null on both Sourcify and Routescan while Etherscan was busy -> unchecked, NOT FAIL.
    const r3 = [mkReport()];
    await checkExplorer(1, [usdc], r3, async () => ({
      explorer: "Routescan",
      source: null,
      alsoChecked: "Sourcify",
    }));
    expect(r3[0]?.problems).toEqual([]);
    expect(r3[0]?.unchecked).toEqual([
      "Etherscan: busy, and neither Sourcify nor Routescan has source",
    ]);

    // 4. Verified contract answered by Routescan -> verified ok!
    const r4 = [mkReport()];
    await checkExplorer(1, [usdc], r4, async (_chain, address) => ({
      explorer: "Routescan",
      source: address === usdc.address ? source : implementation,
    }));
    expect(r4[0]?.problems).toEqual([]);
    expect(r4[0]?.unchecked).toEqual([]);
    expect(r4[0]?.explorers).toEqual(["Routescan"]);
  });

  it("throws in abiOf on missing ABI and checks tokens.json parity (M96)", () => {
    expect(() => abiOf({ abi: "missing" as Contract["abi"] })).toThrow(
      "Unknown ABI export: missingAbi",
    );
    if (!token) throw new Error("Missing USDC token fixture");
    const reports = [mkReport()];
    const extra = checkTokenParity(1, [usdc], reports, [
      { ...token, name: "Renamed USDC" },
      {
        ...token,
        address: "0x000000000000000000000000000000000000beef",
        symbol: "ORPHAN",
      },
    ]);
    expect(reports[0]?.problems).toEqual([
      'tokens.json name is "Renamed USDC", expected "USD Coin"',
    ]);
    expect(extra).toEqual([
      "tokens.json lists ORPHAN (0x000000000000000000000000000000000000beef) which is missing from contracts.json",
    ]);
  });
});
