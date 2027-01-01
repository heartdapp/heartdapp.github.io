import { useQueries, useQuery } from "@tanstack/react-query";
import {
  type Config,
  getConnection,
  readContract,
  simulateContract,
  writeContract,
} from "@wagmi/core";
import { getAddress, zeroAddress } from "viem";
import { describe, expect, it, vi } from "vitest";
import { useConfig, useReadContracts } from "wagmi";
import {
  callOf,
  endQuote,
  endResult,
  hsiActions,
  isFree,
  isHexStake,
  newTShares,
  renewal,
  type StakeAction,
  salePrice,
  sendAction,
  takerOf,
} from "../src/lib/stake-actions";
import {
  chainStakingQuery,
  msUntilUtcMidnight,
  stakesQuery,
  useCommunisMints,
  useHexToday,
  useLoan,
  useMintable,
  useStakeAttachments,
  useSupply,
  useSupplyQuery,
} from "../src/lib/stake-query";
import {
  type AccountStakes,
  type ChainStaking,
  HEDRON_FIRST_DAY,
  type HexGlobals,
  type HexStake,
  type HsiStake,
  type IcosaStake,
  type LockedStake,
  listStakes,
  type Stake,
} from "../src/lib/stakes";
import { createMockConfig } from "../src/mock/config";

vi.mock("@wagmi/core", () => ({
  getBlock: vi.fn(),
  getConnection: vi.fn(),
  readContract: vi.fn(),
  simulateContract: vi.fn(),
  switchChain: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  writeContract: vi.fn(),
}));

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQuery: vi.fn((options) => options),
    useQueries: vi.fn(({ queries }) => queries),
  };
});

vi.mock("wagmi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("wagmi")>();
  return {
    ...actual,
    useConfig: vi.fn(),
    useReadContracts: vi.fn(),
  };
});

const HEX = 100_000_000n;
const TSHARE = 1_000_000_000_000n;
const HSI = `0x${"1".repeat(40)}` as const;
const OWNER = `0x${"2".repeat(40)}` as const;

const stake = (changes: Partial<HexStake> = {}): HexStake => ({
  id: 7,
  index: 2,
  hearts: 1000n * HEX,
  shares: TSHARE,
  lockedDay: 10,
  stakedDays: 400,
  unlockedDay: 0,
  ...changes,
});
/** Every day pays 1 HEX per T-share. */
const on = (hexDay: number) => ({
  hexDay,
  paidPerShare: Array.from({ length: hexDay + 1 }, (_, day) => day / 1e4),
});

describe("ending a HEX stake", () => {
  it("returns everything until it locks", () => {
    expect(endResult(stake(), on(9))).toMatchObject({
      penalty: 0,
      returned: 1000,
    });
  });

  it("costs half the term's days on the first day, before it has earned anything", () => {
    const { earned, penalty, returned } = endResult(stake(), on(10));
    expect(earned).toBe(0);
    expect(penalty).toBeCloseTo(200);
    expect(returned).toBeCloseTo(800);
  });

  it("costs more than it earned in the first half", () => {
    const { earned, penalty, returned } = endResult(stake(), on(110));
    expect(earned).toBeCloseTo(100);
    expect(penalty).toBeCloseTo(200);
    expect(returned).toBeCloseTo(900);
  });

  it("keeps what it earned after the first half", () => {
    const { earned, penalty, returned, early } = endResult(stake(), on(310));
    expect(earned).toBeCloseTo(300);
    expect(penalty).toBeCloseTo(200);
    expect(returned).toBeCloseTo(1100);
    expect(early).toBe(true);
  });

  it("costs at least 90 days on a short term", () => {
    expect(endResult(stake({ stakedDays: 100 }), on(60)).penalty).toBeCloseTo(
      90,
    );
  });

  it("never costs more than the stake holds", () => {
    const { penalty, returned } = endResult(stake({ hearts: HEX }), on(11));
    expect(penalty).toBeCloseTo(2);
    expect(returned).toBe(0);
  });

  it("is free at the end of the term, and late after two weeks", () => {
    expect(endResult(stake(), on(410))).toMatchObject({
      penalty: 0,
      early: false,
    });
    const late = endResult(stake(), on(431));
    expect(late.early).toBe(false);
    expect(late.penalty).toBeCloseTo((1400 * 7) / 700);
  });
});

describe("a new HEX stake", () => {
  // At this rate, 1 HEX without a bonus gets a millionth of a T-share.
  const RATE = 10_000_000n;

  it("gets no bonus for one day", () => {
    expect(newTShares(1_000_000n * HEX, 1, RATE)).toBeCloseTo(1, 2);
  });

  it("gets up to three times as many shares for a long term, and 10% more for its size", () => {
    expect(newTShares(HEX, 3641, RATE)).toBeCloseTo(3e-6);
    expect(newTShares(HEX, 5555, RATE)).toBeCloseTo(3e-6);
    expect(newTShares(300_000_000n * HEX, 1, RATE)).toBeCloseTo(330);
  });
});

const DAY = 2_000;
const wallet: AccountStakes = {
  account: zeroAddress,
  chainId: 369,
  hedronDay: DAY - HEDRON_FIRST_DAY,
  hex: [],
  hsis: [],
  icosa: [],
  locked: [],
  rewards: [],
  communis: { staked: 0n, needed: 0n, bonusDay: 0 },
};
const chainAt = (period = 9): ChainStaking => ({
  chainId: 369,
  ...on(DAY),
  pools: { BASE: { supply: 1n, period, reloadEndDay: 0 } },
});
const only = (changes: Partial<AccountStakes>, chain = chainAt()): Stake => {
  const [first] = listStakes([{ ...wallet, ...changes }], chain);
  if (!first) throw new Error("No stake");
  return first;
};
const hsi = (changes: Partial<HsiStake> = {}): HsiStake => ({
  ...stake({ lockedDay: 1_900 }),
  address: HSI,
  mintedDays: 0,
  launchBonus: 0,
  isLoaned: false,
  ...changes,
});
const icosa = (served: number, changes: Partial<IcosaStake> = {}) =>
  only({
    icosa: [
      {
        kind: "icsa",
        amount: 1_000n * 10n ** 9n,
        startDay: wallet.hedronDay - served,
        termDay: wallet.hedronDay - served,
        minDays: 180,
        earnedIcsa: 90n * 10n ** 9n,
        earnedHdrn: 18n * 10n ** 9n,
        ...changes,
      },
    ],
  });
const lock = (changes: Partial<LockedStake> = {}, period = 9) =>
  only(
    {
      locked: [
        {
          id: 7,
          symbol: "BASE",
          pool: "BASE",
          amount: 100n * HEX,
          expiryPeriod: 9,
          ...changes,
        },
      ],
    },
    chainAt(period),
  );

it("only ends or mints for HSIs that Hedron holds as they are", () => {
  const free = [{}, { isLoaned: true }, { tokenId: 9n }].map((changes) => {
    const one = only({ hsis: [hsi(changes)] });
    return isHexStake(one) && isFree(one);
  });
  expect(free).toEqual([true, false, false]);
});

describe("what ending a stake pays", () => {
  const paid = (one: Stake, part?: number, chain = chainAt()) =>
    endQuote(one, chain, part).returned.map(({ symbol, amount }) => [
      symbol,
      Math.round(amount * 1e6) / 1e6,
    ]);

  it("keeps the served part of an Icosa stake and its earnings", () => {
    expect(paid(icosa(90))).toEqual([
      ["ICSA", (1_000 + 90) / 2],
      ["HDRN", 9],
    ]);
    expect(endQuote(icosa(90), chainAt())).toMatchObject({ early: true });
    expect(paid(icosa(180))).toEqual([
      ["ICSA", 1_090],
      ["HDRN", 18],
    ]);
  });

  it("keeps nothing of one that was added to today, unless it also started today", () => {
    const today = wallet.hedronDay;
    expect(paid(icosa(90, { termDay: today }))).toEqual([
      ["ICSA", 0],
      ["HDRN", 0],
    ]);
    expect(paid(icosa(0, { earnedIcsa: 0n, earnedHdrn: 0n }))).toEqual([
      ["ICSA", 1_000],
    ]);
  });

  it("costs 20% to leave a pool early, and 3.69% for TEAM", () => {
    expect(paid(lock())).toEqual([["BASE", 80]]);
    expect(paid(lock(), 10)).toEqual([["BASE", 8]]);
    expect(paid(lock({ symbol: "TEAM" }))).toEqual([["TEAM", 96.31]]);
    expect(paid(lock({ expiryPeriod: 7 }))).toEqual([["BASE", 100]]);
  });

  it("gives staked COM back whole, or as much as was asked for", () => {
    const com = only({
      communis: { staked: 50n * 10n ** 12n, needed: 0n, bonusDay: 0 },
    });
    expect(paid(com)).toEqual([["COM", 50]]);
    expect(paid(com, 20)).toEqual([["COM", 20]]);
  });
});

it("extends a lock in its last period, and restakes it after", () => {
  const how = (expiryPeriod: number, period: number) =>
    renewal(lock({ expiryPeriod }, period), chainAt(period));
  expect(how(11, 9)).toBeUndefined();
  expect(how(9, 9)).toBe("extend");
  expect(how(9, 10)).toBe("restake");
  expect(how(9, 11)).toBe("restake");
});

describe("the contract each action calls", () => {
  const called = (action: StakeAction) => {
    const { functionName, args, takes } = callOf(action, OWNER);
    return [functionName, args, takes && "amount" in takes && takes.amount];
  };
  const start = (symbol: string, changes = {}) =>
    called({ type: "stake", chainId: 369, symbol, amount: 5n, ...changes });
  const end = (one: Stake, amount?: bigint) =>
    called({ type: "end", chainId: 369, stake: one, amount });

  it("starts each kind of stake", () => {
    expect(start("HEX", { days: 90 })).toEqual([
      "stakeStart",
      [5n, 90n],
      undefined,
    ]);
    expect(start("HEX", { days: 90, hsi: true })).toEqual([
      "hexStakeStart",
      [5n, 90n],
      5n,
    ]);
    expect(start("HDRN")).toEqual(["hdrnStakeStart", [5n], 5n]);
    expect(start("HDRN", { adding: true })[0]).toBe("hdrnStakeAddCapital");
    expect(start("ICSA")).toEqual(["icsaStakeStart", [5n], undefined]);
    expect(start("ICSA", { adding: true })[0]).toBe("icsaStakeAddCapital");
    expect(start("DECI")).toEqual(["joinClub", [5n], 5n]);
    expect(start("TEAM")).toEqual(["stakeTeam", [5n], undefined]);
  });

  it("refuses to start what has no stake", () => {
    for (const symbol of ["MAXI", "COM", "eHEX", "pHDRN"])
      expect(() => start(symbol)).toThrow();
  });

  it("asks for an allowance exactly when the screen says so", () => {
    for (const symbol of ["HEX", "HDRN", "ICSA", "DECI", "TRIO", "TEAM"])
      for (const isHsi of [false, true]) {
        const action = {
          type: "stake",
          chainId: 369,
          symbol,
          amount: 5n,
          days: 1,
          hsi: isHsi,
        } as const;
        expect(!!takerOf(action), symbol).toBe(!!callOf(action, OWNER).takes);
      }
  });

  it("ends each kind of stake", () => {
    expect(end(only({ hex: [stake()] }))).toEqual([
      "stakeEnd",
      [2n, 7],
      undefined,
    ]);
    expect(end(only({ hsis: [hsi()] }))[0]).toBe("hexStakeEnd");
    expect(end(icosa(1))[0]).toBe("icsaStakeEnd");
    expect(end(icosa(1, { kind: "hdrn" }))[0]).toBe("hdrnStakeEnd");
    expect(end(icosa(1, { kind: "nft", tokenId: 4n }))).toEqual([
      "nftStakeEnd",
      [4n],
      undefined,
    ]);
    expect(end(lock())).toEqual([
      "earlyEndStakeToken",
      [7n, 100n * HEX],
      undefined,
    ]);
    expect(end(lock({ expiryPeriod: 7 }), 3n)).toEqual([
      "endCompletedStake",
      [7n, 3n],
      undefined,
    ]);
    expect(end(lock({ symbol: "TEAM" }))[0]).toBe("earlyEndStakeTeam");
  });

  it("names the wallet itself for Communis's referral", () => {
    const one = only({ hex: [stake()] });
    if (!isHexStake(one)) throw new Error("Not HEX");
    const mint = (bonus: "start" | "end") =>
      called({
        type: "communis",
        chainId: 369,
        stake: one,
        mint: { bonus, restake: false, amount: 9n, staking: 0n },
        staking: 4n,
      }).slice(0, 2);
    expect(mint("start")).toEqual([
      "mintStartBonus",
      [2n, 7n, false, OWNER, 4n],
    ]);
    expect(mint("end")).toEqual(["mintEndBonus", [2n, 7n, OWNER, 4n]]);
  });
});

describe("sending an action", () => {
  // Only the mock chains can be sent to.
  const noop = async () => null;
  const demo = createMockConfig(OWNER, {
    1: noop,
    369: noop,
  }) as unknown as Config;
  const mocked = (result: unknown) => {
    vi.mocked(getConnection).mockReturnValue({
      chainId: 369,
      address: OWNER,
      status: "connected",
    } as never);
    vi.mocked(simulateContract)
      .mockReset()
      .mockResolvedValue({
        request: {},
        result,
      } as never);
    vi.mocked(writeContract).mockReset().mockResolvedValue("0x1");
  };
  const mintHedron = () => {
    const one = only({ hex: [stake()] });
    if (!isHexStake(one)) throw new Error("Not HEX");
    return sendAction(demo, OWNER, {
      type: "hedron",
      chainId: 369,
      stake: one,
    });
  };

  it("asks the wallet to mint what there is", async () => {
    mocked(5n);
    await expect(mintHedron()).resolves.toBe("0x1");
  });

  it("never asks the wallet to pay for minting nothing", async () => {
    mocked(0n);
    await expect(mintHedron()).rejects.toThrow();
    expect(writeContract).not.toHaveBeenCalled();
  });

  it("allows a contract no more than it takes, and only when it has to", async () => {
    const join = { type: "stake", chainId: 369, symbol: "DECI", amount: 5n };
    const steps: string[] = [];
    const run = () =>
      sendAction(demo, OWNER, join as StakeAction, (step) => steps.push(step));
    mocked(true);
    vi.mocked(readContract).mockReset().mockResolvedValue(5n);
    await run();
    expect(steps).toEqual(["send"]);
    expect(writeContract).toHaveBeenCalledTimes(1);

    steps.length = 0;
    mocked(true);
    vi.mocked(readContract)
      .mockReset()
      .mockResolvedValueOnce(5n) // pre-allow balanceOf
      .mockResolvedValueOnce(4n) // initial allowance < 5n
      .mockResolvedValue(5n); // post-approve allowance
    await run();
    expect(steps).toEqual(["allow", "allowing", "send"]);
    expect(vi.mocked(simulateContract).mock.calls[0]?.[1]).toMatchObject({
      functionName: "approve",
      args: [callOf(join as StakeAction, OWNER).address, 5n],
    });
  });

  it("rejects chain mismatches, non-active accounts, mid-allow account switches, and AbortSignal (M30, M09)", async () => {
    const one = only({ hex: [stake()] });
    if (!isHexStake(one)) throw new Error("Not HEX");
    mocked(5n);

    // Chain mismatch rejected in both callOf and sendAction.
    expect(() =>
      callOf({ type: "hedron", chainId: 1, stake: one }, OWNER),
    ).toThrow("another chain");
    await expect(
      sendAction(demo, OWNER, { type: "hedron", chainId: 1, stake: one }),
    ).rejects.toThrow("another chain");

    // Wrong connected account rejected at start.
    const other = `0x${"3".repeat(40)}` as const;
    vi.mocked(getConnection).mockReturnValue({
      chainId: 369,
      address: other,
      status: "connected",
    } as never);
    await expect(mintHedron()).rejects.toThrow("Wallet account changed");
    expect(writeContract).not.toHaveBeenCalled();

    // Account switches during allow() -> aborts before step 2 writeContract.
    const join = {
      type: "stake",
      chainId: 369,
      symbol: "DECI",
      amount: 5n,
    } as const;
    mocked(true);
    vi.mocked(readContract)
      .mockReset()
      .mockResolvedValueOnce(5n) // pre-allow balanceOf
      .mockResolvedValueOnce(0n) // initial allowance
      .mockImplementationOnce(async () => {
        // User switched wallet account while approve was confirming.
        vi.mocked(getConnection).mockReturnValue({
          chainId: 369,
          address: other,
          status: "connected",
        } as never);
        return 5n;
      });
    await expect(sendAction(demo, OWNER, join)).rejects.toThrow(
      "Wallet account changed",
    );
    // Only step 1 approve was written, never step 2 joinClub.
    expect(writeContract).toHaveBeenCalledTimes(1);

    // AbortSignal aborts before starting and after allow() before step 2.
    mocked(true);
    const alreadyAborted = new AbortController();
    alreadyAborted.abort(new Error("cancelled"));
    await expect(
      sendAction(demo, OWNER, join, () => {}, alreadyAborted.signal),
    ).rejects.toThrow("cancelled");
    expect(writeContract).not.toHaveBeenCalled();

    const midFlight = new AbortController();
    vi.mocked(readContract)
      .mockReset()
      .mockResolvedValueOnce(5n)
      .mockResolvedValueOnce(0n)
      .mockImplementationOnce(async () => {
        midFlight.abort(new Error("drawer closed"));
        return 5n;
      });
    await expect(
      sendAction(demo, OWNER, join, () => {}, midFlight.signal),
    ).rejects.toThrow("drawer closed");
    expect(writeContract).toHaveBeenCalledTimes(1);
  });

  it("validates callOf inputs and blocks dust/insufficient-balance actions BEFORE allow() (M33)", async () => {
    expect(() =>
      callOf(
        { type: "stake", chainId: 369, symbol: "HEX", amount: 0n, days: 10 },
        OWNER,
      ),
    ).toThrow();
    expect(() =>
      callOf(
        { type: "stake", chainId: 369, symbol: "HEX", amount: 5n, days: 0 },
        OWNER,
      ),
    ).toThrow();
    expect(() =>
      callOf(
        { type: "stake", chainId: 369, symbol: "HEX", amount: 5n, days: 5556 },
        OWNER,
      ),
    ).toThrow();
    expect(() =>
      callOf(
        { type: "stake", chainId: 369, symbol: "HEX", amount: 5n, days: 36.5 },
        OWNER,
      ),
    ).toThrow();
    expect(() =>
      callOf({ type: "wrap", chainId: 369, amount: 0n }, OWNER),
    ).toThrow();

    // Insufficient balance rejected before allow().
    mocked(true);
    vi.mocked(readContract).mockReset().mockResolvedValueOnce(4n);
    await expect(
      sendAction(demo, OWNER, {
        type: "stake",
        chainId: 369,
        symbol: "DECI",
        amount: 5n,
      }),
    ).rejects.toThrow("Insufficient token balance");
    expect(simulateContract).not.toHaveBeenCalled();
    expect(writeContract).not.toHaveBeenCalled();

    // Dust 1n HEX HSI stake (0 shares at shareRate=500_000n) rejected before allow().
    mocked(true);
    vi.mocked(readContract)
      .mockReset()
      .mockResolvedValueOnce(100n) // balanceOf
      .mockResolvedValueOnce([
        0n,
        0n,
        500_000n,
        0n,
        0n,
        0n,
        0n,
        0n,
        0n,
        0n,
        0n,
        0n,
        0n,
      ]); // globalInfo
    await expect(
      sendAction(demo, OWNER, {
        type: "stake",
        chainId: 369,
        symbol: "HEX",
        amount: 1n,
        days: 1,
        hsi: true,
      }),
    ).rejects.toThrow("too small");
    expect(writeContract).not.toHaveBeenCalled();

    // Dust 1n HDRN stake (< 1_000_000n) rejected before allow().
    mocked(true);
    vi.mocked(readContract)
      .mockReset()
      .mockResolvedValueOnce(10n ** 12n);
    await expect(
      sendAction(demo, OWNER, {
        type: "stake",
        chainId: 369,
        symbol: "HDRN",
        amount: 1n,
      }),
    ).rejects.toThrow("too small");
    expect(writeContract).not.toHaveBeenCalled();

    // HSI NFT sell when wallet no longer owns NFT rejected before allow().
    const nft = only({ hsis: [hsi({ tokenId: 9n })] });
    if (!isHexStake(nft)) throw new Error("Not HSI");
    mocked(true);
    vi.mocked(readContract)
      .mockReset()
      .mockResolvedValueOnce(`0x${"9".repeat(40)}`);
    await expect(
      sendAction(demo, OWNER, { type: "sell", chainId: 369, stake: nft }),
    ).rejects.toThrow("does not own");
    expect(writeContract).not.toHaveBeenCalled();
  });

  it("refuses stale post-midnight penalty-free ends in sendAction (M27)", async () => {
    // Pending HEX stake whose lockedDay has now arrived on-chain.
    const pendingHex = only({ hex: [stake({ lockedDay: DAY + 1 })] });
    mocked(true);
    vi.mocked(readContract)
      .mockReset()
      .mockResolvedValueOnce(BigInt(DAY + 1));
    await expect(
      sendAction(demo, OWNER, { type: "end", chainId: 369, stake: pendingHex }),
    ).rejects.toThrow("locked after midnight");
    expect(writeContract).not.toHaveBeenCalled();

    // Same-day cancellable Icosa stake after midnight crossed on-chain.
    const sameDayIcosa = icosa(0, { earnedIcsa: 0n, earnedHdrn: 0n });
    mocked(true);
    vi.mocked(readContract)
      .mockReset()
      .mockResolvedValueOnce(BigInt(wallet.hedronDay + 1));
    await expect(
      sendAction(demo, OWNER, {
        type: "end",
        chainId: 369,
        stake: sameDayIcosa,
      }),
    ).rejects.toThrow("day changed after midnight");
    expect(writeContract).not.toHaveBeenCalled();

    // Active lock whose pool period already ended on-chain (would wrongly call earlyEnd).
    const activeLock = lock({ expiryPeriod: 9 }, 9);
    mocked(true);
    vi.mocked(readContract).mockReset().mockResolvedValueOnce(10n);
    await expect(
      sendAction(demo, OWNER, { type: "end", chainId: 369, stake: activeLock }),
    ).rejects.toThrow("already completed");
    expect(writeContract).not.toHaveBeenCalled();
  });
});

describe("endResult, endQuote, renewal, and hsiActions invariant regressions (M27, M28, M35, M38, G1-1, G1-4)", () => {
  it("divides by stored paidDays instead of servedDays before dailyDataUpdate (M28)", () => {
    // hexDay = 100, lastPaid = 99 (day 99 is unstored after 00:00 UTC).
    const unstoredChain = {
      hexDay: 100,
      paidPerShare: Array.from({ length: 100 }, (_, d) => d / 1e4),
    };
    // lockedDay = 99 -> servedDays = 1, paidDays = 0: must NOT quote 0% penalty!
    const day1 = endResult(
      stake({ lockedDay: 99, stakedDays: 200 }),
      unstoredChain,
    );
    expect(day1.penalty).toBeCloseTo(100);
    expect(day1.returned).toBeCloseTo(900);

    // lockedDay = 98 -> servedDays = 2, paidDays = 1: must divide earned (1 HEX) by paidDays=1 (NOT servedDays=2)!
    const day2 = endResult(
      stake({ lockedDay: 98, stakedDays: 200 }),
      unstoredChain,
    );
    expect(day2.earned).toBeCloseTo(1);
    expect(day2.penalty).toBeCloseTo(100);

    // penaltyDays <= servedDays where lockedDay + penaltyDays > lastPaid adds estimated unstored day(s).
    const pastHalf = endResult(
      stake({ lockedDay: 10, stakedDays: 180 }),
      unstoredChain,
    );
    // lockedDay=10, penaltyDays=90 -> penaltyEnd=100, lastPaid=99 -> 89 stored + 1 estimated = 90 HEX.
    expect(pastHalf.penalty).toBeCloseTo(90);
  });

  it("uses HEX _estimatePayoutRewardsDay from live hexGlobals on day 0 and guards short paidPerShare (G1-1)", () => {
    const globals: HexGlobals = {
      lockedHeartsTotal: 61_849_485_915_946_796_354n,
      nextStakeSharesTotal: 954_545_454_119_688n,
      stakePenaltyTotal: 87_019_053_560_231n,
      stakeSharesTotal: 40_721_428_037_627_605_233n,
      totalSupply: 5_987_684_013_139_996_340n,
      storedDays: 2586,
    };
    const testStake = stake({
      hearts: 7_500_000_000_000n,
      shares: 2_472_200_949_642n,
      lockedDay: 2586,
      stakedDays: 1111,
    });
    // storedDays === hexDay: includes live stakePenaltyTotal spike over stakeSharesTotal.
    const withSpike = endResult(testStake, {
      hexDay: 2586,
      paidPerShare: [0], // also verifies paidPerShare.length < 2 never produces NaN
      hexGlobals: globals,
    });
    const withoutSpike = endResult(testStake, {
      hexDay: 2586,
      paidPerShare: [0],
      hexGlobals: { ...globals, stakePenaltyTotal: 0n },
    });
    expect(withSpike.penalty).toBeGreaterThan(withoutSpike.penalty);
    // Matches exact HEX _estimatePayoutRewardsDay integer arithmetic to the last heart.
    const expectedDayPayout =
      ((globals.totalSupply + globals.lockedHeartsTotal) * 10_000n) /
        100_448_995n +
      globals.stakePenaltyTotal;
    const expectedPenalty =
      (Number(
        (expectedDayPayout * testStake.shares) / globals.stakeSharesTotal,
      ) /
        1e8) *
      556;
    expect(withSpike.penalty).toBeCloseTo(expectedPenalty, 8);

    // storedDays < hexDay: _dailyDataUpdateAuto flushes storedDays, zeroing penalty and folding nextStakeSharesTotal.
    const beforeAuto = endResult(testStake, {
      hexDay: 2586,
      paidPerShare: [0],
      hexGlobals: { ...globals, storedDays: 2585 },
    });
    expect(beforeAuto.penalty).toBeLessThan(withoutSpike.penalty);
  });

  it("clamps Icosa kept in [0,1], uses fresh hedronDay and poolPeriod, and guards zero denominators (M27, M35)", () => {
    // Stale chain.hexDay (behind wallet.hedronDay by 1 day after 00:00 UTC) must not produce >100% penalty.
    const freshStart = icosa(0, { earnedIcsa: 0n, earnedHdrn: 0n });
    const staleChain = { ...chainAt(), hexDay: DAY - 1 };
    const q = endQuote(freshStart, staleChain);
    expect(q.penalty).toEqual([]);
    expect(q.returned).toEqual([{ symbol: "ICSA", amount: 1_000 }]);

    // Even if termDay > today somehow, kept clamps to >= 0 (never >100% penalty).
    const futureTerm = {
      ...icosa(10, { termDay: wallet.hedronDay + 5 }),
      hedronDay: undefined,
    };
    const clamped = endQuote(futureTerm, chainAt());
    expect(
      clamped.penalty.find(({ symbol }) => symbol === "ICSA")?.amount,
    ).toBeCloseTo(1_090);

    // minDays === 0 guard in endQuote.
    const zeroMin = icosa(1, { minDays: 0 });
    expect(endQuote(zeroMin, chainAt()).penalty).toEqual([]);

    // Fresh stake.poolPeriod overrides stale chain.pools[pool].period in renewal().
    const refreshedLock = { ...lock({ expiryPeriod: 9 }, 9), poolPeriod: 10 };
    expect(renewal(refreshedLock, chainAt(9))).toBe("restake");

    // Zero-denominator guards in salePrice and newTShares.
    expect(salePrice(hsi(), 0n)).toBe(0);
    expect(salePrice(hsi(), 9n)).toBe(0);
    expect(newTShares(HEX, 10, 0n)).toBe(0);
    expect(newTShares(0n, 10, 100_000n)).toBe(0);
  });

  it("omits pay when no 30-day installment remains (M38) and omits borrow on matured HSIs (G1-4)", () => {
    const partialLoan = only({
      hsis: [
        hsi({
          isLoaned: true,
          loan: { startDay: 1_000, loanedDays: 40, payments: 0 },
        }),
      ],
    });
    expect(hsiActions(partialLoan)).toEqual(["pay", "repay"]);

    const finalLoan = only({
      hsis: [
        hsi({
          isLoaned: true,
          loan: { startDay: 1_000, loanedDays: 40, payments: 1 },
        }),
      ],
    });
    expect(hsiActions(finalLoan)).toEqual(["repay"]);

    const exactThirty = only({
      hsis: [
        hsi({
          isLoaned: true,
          loan: { startDay: 1_000, loanedDays: 30, payments: 0 },
        }),
      ],
    });
    expect(hsiActions(exactThirty)).toEqual(["repay"]);

    // Matured HSI (status === "ended") must not offer "borrow".
    const endedHsi = only({
      hsis: [hsi({ lockedDay: 1_000, stakedDays: 500, mintedDays: 200 })],
    });
    expect(endedHsi.status).toBe("ended");
    expect(hsiActions(endedHsi)).toEqual(["tokenize"]);

    // Active and pending HSIs with unpaid days still offer "borrow".
    const activeHsi = only({
      hsis: [hsi({ lockedDay: 1_900, stakedDays: 500, mintedDays: 50 })],
    });
    expect(hsiActions(activeHsi)).toEqual(["tokenize", "borrow"]);
  });
});

describe("stake-query invariants (M27, M32, M36, M45, M46a, M57, G1-5)", () => {
  const cfg = {} as Config;

  it("tightens chainStakingQuery around UTC midnight and normalizes stakesQuery accounts (M27, M57)", () => {
    const q = chainStakingQuery(cfg, 1);
    expect(q.staleTime).toBe(60_000);
    expect(q.refetchOnWindowFocus).toBe(true);
    expect(msUntilUtcMidnight(Date.UTC(2026, 0, 1, 23, 59, 50))).toBe(10_000);
    expect(msUntilUtcMidnight(Date.UTC(2026, 0, 1, 0, 0, 0))).toBe(86_400_000);

    const lower = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as const;
    expect(stakesQuery(cfg, 1, lower).queryKey).toEqual([
      "stakes",
      1,
      getAddress(lower),
    ]);
  });

  it("makes useSupply safe on ETH/PLS and sums ICSA totalSupply + icsaStakedSupply (M32, M46a, G1-5)", () => {
    const refetch = vi.fn();
    vi.mocked(useReadContracts)
      .mockReset()
      .mockReturnValue({
        data: undefined,
        isError: false,
        refetch,
      } as never);

    // Must not throw on native ETH/PLS.
    expect(() => useSupply(1, "ETH")).not.toThrow();
    expect(() => useSupply(369, "PLS")).not.toThrow();
    expect(vi.mocked(useReadContracts).mock.calls[0]?.[0]).toMatchObject({
      contracts: undefined,
      query: { enabled: false },
    });

    // ICSA queries both totalSupply and icsaStakedSupply and sums them.
    vi.mocked(useReadContracts)
      .mockReset()
      .mockReturnValue({
        data: [80n, 40n],
        isError: false,
        refetch,
      } as never);
    const icsa = useSupplyQuery(1, "ICSA");
    expect(icsa.data).toBe(120n);
    expect(icsa.isError).toBe(false);
    expect(icsa.refetch).toBe(refetch);
    const call = vi.mocked(useReadContracts).mock.calls[0]?.[0] as {
      contracts?: { functionName: string }[];
    };
    expect(call.contracts?.map((c) => c.functionName)).toEqual([
      "totalSupply",
      "icsaStakedSupply",
    ]);

    // useHexToday returns isError and refetch alongside shareRate/today.
    vi.mocked(useReadContracts)
      .mockReset()
      .mockReturnValue({
        data: [[0n, 0n, 500_000n], 2585n],
        isError: true,
        refetch,
      } as never);
    expect(useHexToday(1, true)).toEqual({
      shareRate: 500_000n,
      today: 2585,
      isError: true,
      refetch,
    });
  });

  it("scopes useCommunisMints to native HEX chains, throws on required chain error, and includes reactive keys (M36, M45)", async () => {
    const mockQueries = useQueries as unknown as ReturnType<typeof vi.fn>;
    vi.mocked(useConfig).mockReturnValue(cfg);
    mockQueries
      .mockReset()
      .mockImplementation(({ queries }: { queries: readonly unknown[] }) =>
        queries.map(() => ({ data: undefined, isError: false })),
      );
    vi.mocked(useQuery)
      .mockReset()
      .mockImplementation((opts) => opts as never);

    // Non-HEX stake (HSI): creates ZERO stakesQuery subscriptions and immediately returns empty Map.
    const hsiOwn = { stake: only({ hsis: [hsi()] }), chain: chainAt() };
    const nonHex = useCommunisMints(OWNER, [hsiOwn]) as unknown as {
      enabled: boolean;
      queryFn: () => Promise<Map<string, unknown>>;
    };
    const firstCall = mockQueries.mock.calls[0]?.[0] as
      | { queries: unknown[] }
      | undefined;
    expect(firstCall?.queries).toHaveLength(0);
    expect(nonHex.enabled).toBe(true);
    expect(await nonHex.queryFn()).toEqual(new Map());

    // Single-chain PulseChain HEX stake: only subscribes to PulseChain (369), never Ethereum (1).
    const hexOwn = { stake: only({ hex: [stake()] }), chain: chainAt() };
    mockQueries
      .mockReset()
      .mockImplementation(({ queries }: { queries: readonly unknown[] }) =>
        queries.map(() => ({
          data: undefined,
          isError: true,
          error: new Error("PulseChain RPC failed"),
        })),
      );
    const failed = useCommunisMints(OWNER, [hexOwn]) as unknown as {
      enabled: boolean;
      queryKey: unknown[];
      queryFn: () => Promise<Map<string, unknown>>;
    };
    const subCall = mockQueries.mock.calls[0]?.[0] as
      | { queries: { queryKey: unknown[] }[] }
      | undefined;
    const subQueries = subCall?.queries ?? [];
    expect(subQueries).toHaveLength(1);
    expect(subQueries[0]?.queryKey[1]).toBe(369);
    // Required chain errored -> queryFn throws rather than silently returning empty Map.
    await expect(failed.queryFn()).rejects.toThrow("PulseChain RPC failed");

    // Reactive queryKey includes communis.staked, communis.needed, and hexDay.
    mockQueries
      .mockReset()
      .mockImplementation(({ queries }: { queries: readonly unknown[] }) =>
        queries.map(() => ({
          data: {
            chainId: 369,
            communis: { staked: 100n, needed: 50n, bonusDay: 2010 },
          },
          isError: false,
        })),
      );
    const active = useCommunisMints(OWNER, [hexOwn]) as unknown as {
      queryKey: unknown[];
    };
    expect(JSON.stringify(active.queryKey)).toContain("100:50:2010");
    expect(JSON.stringify(active.queryKey)).toContain(String(DAY));
  });

  it("includes reactive deps in useMintable and useLoan and isolates per-stake errors in useMintable (M36, M46a)", async () => {
    vi.mocked(useConfig).mockReturnValue(cfg);
    vi.mocked(useQuery)
      .mockReset()
      .mockImplementation((opts) => opts as never);

    const s1 = only({ hex: [stake({ id: 1, index: 0 })] });
    const s2 = only({ hex: [stake({ id: 2, index: 1 })] });
    const mintQ = useMintable(OWNER, [
      { stake: s1, chain: chainAt() },
      { stake: s2, chain: chainAt() },
    ]) as unknown as {
      queryKey: unknown[];
      refetchOnWindowFocus: boolean;
      queryFn: () => Promise<Map<string, number>>;
    };
    expect(mintQ.refetchOnWindowFocus).toBe(true);
    expect(JSON.stringify(mintQ.queryKey)).toContain(String(DAY));

    // One stake fails simulateContract while the other succeeds -> partial results preserved.
    vi.mocked(simulateContract)
      .mockReset()
      .mockResolvedValueOnce({ request: {}, result: 5_000_000_000n } as never)
      .mockRejectedValueOnce(new Error("RPC error on s2"));
    const partial = await mintQ.queryFn();
    expect(partial.get(s1.key)).toBe(5);
    expect(partial.has(s2.key)).toBe(false);

    // useLoan includes isLoaned, index, payments, hexDay, and hdrnBalance in queryKey.
    const loaned = only({
      hsis: [
        hsi({
          index: 4,
          isLoaned: true,
          loan: { startDay: 1_000, loanedDays: 300, payments: 2 },
        }),
      ],
    });
    if (!isHexStake(loaned)) throw new Error("Not HSI");
    const loanQ = useLoan(OWNER, loaned, "pay", {
      hexDay: DAY,
      hdrnBalance: 999n,
    }) as unknown as { queryKey: unknown[]; refetchOnWindowFocus: boolean };
    expect(loanQ.refetchOnWindowFocus).toBe(true);
    expect(loanQ.queryKey).toEqual([
      "mintable",
      "loan",
      getAddress(OWNER),
      loaned.key,
      "pay",
      true,
      4,
      2,
      DAY,
      "999",
    ]);
  });

  it("reads attached HDRN and COM across native HEX stakes grouped by owner in useStakeAttachments", () => {
    const mockQueries = useQueries as unknown as ReturnType<typeof vi.fn>;
    vi.mocked(useConfig).mockReturnValue(cfg);

    const nativeStake = only({ hex: [stake({ id: 7, index: 0 })] });
    const hsiStake = only({ hsis: [hsi({ id: 8, index: 0 })] });

    // Non-HEX-only list schedules zero queries and returns idle status.
    mockQueries
      .mockReset()
      .mockImplementation(({ queries }: { queries: readonly unknown[] }) =>
        queries.map(() => ({
          data: undefined,
          isPending: false,
          isError: false,
        })),
      );
    const hsiOnly = useStakeAttachments([hsiStake], [chainAt()]);
    expect(hsiOnly.byKey.size).toBe(0);
    expect(hsiOnly.statusFor(OWNER)).toEqual({
      hedronPending: false,
      hedronError: false,
      communisPending: false,
      communisError: false,
    });
    expect(
      mockQueries.mock.calls.every(([arg]) => arg.queries.length === 0),
    ).toBe(true);

    // Native HEX stakes batch per-owner Hedron + Communis queries and expose combined byKey & statusFor.
    let call = 0;
    mockQueries
      .mockReset()
      .mockImplementation(({ queries }: { queries: readonly unknown[] }) => {
        call += 1;
        if (call === 1) {
          return queries.map(() => ({
            data: {
              chainId: 369,
              communis: { staked: 0n, needed: 0n, bonusDay: 0 },
            },
            isPending: false,
            isError: false,
          }));
        }
        if (call === 2) {
          return queries.map(() => ({
            data: new Map([[nativeStake.key, 9_500]]),
            isPending: false,
            isError: false,
          }));
        }
        return queries.map(() => ({
          data: new Map([
            [
              nativeStake.key,
              {
                bonus: "start" as const,
                restake: false,
                amount: 12_000_000_000_000n,
                staking: 0n,
              },
            ],
          ]),
          isPending: false,
          isError: false,
        }));
      });

    const attached = useStakeAttachments([nativeStake, hsiStake], [chainAt()]);
    expect(attached.hedron.get(nativeStake.key)).toBe(9_500);
    expect(attached.communis.get(nativeStake.key)?.amount).toBe(
      12_000_000_000_000n,
    );
    expect(attached.byKey.get(nativeStake.key)).toEqual([
      { symbol: "HDRN", amount: 9_500 },
      { symbol: "COM", amount: 12 },
    ]);
    expect(attached.byKey.has(hsiStake.key)).toBe(false);
    expect(attached.statusFor(OWNER)).toEqual({
      hedronPending: false,
      hedronError: false,
      communisPending: false,
      communisError: false,
    });
    expect(attached.statusFor(undefined)).toEqual({
      hedronPending: false,
      hedronError: false,
      communisPending: false,
      communisError: false,
    });
  });
});
