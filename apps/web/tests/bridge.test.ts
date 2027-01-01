import {
  getBytecode,
  getConnection,
  getTransactionReceipt,
  multicall,
  readContract,
  simulateContract,
  writeContract,
} from "@wagmi/core";
import {
  type Address,
  concat,
  encodeEventTopics,
  encodeFunctionData,
  getAddress,
  type Hash,
  type Hex,
  numberToHex,
  pad,
  parseAbi,
  TransactionReceiptNotFoundError,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BRIDGE,
  BRIDGE_ROUTES,
  bridgeAbis,
  claimBridge,
  feeOn,
  type HistoryItem,
  isCopied,
  isHardToSell,
  isOpen,
  isRenamedCopy,
  isStranded,
  losesStaking,
  minutesLeft,
  packSignatures,
  readBridgeHistory,
  readBridgeStatus,
  readBridgeTerms,
  readSettled,
  receiverIn,
  routeFrom,
  sendBridge,
  toTransfer,
} from "../src/lib/bridge";
import { isListed, parseSent } from "../src/lib/bridge-query";
import { DEMO_ACCOUNT, DEMO_RECIPIENT } from "../src/lib/demo";
import { planSend, receiverOf } from "../src/lib/send";
import type { ChainId, TokenBalance } from "../src/lib/transfer";
import { tokensOn } from "../src/lib/valuation";
import { createMockConfig } from "../src/mock/config";

vi.mock("@wagmi/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@wagmi/core")>();
  return {
    ...actual,
    getBlockNumber: vi.fn(),
    getBytecode: vi.fn(),
    getConnection: vi.fn(),
    getTransactionReceipt: vi.fn(),
    multicall: vi.fn(),
    readContract: vi.fn(),
    simulateContract: vi.fn(),
    switchChain: vi.fn(),
    writeContract: vi.fn(),
  };
});

const nothing = async () => null;
const mockConfig = createMockConfig(DEMO_ACCOUNT, { 1: nothing, 369: nothing });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getConnection).mockReturnValue({
    chainId: 1,
    address: DEMO_ACCOUNT,
    status: "connected",
  } as never);
  vi.mocked(simulateContract).mockResolvedValue({
    request: {},
    result: true,
  } as never);
  vi.mocked(writeContract).mockResolvedValue(HASH);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const WALLET = getAddress(`0x${"a1".repeat(20)}`);
const OTHER = getAddress(`0x${"b2".repeat(20)}`);
const HASH = `0x${"12".repeat(32)}` as const;

describe("the bridge's routes", () => {
  it("each lead to a token on the other chain", () => {
    for (const { from, symbol, arrives, tokenAcross } of BRIDGE_ROUTES) {
      const there = from === 1 ? 369 : 1;
      expect(tokensOn(there).map(({ address }) => address)).toContain(
        tokenAcross,
      );
      expect(routeFrom(from, symbol)?.arrives).toBe(arrives);
    }
  });

  it("lead back to where they came from", () => {
    // Wrapped, because nothing arrives as PLS or ETH on a chain that isn't theirs.
    const plain = (symbol: string) => symbol.replace(/^W(?=ETH|PLS)/, "");
    for (const { from, symbol, arrives } of BRIDGE_ROUTES) {
      const back = routeFrom(from === 1 ? 369 : 1, arrives);
      expect(plain(back?.arrives ?? ""), `${symbol} from ${from}`).toBe(
        plain(symbol),
      );
    }
  });

  it("send PLS through its own token bridge", () => {
    for (const { from, symbol, bridge } of BRIDGE_ROUTES)
      expect(bridge === BRIDGE[from].pls).toBe(/PLS$/.test(symbol));
  });

  it("take every listed token across, except TEAM and WATER from PulseChain", () => {
    const stuck = ([1, 369] as const).flatMap((from) =>
      tokensOn(from).flatMap(({ symbol }) =>
        routeFrom(from, symbol) ? [] : `${symbol} ${from}`,
      ),
    );
    expect(stuck).toEqual(["TEAM 369", "WATER 369"]);
  });

  it("say what is lost on the way", () => {
    const from = (chainId: ChainId, symbol: string) => {
      const route = routeFrom(chainId, symbol);
      if (!route) throw new Error(`No way across for ${symbol}`);
      return [
        isCopied(route),
        isRenamedCopy(route),
        losesStaking(route),
        isHardToSell(route),
      ];
    };
    expect(from(1, "HEX")).toEqual([true, true, true, false]);
    expect(from(369, "HEX")).toEqual([true, true, true, true]);
    expect(from(1, "POLY")).toEqual([true, true, false, true]);
    // Unprefixed bridged Eth copies (PLSX/INC) are copied and hard to sell (never borrowing PulseChain USD price).
    expect(from(369, "PLSX")).toEqual([true, false, false, true]);
    expect(from(369, "INC")).toEqual([true, false, false, true]);
    // Liquid bridged copies (ETH->WETH, WETH, USDC, DAI on PulseChain; PLS/WPLS on Eth) are copied but liquid.
    for (const symbol of ["ETH", "WETH", "USDC", "DAI"])
      expect(from(1, symbol)).toEqual([true, false, false, false]);
    for (const symbol of ["PLS", "WPLS"])
      expect(from(369, symbol)).toEqual([true, false, false, false]);
    // Back to the real native token.
    expect(from(1, "WPLS")).toEqual([false, false, false, false]);
    expect(from(369, "eHDRN")).toEqual([false, false, false, false]);
  });
});

it("takes the bridge's fee off what arrives", () => {
  const terms = { min: 0n, max: 0n, fee: 3n * 10n ** 15n };
  expect(feeOn(1_000_000n, terms)).toBe(3_000n);
  expect(feeOn(1_000_000n, { ...terms, fee: 0n })).toBe(0n);
});

describe("how long it takes", () => {
  it("counts down with the blocks", () => {
    expect(minutesLeft(1)).toBe(15);
    expect(minutesLeft(369)).toBe(13);
    expect(minutesLeft(1, { stage: "confirming", done: 60, needed: 65 })).toBe(
      3,
    );
    expect(minutesLeft(1, { stage: "signing", done: 2, needed: 5 })).toBe(2);
  });

  it("is over once it arrived or never left", () => {
    expect(isOpen({ stage: "ready" })).toBe(true);
    expect(isOpen({ stage: "arrived" })).toBe(false);
    expect(isOpen({ stage: "unsent" })).toBe(false);
  });
});

describe("claiming", () => {
  const signature = (r: number, s: number, v: number) =>
    concat([
      numberToHex(r, { size: 32 }),
      numberToHex(s, { size: 32 }),
      numberToHex(v, { size: 1 }),
    ]);

  it("packs the signatures as the bridge reads them", () => {
    expect(packSignatures([signature(1, 2, 27), signature(3, 4, 28)])).toBe(
      concat([
        "0x02",
        "0x1b1c",
        numberToHex(1, { size: 32 }),
        numberToHex(3, { size: 32 }),
        numberToHex(2, { size: 32 }),
        numberToHex(4, { size: 32 }),
      ]),
    );
  });

  it("refuses anything that isn't a signature, empty list, or >255 signatures", () => {
    expect(() => packSignatures(["0x1234"])).toThrow();
    expect(() => packSignatures([])).toThrow("out of range");
    const sig = signature(1, 2, 27);
    expect(() => packSignatures(Array(256).fill(sig))).toThrow("out of range");
  });
});

/** A message between the chains: a header, both chain IDs, and a call. */
const message = (from: ChainId, call: Hex): Hex =>
  concat([
    HASH,
    WALLET,
    OTHER,
    numberToHex(2_000_000, { size: 4 }),
    from === 1 ? "0x0102" : "0x0201",
    "0x00",
    from === 1 ? "0x010171" : "0x017101",
    call,
  ]);
const TOKEN = pad("0x01", { size: 20 });
const deliver = (recipient: Address, data?: Hex) =>
  encodeFunctionData({
    abi: parseAbi([
      "function handleNativeTokensAndCall(address token, address recipient, uint256 value, bytes data)",
      "function handleBridgedTokens(address token, address recipient, uint256 value)",
    ]),
    ...(data
      ? {
          functionName: "handleNativeTokensAndCall" as const,
          args: [TOKEN, recipient, 5n, data] as const,
        }
      : {
          functionName: "handleBridgedTokens" as const,
          args: [TOKEN, recipient, 5n] as const,
        }),
  });

describe("who a message pays", () => {
  it("is in the call it carries", () => {
    expect(receiverIn(message(1, deliver(OTHER)))).toBe(OTHER);
    expect(receiverIn(message(369, deliver(OTHER)))).toBe(OTHER);
  });

  it("is behind the router when it unwraps ETH or PLS", () => {
    for (const { router } of Object.values(BRIDGE))
      expect(receiverIn(message(369, deliver(router, WALLET)))).toBe(WALLET);
  });

  it("is unknown in other messages", () => {
    expect(receiverIn(message(1, "0x12345678"))).toBeUndefined();
    expect(receiverIn("0x")).toBeUndefined();
  });
});

describe("the bridge's history", () => {
  const item = (changes: Partial<HistoryItem>): HistoryItem => ({
    to: null,
    token: routeFrom(369, "WETH")?.token ?? TOKEN,
    symbol: "WETH",
    decimals: 18,
    amount: "1500000000000000000",
    timestamp: "1798000000",
    txHash: HASH,
    messageId: HASH,
    encodedData: message(369, deliver(OTHER)),
    ...changes,
  });

  it("knows ETH that is unwrapped on the way from WETH that isn't", () => {
    const { router } = BRIDGE[1];
    expect(
      toTransfer(
        369,
        item({ encodedData: message(369, deliver(router, WALLET)) }),
      ),
    ).toMatchObject({
      symbol: "WETH",
      arrives: "ETH",
      amount: 1.5,
      to: WALLET,
    });
    expect(toTransfer(369, item({}))).toMatchObject({
      arrives: "WETH",
      to: OTHER,
    });
  });

  it("knows ETH that was wrapped on the way out", () => {
    const token = routeFrom(1, "WETH")?.token ?? TOKEN;
    const { router } = BRIDGE[1];
    expect(toTransfer(1, item({ token, to: router })).symbol).toBe("ETH");
    expect(toTransfer(1, item({ token })).symbol).toBe("WETH");
  });

  it("keeps the name of a token that isn't listed", () => {
    expect(toTransfer(1, item({ token: TOKEN, symbol: "SHIB" }))).toMatchObject(
      { symbol: "SHIB", arrives: "SHIB" },
    );
  });

  it("uses decoded deliveryAbi instead of raw router substring matching for unwrapped", () => {
    const { router } = BRIDGE[1];
    // Receiver is OTHER (not router), while extra _data happens to contain router bytes -> NOT unwrapped!
    expect(
      toTransfer(
        369,
        item({ encodedData: message(369, deliver(OTHER, router)) }),
      ),
    ).toMatchObject({ arrives: "WETH", to: OTHER });
    // Sent directly to router without _data (handleBridgedTokens) -> NOT unwrapped!
    expect(
      toTransfer(369, item({ encodedData: message(369, deliver(router)) })),
    ).toMatchObject({ arrives: "WETH", to: getAddress(router) });
  });

  it("validates history items, skips malformed records, and paginates past 100 sends", async () => {
    const omniMessage = (from: ChainId, id: Hash, call: Hex): Hex =>
      concat([
        id,
        BRIDGE[from].tokens,
        BRIDGE[from === 1 ? 369 : 1].tokens,
        numberToHex(2_000_000, { size: 4 }),
        from === 1 ? "0x0102" : "0x0201",
        "0x00",
        from === 1 ? "0x010171" : "0x017101",
        call,
      ]);
    const validItem = (index: number, ts: number) => {
      const id = `0x${index.toString(16).padStart(64, "a")}` as Hash;
      const txHash = `0x${index.toString(16).padStart(64, "b")}` as Hash;
      return {
        to: null,
        token: routeFrom(369, "DAI")?.token ?? TOKEN,
        symbol: "DAI",
        decimals: 18,
        amount: "1000000000000000000",
        timestamp: String(ts),
        txHash,
        messageId: id,
        encodedData: omniMessage(369, id, deliver(OTHER)),
      };
    };

    // Page 1: 97 valid + 3 malformed/spoofed items = 100 raw items.
    // Page 2: 2 more valid items (< 100 -> stops pagination).
    const page1 = [
      ...Array.from({ length: 97 }, (_, i) => validItem(i + 1, 2_000 - i)),
      null,
      { ...validItem(98, 1_900), token: null }, // null token must not crash whole history
      { ...validItem(99, 1_900), txHash: "../../address/0xattacker" }, // bad hash
    ];
    const page2 = [validItem(101, 1_899), validItem(102, 1_898)];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { sent: page1 } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { sent: page2 } }),
      });
    vi.stubGlobal("fetch", fetchMock);

    const history = await readBridgeHistory(WALLET, 369);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(history).toHaveLength(99);

    // Rejects non-array data.sent cleanly.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { sent: null } }),
      }),
    );
    await expect(readBridgeHistory(WALLET, 369)).rejects.toThrow(
      "without data",
    );
  });
});

describe("bridge limits, fees, stranding, status, and claiming invariants", () => {
  const daiRoute = routeFrom(369, "DAI");
  if (!daiRoute) throw new Error("No DAI route");

  it("caps readBridgeTerms.max by destination execution limits and handles zero feeManager / zero reward addresses", async () => {
    vi.mocked(multicall)
      .mockResolvedValueOnce([10n, 1_000n] as never) // source: min=10, maxAvailablePerTx=1000
      .mockResolvedValueOnce([500n, 400n, 123n] as never); // dest: executionMaxPerTx=500, dailyLimit=400, day=123
    vi.mocked(readContract)
      .mockResolvedValueOnce(zeroAddress as never) // feeManager() === zeroAddress -> fee = 0n
      .mockResolvedValueOnce(350n as never); // totalExecutedPerDay = 350 -> remaining daily = 50

    const terms = await readBridgeTerms(mockConfig, daiRoute);
    expect(terms).toEqual({ min: 10n, max: 50n, fee: 0n });

    // Non-zero feeManager uses calculateFee (returns 0n if rewardAddressCount === 0).
    vi.mocked(multicall)
      .mockResolvedValueOnce([10n, 1_000n] as never)
      .mockResolvedValueOnce([200n, 5_000n, 123n] as never);
    vi.mocked(readContract)
      .mockResolvedValueOnce(WALLET as never) // feeManager()
      .mockResolvedValueOnce(0n as never) // calculateFee() -> 0n
      .mockResolvedValueOnce(0n as never); // totalExecutedPerDay

    const zeroRewardTerms = await readBridgeTerms(mockConfig, daiRoute);
    expect(zeroRewardTerms).toEqual({ min: 10n, max: 200n, fee: 0n });
  });

  it("flags mismatched bytecode on destination in isStranded and blocks sendBridge when stranded", async () => {
    vi.mocked(getBytecode)
      .mockResolvedValueOnce("0x60806040" as never)
      .mockResolvedValueOnce("0x60809999" as never);
    expect(await isStranded(mockConfig, { from: 1, to: OTHER })).toBe(true);

    // Same bytecode on both chains is safe.
    vi.mocked(getBytecode)
      .mockResolvedValueOnce("0x60806040" as never)
      .mockResolvedValueOnce("0x60806040" as never);
    expect(await isStranded(mockConfig, { from: 1, to: OTHER })).toBe(false);

    // EIP-7702 delegated EOA on source is safe.
    vi.mocked(getBytecode)
      .mockResolvedValueOnce("0xef0100112233" as never)
      .mockResolvedValueOnce(undefined as never);
    expect(await isStranded(mockConfig, { from: 1, to: OTHER })).toBe(false);

    // sendBridge refuses stranded recipients at the library boundary.
    vi.mocked(getBytecode)
      .mockResolvedValueOnce("0x60806040" as never)
      .mockResolvedValueOnce(undefined as never);
    await expect(
      sendBridge(
        mockConfig,
        { from: DEMO_ACCOUNT, to: OTHER, value: 100n, route: daiRoute },
        vi.fn(),
      ),
    ).rejects.toThrow("destination chain");
    expect(writeContract).not.toHaveBeenCalled();
  });

  it("verifies bridge messages against on-chain receipts, handles lagging RPCs, and filters validator signatures", async () => {
    const validMsgId = HASH;
    const omniData = concat([
      validMsgId,
      BRIDGE[369].tokens,
      BRIDGE[1].tokens,
      numberToHex(2_000_000, { size: 4 }),
      "0x0201",
      "0x00",
      "0x017101",
      deliver(OTHER),
    ]);
    const topics = encodeEventTopics({
      abi: bridgeAbis.homeAmb,
      eventName: "UserRequestForSignature",
      args: { messageId: validMsgId },
    });
    const fakeData = concat([
      `0x${"99".repeat(32)}` as Hash,
      omniData.slice(66) as Hex,
    ]);
    const receiptLog = {
      address: BRIDGE[369].messages,
      topics,
      data: concat([
        pad("0x20", { size: 32 }),
        numberToHex((omniData.length - 2) / 2, { size: 32 }),
        omniData,
        pad("0x", {
          size: (32 - (((omniData.length - 2) / 2) % 32)) % 32,
        }),
      ]),
    };

    // Spoofed subgraph messageId does not match receipt -> returns "unsent" instead of "ready".
    vi.mocked(getTransactionReceipt).mockResolvedValueOnce({
      status: "success",
      blockNumber: 100n,
      logs: [receiptLog],
    } as never);
    const spoofed = await readBridgeStatus(mockConfig, {
      key: HASH,
      hash: HASH,
      from: 369,
      symbol: "DAI",
      arrives: "DAI",
      amount: 1,
      sentAt: Date.now(),
      message: { id: `0x${"99".repeat(32)}` as Hash, data: fakeData },
    });
    expect(spoofed).toEqual({ stage: "unsent" });

    // Lagging RPC (TransactionReceiptNotFoundError) returns { stage: "sending" } instead of throwing.
    vi.mocked(getTransactionReceipt).mockRejectedValueOnce(
      new TransactionReceiptNotFoundError({ hash: HASH }),
    );
    const lagging = await readBridgeStatus(mockConfig, {
      key: HASH,
      hash: HASH,
      from: 369,
      symbol: "DAI",
      arrives: "DAI",
      amount: 1,
      sentAt: Date.now(),
    });
    expect(lagging).toEqual({ stage: "sending" });

    // claimBridge filters out non-validator/removed signatures and packs only requiredSignatures valid ones.
    const removed = privateKeyToAccount(generatePrivateKey());
    const val1 = privateKeyToAccount(generatePrivateKey());
    const val2 = privateKeyToAccount(generatePrivateKey());
    const sigRemoved = await removed.signMessage({
      message: { raw: omniData },
    });
    const sig1 = await val1.signMessage({ message: { raw: omniData } });
    const sig2 = await val2.signMessage({ message: { raw: omniData } });

    const claimConfig = createMockConfig(DEMO_ACCOUNT, {
      1: nothing,
      369: nothing,
    });
    vi.mocked(getTransactionReceipt).mockResolvedValueOnce({
      status: "success",
      blockNumber: 100n,
      logs: [receiptLog],
    } as never);
    vi.mocked(readContract).mockResolvedValueOnce(((1n << 255n) | 3n) as never); // 3 sigs on HomeAMB
    vi.mocked(multicall)
      .mockResolvedValueOnce([false, OTHER, 2n] as never) // ForeignAMB: relayed=false, validatorContract=OTHER, required=2
      .mockResolvedValueOnce([sigRemoved, sig1, sig2] as never) // HomeAMB.signature(0..2)
      .mockResolvedValueOnce([false, true, true] as never); // isValidator: removed=false, val1=true, val2=true

    await claimBridge(claimConfig, DEMO_ACCOUNT, {
      key: HASH,
      hash: HASH,
      from: 369,
      symbol: "DAI",
      arrives: "DAI",
      amount: 1,
      sentAt: Date.now(),
      message: { id: validMsgId, data: omniData },
    });
    const [, simCall] = vi.mocked(simulateContract).mock.calls.at(-1) ?? [];
    expect(simCall?.functionName).toBe("safeExecuteSignaturesWithAutoGasLimit");
    expect(simCall?.args?.[1]).toBe(packSignatures([sig1, sig2]));
  });

  it("batches relayedMessages in readSettled to detect failed Ethereum deliveries in one call", async () => {
    const hash2 = `0x${"34".repeat(32)}` as Hash;
    vi.mocked(multicall).mockResolvedValueOnce([
      true,
      true, // item 1: succeeded & relayed -> arrived
      false,
      true, // item 2: failed & relayed -> failed
    ] as never);
    const settled = await readSettled(mockConfig, 369, [
      {
        key: HASH,
        hash: HASH,
        from: 369,
        symbol: "DAI",
        arrives: "DAI",
        amount: 1,
        sentAt: 0,
        message: { id: HASH, data: "0x" },
      },
      {
        key: hash2,
        hash: hash2,
        from: 369,
        symbol: "DAI",
        arrives: "DAI",
        amount: 1,
        sentAt: 0,
        message: { id: hash2, data: "0x" },
      },
    ]);
    expect(settled.get(HASH)).toBe("arrived");
    expect(settled.get(hash2)).toBe("failed");
  });
});

describe("the list of transfers", () => {
  const now = 1_800_000_000_000;
  const HOUR = 3_600_000;
  const listed = (stage: string | undefined, hoursAgo: number) =>
    isListed(
      {
        transfer: { sentAt: now - hoursAgo * HOUR },
        status: stage && { stage },
      } as never,
      now,
    );

  it("has what is on its way or waits to be claimed, however old", () => {
    for (const stage of ["sending", "confirming", "signing", "ready"])
      expect(listed(stage, 100), stage).toBe(true);
  });

  it("leaves out what is in a balance", () => {
    expect(listed("arrived", 0)).toBe(false);
    expect(listed("unsent", 0)).toBe(false);
  });

  it("has what failed, or isn't known yet, for a day", () => {
    for (const stage of ["failed", undefined]) {
      expect(listed(stage, 23)).toBe(true);
      expect(listed(stage, 25)).toBe(false);
    }
  });

  it("keeps errored non-arrived transfers visible even after 24h", () => {
    expect(
      isListed(
        {
          transfer: { sentAt: now - 72 * HOUR },
          status: undefined,
          failed: true,
        } as never,
        now,
      ),
    ).toBe(true);
  });
});

describe("transfers kept in the browser", () => {
  const now = 1_798_000_000_000;
  const sent = {
    account: WALLET,
    hash: HASH,
    from: 1,
    symbol: "HEX",
    arrives: "eHEX",
    amount: 12.5,
    to: OTHER,
    sentAt: now - 1_000,
  };
  const read = (...items: unknown[]) => parseSent(JSON.stringify(items), now);

  it("are read back and normalize uppercase hashes to lowercase", () => {
    expect(read(sent)).toEqual([{ ...sent, key: HASH }]);
    const upper = `0x${"AB".repeat(32)}` as Hash;
    expect(read({ ...sent, hash: upper })).toEqual([
      { ...sent, key: upper.toLowerCase(), hash: upper.toLowerCase() },
    ]);
  });

  it("are dropped once the index has had time to catch up", () => {
    expect(read({ ...sent, sentAt: now - 3 * 86_400_000 })).toEqual([]);
  });

  it("are left out when something else is stored", () => {
    expect(parseSent("nonsense", now)).toEqual([]);
    expect(parseSent('{"a":1}', now)).toEqual([]);
    expect(
      read(
        null,
        { ...sent, hash: "0x12" },
        { ...sent, from: 56 },
        { ...sent, account: "me" },
        { ...sent, amount: "12" },
      ),
    ).toEqual([]);
  });
});

describe("where Send goes", () => {
  const on = (chainId: ChainId, symbol: string): TokenBalance => ({
    chainId,
    symbol,
    decimals: 8,
    balance: 5n,
  });
  const plan = (symbol: string, from?: ChainId, to?: ChainId) => {
    const found = planSend([on(1, symbol), on(369, symbol)], {
      recipient: "",
      from: from && { chainId: from, symbol },
      to,
    });
    if (!found) throw new Error("No plan");
    return found;
  };

  it("stays on its chain until another is chosen", () => {
    expect(plan("HEX")).toMatchObject({ to: 1, route: undefined });
    expect(plan("HEX", 369)).toMatchObject({ to: 369, route: undefined });
    expect(plan("HEX", 369, 369).route).toBeUndefined();
  });

  it("never moves to the other chain by itself", () => {
    const only = [on(369, "HEX")];
    const from = { chainId: 1, symbol: "HEX" } as const;
    expect(planSend(only, { recipient: "", from })).toBeUndefined();
    expect(planSend(only, { recipient: "" })?.held.chainId).toBe(369);
  });

  it("sends the contract that was chosen when a chain has two of an asset", () => {
    const held = [on(369, "HEX"), on(369, "eHEX")];
    const chosen = (symbol: string) =>
      planSend(held, {
        recipient: "",
        from: { chainId: 369, symbol },
        to: 1,
      });
    expect(chosen("HEX")).toMatchObject({
      held: held[0],
      route: { arrives: "pHEX", by: "approval" },
    });
    expect(chosen("eHEX")).toMatchObject({
      held: held[1],
      route: { arrives: "HEX", by: "transfer" },
    });
    // Once it is gone, the other one doesn't take its place.
    expect(
      planSend([on(369, "HEX")], {
        recipient: "",
        from: { chainId: 369, symbol: "eHEX" },
      }),
    ).toBeUndefined();
  });

  it("crosses the bridge when another chain is chosen", () => {
    expect(plan("HEX", 1, 369).route?.arrives).toBe("eHEX");
    expect(plan("HEX", 369, 1).route?.arrives).toBe("pHEX");
  });

  it("stays when the bridge isn't offered for the token", () => {
    expect(plan("TEAM", 369, 1)).toMatchObject({ to: 369, route: undefined });
  });

  it("goes to the same wallet on another chain unless an address is given", () => {
    const empty = { text: " ", address: undefined };
    expect(receiverOf(plan("HEX", 1, 369), WALLET, empty)).toBe(WALLET);
    expect(receiverOf(plan("HEX", 1, 1), WALLET, empty)).toBeUndefined();
    expect(receiverOf(plan("HEX", 1, 1), DEMO_ACCOUNT, empty)).toBe(
      DEMO_RECIPIENT,
    );
    const typed = { text: OTHER, address: OTHER };
    expect(receiverOf(plan("HEX", 1, 369), WALLET, typed)).toBe(OTHER);
    // Never to the wallet itself while what was typed isn't an address.
    const wrong = { text: "0x12", address: undefined };
    expect(receiverOf(plan("HEX", 1, 369), WALLET, wrong)).toBeUndefined();
  });
});
