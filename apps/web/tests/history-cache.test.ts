import {
  type Config,
  getBlock,
  getBlockNumber,
  getTransactionReceipt,
  multicall,
  readContract,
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
  zeroAddress,
} from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BRIDGE,
  bridgeAbis,
  readBridgeHistory,
  readBridgeStatus,
  readSettled,
  routeFrom,
} from "../src/lib/bridge";
import { readCommunisMints } from "../src/lib/communis";
import { DEMO_ACCOUNT } from "../src/lib/demo";
import {
  FINALITY_BLOCKS,
  FINALITY_MS,
  loadHexDaily,
} from "../src/lib/history-cache";
import {
  contractAddress,
  readChainStaking,
  readStakes,
} from "../src/lib/stake-reads";
import type { Stake } from "../src/lib/stakes";
import type { ChainId } from "../src/lib/transfer";
import { createMockConfig } from "../src/mock/config";

vi.mock("@wagmi/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@wagmi/core")>();
  return {
    ...actual,
    getBlock: vi.fn(),
    getBlockNumber: vi.fn(),
    getTransactionReceipt: vi.fn(),
    multicall: vi.fn(),
    readContract: vi.fn(),
  };
});

class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>();
  get length() {
    return this.store.size;
  }
  clear() {
    this.store.clear();
  }
  getItem(key: string) {
    return this.store.get(key) ?? null;
  }
  key(index: number) {
    return [...this.store.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.store.delete(key);
  }
  setItem(key: string, value: string) {
    this.store.set(key, String(value));
  }
}

const HEX = 100_000_000n;
const TSHARE = 1_000_000_000_000n;
const packDay = (payout: bigint, shares: bigint) => (shares << 72n) | payout;
const WALLET = getAddress(`0x${"a1".repeat(20)}`);
const OTHER = getAddress(`0x${"b2".repeat(20)}`);
const HSI_ADDR = getAddress(`0x${"c3".repeat(20)}`);
const TOKEN = pad("0x01", { size: 20 });

let storage: MemoryStorage;

beforeEach(() => {
  vi.resetAllMocks();
  storage = new MemoryStorage();
  vi.stubGlobal("localStorage", storage);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("HEX daily history on-device diff cache", () => {
  const setupHexMock = (getStoredDays: () => bigint) => {
    const rangeCalls: [bigint, bigint][] = [];
    vi.mocked(readContract).mockImplementation(async (_c, rawParams) => {
      const params = rawParams as {
        functionName: string;
        args?: readonly unknown[];
      };
      switch (params.functionName) {
        case "currentDay":
          return getStoredDays();
        case "globalInfo":
          return [
            1000n,
            200n,
            500_000n,
            300n,
            getStoredDays(),
            4000n,
            1n,
            0n,
            0n,
            0n,
            0n,
            5000n,
            0n,
          ];
        case "dailyDataRange": {
          const [begin, end] = params.args as [bigint, bigint];
          rangeCalls.push([begin, end]);
          return Array.from({ length: Number(end - begin) }, (_, idx) =>
            packDay(HEX + BigInt(begin) + BigInt(idx), TSHARE),
          );
        }
        case "stakeCount":
          return 0n;
        case "totalSupply":
          return 100n;
        case "getCurrentPeriod":
          return 1n;
        case "RELOAD_PHASE_END":
          return 0n;
        default:
          throw new Error(`unexpected ${params.functionName}`);
      }
    });
    return rangeCalls;
  };

  it("persists HEX daily data across fresh configs and only pulls day-by-day diffs", async () => {
    let storedDays = 1_200n;
    const rangeCalls = setupHexMock(() => storedDays);

    // Cold session 1 at block 100: downloads full 0..1200 in 500-day chunks.
    vi.mocked(getBlock).mockResolvedValue({ number: 100n } as never);
    const session1 = {} as Config;
    const first = await readChainStaking(session1, 1);
    expect(first.paidPerShare).toHaveLength(1_201);
    expect(rangeCalls).toEqual([
      [0n, 500n],
      [500n, 1000n],
      [1000n, 1200n],
    ]);

    // Simulated reload (new Config object) past finality (+65 blocks): verifies only the 1 tail day.
    rangeCalls.length = 0;
    vi.mocked(getBlock).mockResolvedValue({
      number: 100n + FINALITY_BLOCKS,
    } as never);
    const session2 = {} as Config;
    await readChainStaking(session2, 1);
    expect(rangeCalls).toEqual([[1199n, 1200n]]);

    // Another reload on the same HEX day: 0 dailyDataRange RPC calls!
    rangeCalls.length = 0;
    vi.mocked(getBlock).mockResolvedValue({ number: 250n } as never);
    const session3 = {} as Config;
    const third = await readChainStaking(session3, 1);
    expect(rangeCalls).toEqual([]);
    expect(third.paidPerShare).toEqual(first.paidPerShare);

    // Next week (+7 days): fetches only the 7-day diff [1200, 1207).
    storedDays = 1_207n;
    rangeCalls.length = 0;
    vi.mocked(getBlock).mockResolvedValue({ number: 50_000n } as never);
    const session4 = {} as Config;
    const fourth = await readChainStaking(session4, 1);
    expect(rangeCalls).toEqual([[1200n, 1207n]]);
    expect(fourth.paidPerShare).toHaveLength(1_208);

    // Shallow reorg shrinks storedDays by 1 (1207 -> 1206): trims cached tail cleanly without refetch.
    storedDays = 1_206n;
    rangeCalls.length = 0;
    vi.mocked(getBlock).mockResolvedValue({ number: 50_001n } as never);
    const reorged = await readChainStaking({} as Config, 1);
    expect(rangeCalls).toEqual([]);
    expect(reorged.paidPerShare).toHaveLength(1_207);
    expect(loadHexDaily({} as Config, 1)?.days).toHaveLength(1_206);
  });

  it("never reads or writes localStorage for Demo mock configs", async () => {
    const mockCfg = createMockConfig(DEMO_ACCOUNT, {
      1: async () => null,
      369: async () => null,
    });
    const rangeCalls = setupHexMock(() => 600n);
    vi.mocked(getBlock).mockResolvedValue({ number: 100n } as never);

    await readChainStaking(mockCfg, 1);
    expect(rangeCalls).toEqual([
      [0n, 500n],
      [500n, 600n],
    ]);
    expect(storage.length).toBe(0);
  });

  it("recovers cleanly from corrupted localStorage data", async () => {
    storage.setItem("heartdapp.history.hex-daily.v1.1", "{not-json");
    const rangeCalls = setupHexMock(() => 50n);
    vi.mocked(getBlock).mockResolvedValue({ number: 10n } as never);

    const result = await readChainStaking({} as Config, 1);
    expect(rangeCalls).toEqual([[0n, 50n]]);
    expect(result.paidPerShare).toHaveLength(51);
  });
});

describe("Icosa, Hedron HSI, and Maximus/TEAM persisted caches", () => {
  it("persists finalized Icosa past pool payouts, Hedron hsiToken addresses, and claimed lock rewards across reloads", async () => {
    const calls = {
      hsiToken: 0,
      icosaTermDay: 0,
      icosaLastDay: 0,
      claimedCheck: 0,
    };

    vi.mocked(readContract).mockImplementation(async (_c, rawParams) => {
      const params = rawParams as {
        address: Address;
        functionName: string;
        args?: readonly unknown[];
      };
      switch (params.functionName) {
        case "currentDay":
          return 20n;
        case "dailyDataList":
          return [0n, 0n, 0n, 0, 2];
        case "stakeCount":
        case "hsiCount":
          return 0n;
        case "balanceOf":
          return params.address === contractAddress(1, "HEX Stake Instance")
            ? 1n
            : 0n;
        case "tokenOfOwnerByIndex":
          return 77n;
        case "hsiToken":
          calls.hsiToken += 1;
          return HSI_ADDR;
        case "stakeDataFetch":
          return {
            stakeId: 11,
            stakedHearts: 100n * HEX,
            stakeShares: TSHARE,
            lockedDay: 10,
            stakedDays: 100,
            unlockedDay: 0,
            isAutoStake: false,
          };
        case "share":
          return [
            {
              stakeId: 11,
              stakeShares: TSHARE,
              lockedDay: 10,
              stakedDays: 100,
            },
            0,
            0,
            0,
            0,
            0,
            0,
            false,
          ];
        case "hdrnStakes":
          // startDay=5, termDay=10 (strictly < lastDay-1=19 -> immediately finalized!)
          return [5n, 10n, 10n ** 18n, true, 0n, 0n, 1_000n, 30];
        case "icsaStakes":
          return [0n, 0n, 0n, false, 0n, 0n, 0n, 0];
        case "hdrnPoolPayout":
          if (params.args?.[0] === 10n) {
            calls.icosaTermDay += 1;
            return 100n;
          }
          calls.icosaLastDay += 1;
          return 250n;
        case "getCurrentPeriod":
          return 3n;
        case "stakes":
          return params.args?.[1] === 1n &&
            params.address === contractAddress(1, "BASE Diamond Hands Club")
            ? [WALLET, 10n * HEX, 1n, 1n, true]
            : [zeroAddress, 0n, 0n, 0n, false];
        case "getClaimableAmount":
          return params.args?.[2] === "HEX"
            ? [5n * HEX, zeroAddress]
            : [0n, zeroAddress];
        case "didUserStakeClaimFromPeriod":
          calls.claimedCheck += 1;
          return true;
        case "addressStakedCodeak":
          return 0n;
        case "addressEndBonusDebt":
          return [0, 0n];
        default:
          throw new Error(`unexpected ${params.functionName}`);
      }
    });

    // Session 1 at block 100.
    vi.mocked(getBlock).mockResolvedValue({ number: 100n } as never);
    const s1 = await readStakes({} as Config, 1, WALLET);
    expect(s1.hsis[0]?.address).toBe(HSI_ADDR);
    expect(s1.icosa[0]?.earnedIcsa).toBe(150n);
    expect(calls).toEqual({
      hsiToken: 1,
      icosaTermDay: 1,
      icosaLastDay: 1,
      claimedCheck: 1,
    });

    // Reload past finality (+65 blocks): icosaTermDay is ALREADY cached (0 calls),
    // while provisional hsiToken and claimedCheck verify once to promote to permanent.
    vi.mocked(getBlock).mockResolvedValue({
      number: 100n + FINALITY_BLOCKS,
    } as never);
    await readStakes({} as Config, 1, WALLET);
    expect(calls).toEqual({
      hsiToken: 2,
      icosaTermDay: 1,
      icosaLastDay: 2,
      claimedCheck: 2,
    });

    // Session 3 (reload): hsiToken, icosaTermDay, and claimedCheck all hit disk cache (0 calls);
    // only live icosaLastDay is still queried.
    vi.mocked(getBlock).mockResolvedValue({ number: 300n } as never);
    const s3 = await readStakes({} as Config, 1, WALLET);
    expect(s3.hsis[0]?.address).toBe(HSI_ADDR);
    expect(s3.icosa[0]?.earnedIcsa).toBe(150n);
    expect(calls).toEqual({
      hsiToken: 2,
      icosaTermDay: 1,
      icosaLastDay: 3,
      claimedCheck: 2,
    });
  });
});

describe("Communis paid bonus persisted cache", () => {
  it("persists non-zero start/end bonus payouts after finality while always re-checking unpaid (0n) stakes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);

    const startCalls: bigint[] = [];
    const endCalls: bigint[] = [];
    vi.mocked(readContract).mockImplementation(async (_c, rawParams) => {
      const params = rawParams as {
        functionName: string;
        args?: readonly unknown[];
      };
      switch (params.functionName) {
        case "globalInfo":
          return [0n, 0n, 100_000n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n];
        case "currentDay":
          return 500n;
        case "addressRestakeEndDebt":
          return [0, 0, 0n];
        case "stakeIdStartBonusPayout": {
          const id = params.args?.[0] as bigint;
          startCalls.push(id);
          // Stake 1 already claimed start bonus; stake 2 has not yet claimed.
          return id === 1n ? 123_456n : 0n;
        }
        case "stakeIdEndBonusPayout": {
          const id = params.args?.[0] as bigint;
          endCalls.push(id);
          return id === 1n ? 999_999n : 0n;
        }
        default:
          throw new Error(`unexpected ${params.functionName}`);
      }
    });

    const stakes: Stake[] = [
      {
        kind: "hex",
        key: "1:hex:1",
        owner: WALLET,
        asset: "HEX",
        chainId: 1,
        earned: [],
        status: "active",
        raw: {
          id: 1,
          index: 0,
          hearts: 1_000n * HEX,
          shares: TSHARE,
          lockedDay: 100,
          stakedDays: 400,
          unlockedDay: 0,
        },
      },
      {
        kind: "hex",
        key: "1:hex:2",
        owner: WALLET,
        asset: "HEX",
        chainId: 1,
        earned: [],
        status: "active",
        raw: {
          id: 2,
          index: 1,
          hearts: 1_000n * HEX,
          shares: TSHARE,
          lockedDay: 100,
          stakedDays: 400,
          unlockedDay: 0,
        },
      },
    ];
    const wallet = { staked: 0n, needed: 0n, bonusDay: 0 };

    // Visit 1: reads both stakes.
    await readCommunisMints({} as Config, WALLET, 1, stakes, wallet);
    expect(startCalls).toEqual([1n, 2n]);
    expect(endCalls).toEqual([1n, 2n]);

    // Visit 2 (past finality): verifies stake 1 once to promote to permanent; still checks unpaid stake 2.
    vi.advanceTimersByTime(FINALITY_MS + 1);
    startCalls.length = 0;
    endCalls.length = 0;
    await readCommunisMints({} as Config, WALLET, 1, stakes, wallet);
    expect(startCalls).toEqual([1n, 2n]);
    expect(endCalls).toEqual([1n, 2n]);

    // Visit 3 (reload): skips paid stake 1 completely; only queries unpaid stake 2!
    startCalls.length = 0;
    endCalls.length = 0;
    await readCommunisMints({} as Config, WALLET, 1, stakes, wallet);
    expect(startCalls).toEqual([2n]);
    expect(endCalls).toEqual([2n]);
  });
});

describe("Bridge diff history, settled transfers, and finalized receipts cache", () => {
  const deliver = (recipient: Address) =>
    encodeFunctionData({
      abi: parseAbi([
        "function handleBridgedTokens(address token, address recipient, uint256 value)",
      ]),
      functionName: "handleBridgedTokens",
      args: [TOKEN, recipient, 5n],
    });

  const omniMessage = (from: ChainId, id: Hash): Hex =>
    concat([
      id,
      BRIDGE[from].tokens,
      BRIDGE[from === 1 ? 369 : 1].tokens,
      numberToHex(2_000_000, { size: 4 }),
      from === 1 ? "0x0102" : "0x0201",
      "0x00",
      from === 1 ? "0x010171" : "0x017101",
      deliver(OTHER),
    ]);

  const rawTransfer = (index: number, ts: number) => {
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
      encodedData: omniMessage(369, id),
    };
  };

  it("diff-fetches bridge subgraph history with timestamp_gte overlap and merges deduplicated results", async () => {
    const item1 = rawTransfer(1, 10_000);
    const item2 = rawTransfer(2, 12_000);
    const item3 = rawTransfer(3, 15_000);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { sent: [item2, item1] } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { sent: [item3, item2] } }),
      });
    vi.stubGlobal("fetch", fetchMock);

    // Cold load: full query (no timestamp_gte).
    const first = await readBridgeHistory(WALLET, 369);
    expect(first).toHaveLength(2);
    const firstBody = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body),
    ) as { query: string; variables: Record<string, string> };
    expect(firstBody.query).not.toContain("timestamp_gte");

    // Second load: diff query starting at highWaterSec - 900 (12000 - 900 = 11100).
    const second = await readBridgeHistory(WALLET, 369);
    expect(second).toHaveLength(3);
    expect(second.map((t) => t.sentAt)).toEqual([
      15_000_000, 12_000_000, 10_000_000,
    ]);
    const secondBody = JSON.parse(
      String(fetchMock.mock.calls[1]?.[1]?.body),
    ) as { query: string; variables: Record<string, string> };
    expect(secondBody.query).toContain("timestamp_gte");
    expect(secondBody.variables.after).toBe("11100");
  });

  it("skips multicalling persisted settled transfers in readSettled after finality", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);

    const id1 = `0x${"11".repeat(32)}` as Hash;
    const id2 = `0x${"22".repeat(32)}` as Hash;
    const t1 = {
      key: id1,
      hash: id1,
      from: 1 as const,
      symbol: "DAI",
      arrives: "DAI",
      amount: 1,
      sentAt: 1_000,
      message: { id: id1, data: omniMessage(1, id1) },
    };
    const t2 = {
      key: id2,
      hash: id2,
      from: 1 as const,
      symbol: "DAI",
      arrives: "DAI",
      amount: 2,
      sentAt: 2_000,
      message: { id: id2, data: omniMessage(1, id2) },
    };

    vi.mocked(multicall).mockResolvedValue([true, false] as never);

    // Visit 1: queries both [t1, t2]; t1 arrived, t2 still open.
    const r1 = await readSettled({} as Config, 1, [t1, t2]);
    expect(r1.get(id1)).toBe("arrived");
    expect(r1.has(id2)).toBe(false);
    expect(multicall).toHaveBeenCalledTimes(1);

    // Visit 2 (past finality): verifies provisional t1 once + checks open t2.
    vi.advanceTimersByTime(FINALITY_MS + 1);
    vi.mocked(multicall).mockClear();
    vi.mocked(multicall).mockResolvedValue([true, false] as never);
    await readSettled({} as Config, 1, [t1, t2]);
    expect(multicall).toHaveBeenCalledTimes(1);

    // Visit 3 (reload): t1 is permanently cached, so only t2 is multicall'd!
    vi.mocked(multicall).mockClear();
    vi.mocked(multicall).mockResolvedValue([false] as never);
    const r3 = await readSettled({} as Config, 1, [t1, t2]);
    expect(r3.get(id1)).toBe("arrived");
    expect(multicall).toHaveBeenCalledTimes(1);
    const callArg = vi.mocked(multicall).mock.calls[0]?.[1] as {
      contracts: unknown[];
    };
    expect(callArg.contracts).toHaveLength(1);

    // If only settled t1 is passed: 0 RPC calls!
    vi.mocked(multicall).mockClear();
    const r4 = await readSettled({} as Config, 1, [t1]);
    expect(r4.get(id1)).toBe("arrived");
    expect(multicall).not.toHaveBeenCalled();
  });

  it("persists finalized bridge receipts so reload skips getTransactionReceipt", async () => {
    const id = `0x${"44".repeat(32)}` as Hash;
    const txHash = `0x${"55".repeat(32)}` as Hash;
    const data = omniMessage(369, id);
    const transfer = {
      key: txHash,
      hash: txHash,
      from: 369 as const,
      symbol: "DAI",
      arrives: "DAI",
      amount: 1,
      sentAt: 1_000,
      message: { id, data },
    };
    const topics = encodeEventTopics({
      abi: bridgeAbis.homeAmb,
      eventName: "UserRequestForSignature",
      args: { messageId: id },
    });
    vi.mocked(getTransactionReceipt).mockResolvedValue({
      status: "success",
      blockNumber: 1_000n,
      logs: [
        {
          address: BRIDGE[369].messages,
          topics,
          data: concat([
            numberToHex(32, { size: 32 }),
            numberToHex((data.length - 2) / 2, { size: 32 }),
            data,
          ]),
        },
      ],
    } as never);
    // Enough signatures -> finalized & ready to claim.
    vi.mocked(multicall)
      .mockResolvedValueOnce([(1n << 255n) | 5n, 5n, false] as never)
      .mockResolvedValueOnce([false, false] as never);
    vi.mocked(getBlockNumber).mockResolvedValue(2_000n as never);

    const status1 = await readBridgeStatus({} as Config, transfer);
    expect(status1).toEqual({ stage: "ready" });
    expect(getTransactionReceipt).toHaveBeenCalledTimes(1);

    // Reload (fresh Config): reads verified message from localStorage -> 0 getTransactionReceipt calls!
    vi.mocked(getTransactionReceipt).mockClear();
    vi.mocked(multicall)
      .mockResolvedValueOnce([(1n << 255n) | 5n, 5n, false] as never)
      .mockResolvedValueOnce([false, false] as never);
    const status2 = await readBridgeStatus({} as Config, transfer);
    expect(status2).toEqual({ stage: "ready" });
    expect(getTransactionReceipt).not.toHaveBeenCalled();
  });
});
