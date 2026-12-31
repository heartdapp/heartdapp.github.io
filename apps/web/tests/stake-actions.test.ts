import * as abis from "@heartican/contracts/abis";
import {
  type Config,
  getConnection,
  readContract,
  simulateContract,
  writeContract,
} from "@wagmi/core";
import { type Abi, toFunctionSignature } from "viem";
import { describe, expect, it, vi } from "vitest";
import {
  callOf,
  endQuote,
  endResult,
  isFree,
  isHexStake,
  newTShares,
  renewal,
  type StakeAction,
  sendAction,
  stakeActionAbis,
  takerOf,
} from "../src/lib/stake-actions";
import {
  type AccountStakes,
  type ChainStaking,
  HEDRON_FIRST_DAY,
  type HexStake,
  type HsiStake,
  type IcosaStake,
  type LockedStake,
  listStakes,
  type Stake,
} from "../src/lib/stakes";

vi.mock("@wagmi/core", () => ({
  getConnection: vi.fn(),
  readContract: vi.fn(),
  simulateContract: vi.fn(),
  switchChain: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  writeContract: vi.fn(),
}));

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

it.each(Object.entries(stakeActionAbis))(
  "calls %s as it is deployed",
  (name, abi) => {
    const all = new Map<string, Abi>(Object.entries(abis));
    // Diamond Hands and TEAM pay rewards from contracts of their own, which are called the same way.
    const full =
      name === "rewardDistributor"
        ? all.get("teamRewardDistributorAbi")
        : all.get(`${name}Abi`);
    const deployed = full?.flatMap((item) =>
      item.type === "function" ? toFunctionSignature(item) : [],
    );
    for (const item of abi) {
      expect(deployed).toContain(toFunctionSignature(item));
    }
  },
);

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
    return [functionName, args, takes?.amount];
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
  const mocked = (result: unknown) => {
    vi.mocked(getConnection).mockReturnValue({ chainId: 369 } as never);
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
    return sendAction({} as Config, OWNER, {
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
      sendAction({} as Config, OWNER, join as StakeAction, (step) =>
        steps.push(step),
      );
    mocked(true);
    vi.mocked(readContract).mockReset().mockResolvedValue(5n);
    await run();
    expect(steps).toEqual(["send"]);
    expect(writeContract).toHaveBeenCalledTimes(1);

    steps.length = 0;
    mocked(true);
    vi.mocked(readContract)
      .mockReset()
      .mockResolvedValueOnce(4n)
      .mockResolvedValue(5n);
    await run();
    expect(steps).toEqual(["allow", "allowing", "send"]);
    expect(vi.mocked(simulateContract).mock.calls[0]?.[1]).toMatchObject({
      functionName: "approve",
      args: [callOf(join as StakeAction, OWNER).address, 5n],
    });
  });
});
