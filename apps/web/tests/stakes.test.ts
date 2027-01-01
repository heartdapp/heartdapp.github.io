import { type Config, getBlock, readContract } from "@wagmi/core";
import { getAddress, zeroAddress } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  contractAddress,
  mapBatched,
  readChainStaking,
  readStakes,
  tokenAddress,
} from "../src/lib/stake-reads";
import {
  type AccountStakes,
  type ChainStaking,
  communisBonus,
  contentsOf,
  type HexStake,
  hasStakes,
  hexDate,
  hexReturn,
  type IcosaStake,
  icosaTerm,
  type LockedStake,
  listStakes,
  loanDeadline,
  loanOutlastsStake,
  loanTermEnd,
  mintableHdrn,
  nextBonusDay,
  nextPeriod,
  type PoolStake,
  poolShare,
  stakedAmounts,
  stakedHoldings,
  stakeValue,
  sumBySymbol,
  sumDailyPayouts,
  unlockDay,
} from "../src/lib/stakes";

vi.mock("@wagmi/core", () => ({
  getBlock: vi.fn(),
  readContract: vi.fn(),
}));

const HEX = 100_000_000n;
const TSHARE = 1_000_000_000_000n;
const HSI_ADDRESS = `0x${"1".repeat(40)}` as const;

/** A day that pays `payout` hearts to `shares`, packed the way HEX does. */
const day = (payout: bigint, shares: bigint) => (shares << 72n) | payout;
const noClaims = { unclaimed: 0n, claimed: 0n, addresses: 0n };

const hexStake = (changes: Partial<HexStake> = {}): HexStake => ({
  id: 1,
  index: 0,
  hearts: 1000n * HEX,
  shares: TSHARE,
  lockedDay: 10,
  stakedDays: 100,
  unlockedDay: 0,
  ...changes,
});

const none: AccountStakes = {
  account: zeroAddress,
  chainId: 1,
  hedronDay: 50,
  hex: [],
  hsis: [],
  icosa: [],
  locked: [],
  rewards: [],
  communis: { staked: 0n, needed: 0n, bonusDay: 0 },
};

/** Every day pays 1 HEX per T-share. */
const chainOn = (
  hexDay: number,
  pools: Record<string, PoolStake> = {},
): ChainStaking => ({
  chainId: 1,
  hexDay,
  paidPerShare: sumDailyPayouts(
    Array.from({ length: hexDay }, () => day(HEX, TSHARE)),
    noClaims,
  ),
  pools,
});

describe("HEX stakes", () => {
  it("earn from the day they lock", () => {
    const { interest, latePenalty } = hexReturn(hexStake(), chainOn(40));
    expect(interest).toBeCloseTo(30);
    expect(latePenalty).toBe(0);
  });

  it("have earned nothing before that", () => {
    expect(hexReturn(hexStake(), chainOn(9)).interest).toBe(0);
    expect(hexReturn(hexStake(), chainOn(10)).interest).toBe(0);
  });

  it("stop earning at the end, and lose nothing for two weeks", () => {
    const { interest, latePenalty } = hexReturn(hexStake(), chainOn(124));
    expect(interest).toBeCloseTo(100);
    expect(latePenalty).toBe(0);
  });

  it("then lose a 700th a day, up to everything", () => {
    expect(hexReturn(hexStake(), chainOn(131)).latePenalty).toBeCloseTo(
      (1100 * 7) / 700,
    );
    expect(hexReturn(hexStake(), chainOn(2000)).latePenalty).toBeCloseTo(1100);
  });

  it("stop losing once someone accounts for them", () => {
    const stake = hexStake({ unlockedDay: 131 });
    expect(hexReturn(stake, chainOn(500)).latePenalty).toBeCloseTo(11);
  });

  it("wait for HEX to store a day before counting it", () => {
    const chain = { ...chainOn(40), hexDay: 42 };
    expect(hexReturn(hexStake(), chain).interest).toBeCloseTo(30);
  });

  it("share the Big Pay Day bonus only if they served that day", () => {
    const days = Array.from({ length: 400 }, () => day(HEX, TSHARE));
    const chain = {
      hexDay: 400,
      // 10,000 hearts for each satoshi nobody claimed.
      paidPerShare: sumDailyPayouts(days, { ...noClaims, unclaimed: 10_000n }),
    };
    const term = { stakedDays: 10 };
    const at = (lockedDay: number) =>
      hexReturn(hexStake({ ...term, lockedDay }), chain).interest;
    expect(at(342)).toBeCloseTo(10);
    expect(at(343)).toBeCloseTo(11);
    expect(at(352)).toBeCloseTo(11);
    expect(at(353)).toBeCloseTo(10);
  });
});

describe("Hedron", () => {
  const hsi = {
    ...hexStake(),
    address: HSI_ADDRESS,
    mintedDays: 5,
    launchBonus: 0,
    isLoaned: false,
  };

  it("mints 1,000 HDRN per T-share for each day served", () => {
    expect(mintableHdrn(hsi, 30)).toBe(15_000);
    expect(mintableHdrn({ ...hsi, launchBonus: 10 }, 30)).toBe(30_000);
    expect(mintableHdrn(hsi, 900)).toBe(95_000);
  });

  it("mints nothing before the stake starts or while it is loaned", () => {
    expect(mintableHdrn({ ...hsi, mintedDays: 0 }, 5)).toBe(0);
    expect(mintableHdrn({ ...hsi, isLoaned: true }, 30)).toBe(0);
  });
});

describe("locked tokens", () => {
  const base = { id: 7, symbol: "BASE", pool: "BASE", amount: 5n * HEX };
  const staked: PoolStake = {
    stake: hexStake({ lockedDay: 2546, stakedDays: 369 }),
    supply: 100n * HEX,
    period: 9,
    reloadEndDay: 2544,
  };

  it("unlock when the pool's stake ends", () => {
    expect(unlockDay({ ...base, expiryPeriod: 9 }, staked)).toBe(2915);
  });

  it("wait out the next stake too when they are committed to it", () => {
    expect(unlockDay({ ...base, expiryPeriod: 11 }, staked)).toBe(
      2915 + 7 + 1 + 369 + 1,
    );
    const between = { ...staked, stake: undefined, period: 10 };
    expect(
      unlockDay(
        { ...base, expiryPeriod: 11 },
        { ...between, reloadEndDay: 2922 },
      ),
    ).toBe(2922 + 1 + 369 + 1);
  });

  it("are free once their last period is over", () => {
    const wallet = { ...none, locked: [{ ...base, expiryPeriod: 7 }] };
    const chain = chainOn(2600, { BASE: staked });
    expect(listStakes([wallet], chain)[0]).toMatchObject({
      kind: "locked",
      status: "free",
      end: undefined,
    });
  });
});

it("serves the pool's next stake, never the one it is in", () => {
  expect([1, 2, 9, 10].map(nextPeriod)).toEqual([3, 3, 11, 11]);
});

describe("Icosa's shortest term", () => {
  it("is longer for a larger part of the supply", () => {
    const supply = 100_000n;
    expect(
      [0n, 1n, 9n, 10n, 99n, 100n, 999n, 1_000n, 50_000n].map((amount) =>
        icosaTerm(amount, supply),
      ),
    ).toEqual([30, 90, 90, 180, 180, 270, 270, 360, 360]);
  });
});

describe("staked COM", () => {
  const com = { staked: 8_000n, needed: 5_000n, bonusDay: 100 };

  it("earns an eightieth every 91 days", () => {
    expect(communisBonus(com, 99)).toBe(0n);
    expect(communisBonus(com, 100)).toBe(100n);
    expect(communisBonus(com, 190)).toBe(100n);
    expect(communisBonus(com, 191)).toBe(200n);
  });

  it("earns nothing below what is needed, or before an end bonus", () => {
    expect(communisBonus({ ...com, staked: 4_999n }, 100)).toBe(0n);
    expect(communisBonus({ ...com, needed: 0n }, 100)).toBe(0n);
  });

  it("says when the next one comes", () => {
    expect(nextBonusDay(com, 99)).toBe(100);
    // The one that is due now is there to claim, so the next is 91 days on.
    expect(nextBonusDay(com, 100)).toBe(191);
    expect(nextBonusDay(com, 190)).toBe(191);
    expect(nextBonusDay(com, 191)).toBe(282);
    expect(nextBonusDay({ ...com, staked: 4_999n }, 100)).toBeUndefined();
    expect(nextBonusDay({ ...com, needed: 0n }, 100)).toBeUndefined();
  });
});

const hsi = {
  ...hexStake(),
  address: HSI_ADDRESS,
  mintedDays: 0,
  launchBonus: 0,
  isLoaned: false,
};
const icosa = (changes: Partial<IcosaStake>): IcosaStake => ({
  kind: "hdrn",
  amount: 0n,
  startDay: 20,
  termDay: 20,
  minDays: 60,
  earnedIcsa: 0n,
  earnedHdrn: 0n,
  ...changes,
});

describe("listStakes", () => {
  it("finds nothing when nothing is staked", () => {
    expect(listStakes([none], chainOn(50))).toEqual([]);
    expect(hasStakes(none)).toBe(false);
  });

  it("lists each stake once, under what was staked, with all it earned", () => {
    const wallet: AccountStakes = {
      ...none,
      hex: [hexStake()],
      hsis: [hsi],
      icosa: [
        icosa({ amount: 2_000_000_000n, earnedIcsa: 3_000_000_000n }),
        icosa({
          kind: "nft",
          tokenId: 7n,
          minDays: 0,
          earnedIcsa: 1_000_000_000n,
        }),
      ],
      communis: { staked: 4_000_000_000_000n, needed: 0n, bonusDay: 0 },
    };
    const stakes = listStakes([wallet], chainOn(40));
    expect(stakes.map(({ kind, asset }) => [kind, asset])).toEqual([
      ["hex", "HEX"],
      ["hsi", "HEX"],
      ["icosa", "HDRN"],
      ["nft", "ICSA"],
      ["communis", "COM"],
    ]);
    const [hex, held, hedron, nft, com] = stakes;
    expect(hex).toMatchObject({
      status: "active",
      staked: { symbol: "HEX", amount: 1000 },
      tShares: 1,
      end: hexDate(110),
      progress: 0.3,
    });
    expect(held?.earned.map(({ symbol }) => symbol)).toEqual(["HEX", "HDRN"]);
    expect(held?.earned[1]?.amount).toBeCloseTo(30_000);
    expect(hedron).toMatchObject({
      status: "active",
      progress: 0.5,
      staked: { symbol: "HDRN", amount: 2 },
      earned: [{ symbol: "ICSA", amount: 3 }],
    });
    expect(nft).toMatchObject({ tokenId: 7n, status: "free" });
    expect(com).toMatchObject({ staked: { amount: 4 }, status: "free" });
    expect(hasStakes(wallet)).toBe(true);
  });

  it("tells every stake apart, and whose it is", () => {
    const wallet = { ...none, hex: [hexStake(), hexStake({ id: 2 })] };
    const other = { ...wallet, account: `0x${"1".repeat(40)}` as const };
    const stakes = listStakes([wallet, other], chainOn(40));
    expect(new Set(stakes.map(({ key }) => key)).size).toBe(4);
    expect(stakes.map(({ owner }) => owner)).toEqual([
      wallet.account,
      wallet.account,
      other.account,
      other.account,
    ]);
    // A wallet's stakes have the same keys whether or not others are listed with it.
    expect(listStakes([other], chainOn(40))).toEqual(stakes.slice(2));
  });
});

it("counts a pool's token as a share of its stake", () => {
  const pool = {
    stake: hexStake({ hearts: 1000n * HEX }),
    supply: 500n * HEX,
    period: 1,
    reloadEndDay: 0,
  };
  const share = poolShare("DECI", chainOn(40, { DECI: pool }), zeroAddress, 50);
  expect(share).toMatchObject({ kind: "pool", staked: { amount: 100 } });
  expect(share?.earned[0]?.amount).toBeCloseTo(3);
  expect(
    poolShare("DECI", chainOn(40, { DECI: pool }), zeroAddress, 0),
  ).toBeUndefined();
  // Between two stakes there is nothing to share.
  const between = { ...pool, stake: undefined, period: 2 };
  expect(
    poolShare("DECI", chainOn(40, { DECI: between }), zeroAddress, 30),
  ).toBeUndefined();
});

const prices: Record<string, number> = { HEX: 2, HDRN: 0.5, ICSA: 3, DECI: 4 };
const priceOf = (_: number, symbol: string) => prices[symbol];
/** 1,000 HEX behind 500 tokens. */
const deci: PoolStake = {
  stake: hexStake(),
  supply: 500n * HEX,
  period: 1,
  reloadEndDay: 0,
};
const lock = (changes: Partial<LockedStake> = {}): LockedStake => ({
  id: 1,
  symbol: "DECI",
  pool: "DECI",
  amount: 20n * HEX,
  expiryPeriod: 1,
  ...changes,
});
const chain = chainOn(40, { DECI: deci });
const stakesOf = (changes: Partial<AccountStakes>, on = chain) =>
  listStakes([{ ...none, ...changes }], on);

describe("stakedAmounts", () => {
  const amountsOf = (changes: Partial<AccountStakes>, on = chain) =>
    Object.fromEntries(
      sumBySymbol(stakedAmounts(stakesOf(changes, on))).map(
        ({ symbol, amount }) => [symbol, amount],
      ),
    );

  it("adds up what was staked and earned, less late penalties", () => {
    const { HEX: hex } = amountsOf(
      { hex: [hexStake(), hexStake({ id: 2 })] },
      chainOn(131),
    );
    expect(hex).toBeCloseTo(2 * (1100 - 11));
  });

  it("counts an HSI's HEX as HEX, and its HDRN as HDRN", () => {
    const amounts = amountsOf({ hsis: [hsi] });
    expect(amounts.HEX).toBeCloseTo(1030);
    expect(amounts.HDRN).toBeCloseTo(30_000);
  });

  it("counts nothing that backs a loan", () => {
    expect(amountsOf({ hsis: [{ ...hsi, isLoaned: true }] })).toEqual({});
  });

  it("counts locked pool tokens once, not their share of the pool too", () => {
    expect(amountsOf({ locked: [lock()] })).toEqual({ DECI: 20 });
  });
});

describe("stakedHoldings", () => {
  const reward = {
    symbol: "DECI",
    stakeId: 1,
    period: 1,
    ticker: "HEX",
    amount: 6,
  };

  it("makes stakes of a token one asset, worth all that they hold", () => {
    const stakes = stakesOf({ hex: [hexStake()], hsis: [hsi] });
    const [holding, ...rest] = stakedHoldings(stakes, priceOf);
    expect(rest).toEqual([]);
    expect(holding).toMatchObject({ symbol: "HEX", staked: true });
    // Only HEX is counted, and the HDRN is in the value.
    expect(holding?.amount).toBeCloseTo(2 * 1030);
    expect(holding?.usd).toBeCloseTo(2 * 1030 * 2 + 30_000 * 0.5);
    expect(holding?.chains).toHaveLength(1);
    const each = stakes.map((stake) => stakeValue(stake, priceOf) ?? 0);
    expect(each.reduce((sum, usd) => sum + usd, 0)).toBeCloseTo(
      holding?.usd ?? 0,
    );
  });

  it("still lists one that backs a loan, without a value", () => {
    const stakes = stakesOf({ hsis: [{ ...hsi, isLoaned: true }] });
    expect(stakedHoldings(stakes, priceOf)).toEqual([
      {
        symbol: "HEX",
        staked: true,
        amount: 0,
        chains: [{ chainId: 1, symbol: "HEX", amount: 0 }],
      },
    ]);
  });

  it("counts what a lock earned until it is claimed, even after it ends", () => {
    const [staked] = stakesOf({ locked: [lock()], rewards: [reward] });
    expect(staked?.earned).toEqual([{ symbol: "HEX", amount: 6 }]);
    const ended = stakesOf({
      locked: [lock({ amount: 0n })],
      rewards: [reward],
    });
    expect(ended).toMatchObject([{ status: "free", staked: undefined }]);
    expect(stakedHoldings(ended, priceOf)).toMatchObject([
      { symbol: "DECI", amount: 0, usd: 12 },
    ]);
  });
});

describe("stakeValue", () => {
  const [stake] = stakesOf({ hex: [hexStake()] }, chainOn(131));
  if (!stake) throw new Error("no stake");

  it("adds what it earned and takes off a late penalty", () => {
    expect(stakeValue(stake, () => 2)).toBeCloseTo(2 * (1100 - 11));
  });

  it("is unknown without a price, or when a loan is owed on it", () => {
    expect(stakeValue(stake, () => undefined)).toBeUndefined();
    expect(stakeValue({ ...stake, isLoaned: true }, () => 2)).toBeUndefined();
  });
});

describe("invariant regressions (M27, M31, M32, M34, M35, M37, M38, M53, M57, G1-8)", () => {
  it("applies Hedron dayMintMultiplier (AMR bonus) to mintableHdrn and listStakes (G1-8)", () => {
    expect(mintableHdrn(hsi, 40, 0)).toBeCloseTo(30_000);
    expect(mintableHdrn(hsi, 40, 1)).toBeCloseTo(33_000);
    expect(mintableHdrn(hsi, 40, 3)).toBeCloseTo(39_000);
    expect(mintableHdrn({ ...hsi, launchBonus: 10 }, 40, 2)).toBeCloseTo(
      72_000,
    );
    const [listed] = listStakes(
      [{ ...none, hsis: [hsi], hedronMintMultiplier: 2 }],
      chainOn(40),
    );
    expect(
      listed?.earned.find(({ symbol }) => symbol === "HDRN")?.amount,
    ).toBeCloseTo(36_000);
  });

  it("short-circuits 100% late penalties and eliminates negative ULP residuals (M53)", () => {
    // 1.5 + 11 * 2^-52 is an exact binary64 value where fl(fl(s * 700) / 700) > s.
    const trickyHearts = 150_000_000n;
    const trickyStake = hexStake({
      hearts: trickyHearts,
      shares: 1n,
      lockedDay: 10,
      stakedDays: 10,
    });
    const lateChain = chainOn(1000);
    const ret = hexReturn(trickyStake, lateChain);
    expect(ret.latePenalty).toBe(ret.staked + ret.interest);

    const [listedHex] = listStakes(
      [{ ...none, hex: [trickyStake] }],
      lateChain,
    );
    if (!listedHex) throw new Error("missing stake");
    expect(contentsOf(listedHex)).toEqual([]);
    expect(stakeValue(listedHex, priceOf)).toBe(0);
    expect(stakedAmounts([listedHex])).toEqual([]);

    // Fully penalized HSI drops HEX to 0 (omitted) while retaining its mintable HDRN.
    const [listedHsi] = listStakes(
      [{ ...none, hsis: [{ ...hsi, lockedDay: 10, stakedDays: 10 }] }],
      lateChain,
    );
    if (!listedHsi) throw new Error("missing hsi");
    expect(contentsOf(listedHsi).map(({ symbol }) => symbol)).toEqual(["HDRN"]);
  });

  it("keeps partially-priced lock chains unpriced in stakedHoldings to agree with stakeValue (M34)", () => {
    const teamLock = lock({
      symbol: "TEAM",
      pool: "BASE",
      amount: 90_000n * HEX,
      expiryPeriod: 9,
    });
    const ethChain = chainOn(2600, {
      BASE: { supply: 1n, period: 9, reloadEndDay: 0 },
    });
    const plsChain: ChainStaking = {
      ...ethChain,
      chainId: 369,
    };
    const [ethStake] = listStakes(
      [
        {
          ...none,
          chainId: 1,
          locked: [teamLock],
          rewards: [
            {
              symbol: "TEAM",
              stakeId: 1,
              period: 7,
              ticker: "HEX",
              amount: 10,
            },
          ],
        },
      ],
      ethChain,
    );
    const [plsStake] = listStakes(
      [{ ...none, chainId: 369, locked: [teamLock] }],
      plsChain,
    );
    if (!ethStake || !plsStake) throw new Error("missing locks");

    // TEAM is unpriced on Ethereum (1) and priced on PulseChain (369); HEX is priced on both.
    const partialPrice = (chainId: number, symbol: string) => {
      if (symbol === "HEX") return 2;
      if (symbol === "TEAM" && chainId === 369) return 0.5;
      return undefined;
    };
    expect(stakeValue(ethStake, partialPrice)).toBeUndefined();
    expect(stakeValue(plsStake, partialPrice)).toBeCloseTo(45_000);

    const [holding] = stakedHoldings([ethStake, plsStake], partialPrice);
    expect(
      holding?.chains.find(({ chainId }) => chainId === 1)?.usd,
    ).toBeUndefined();
    expect(
      holding?.chains.find(({ chainId }) => chainId === 369)?.usd,
    ).toBeCloseTo(45_000);
    expect(holding?.usd).toBeCloseTo(45_000);

    // Ethereum-only unpriced lock must not display rewards-only USD.
    const [ethOnly] = stakedHoldings([ethStake], partialPrice);
    expect(ethOnly?.usd).toBeUndefined();
    expect(ethOnly?.chains[0]?.usd).toBeUndefined();
  });

  it("excludes pool shares from stakedAmounts and stakedHoldings and guards zero denominators (M35)", () => {
    const share = poolShare("DECI", chain, zeroAddress, 50);
    if (!share) throw new Error("missing pool share");
    expect(stakeValue(share, priceOf)).toBeUndefined();
    expect(stakedAmounts([share])).toEqual([]);
    expect(stakedHoldings([share], priceOf)).toEqual([]);

    // Zero pool supply or zero stake term must never yield Infinity/NaN.
    expect(
      poolShare(
        "DECI",
        chainOn(40, { DECI: { ...deci, supply: 0n } }),
        zeroAddress,
        50,
      ),
    ).toBeUndefined();
    const [zeroTermHex] = listStakes(
      [{ ...none, hex: [hexStake({ stakedDays: 0 })] }],
      chainOn(40),
    );
    expect(zeroTermHex?.progress).toBe(0);
    const [zeroTermIcosa] = listStakes(
      [{ ...none, icosa: [icosa({ amount: 1n, minDays: 0 })] }],
      chainOn(40),
    );
    expect(zeroTermIcosa?.progress).toBe(0);
  });

  it("uses fresh wallet.poolPeriods over stale chain pool period and carries hedronDay (M27)", () => {
    const staleChain = chainOn(2600, {
      BASE: {
        stake: hexStake({ lockedDay: 2546, stakedDays: 369 }),
        supply: 100n * HEX,
        period: 9,
        reloadEndDay: 2544,
      },
    });
    const [listedIcosa, listedLock] = listStakes(
      [
        {
          ...none,
          hedronDay: 1_800,
          poolPeriods: { BASE: 10 },
          locked: [
            {
              id: 7,
              symbol: "BASE",
              pool: "BASE",
              amount: 10n * HEX,
              expiryPeriod: 9,
            },
          ],
          icosa: [
            icosa({ amount: 10n ** 9n, startDay: 1_800, termDay: 1_800 }),
          ],
        },
      ],
      staleChain,
    );
    expect(listedIcosa).toMatchObject({ kind: "icosa", hedronDay: 1_800 });
    expect(listedLock).toMatchObject({
      kind: "locked",
      status: "free",
      poolPeriod: 10,
      end: undefined,
    });
  });

  it("deduplicates mixed-case wallets and duplicate hex/hsi IDs in listStakes (M31, M57)", () => {
    const lower = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as const;
    const upper = getAddress(lower);
    const duplicated = listStakes(
      [
        {
          ...none,
          account: lower,
          hex: [hexStake({ id: 5 }), hexStake({ id: 5, index: 1 })],
          hsis: [
            { ...hsi, id: 9 },
            { ...hsi, id: 9, tokenId: 42n },
          ],
        },
        {
          ...none,
          account: upper,
          hex: [hexStake({ id: 5 })],
        },
      ],
      chainOn(40),
    );
    expect(duplicated).toHaveLength(2);
    expect(duplicated[0]?.owner).toBe(upper);
    expect(duplicated[1]).toMatchObject({ kind: "hsi", id: 9, tokenId: 42n });
  });

  it("computes loanDeadline, loanTermEnd, and loanOutlastsStake with loanedDays (M38)", () => {
    const loaned = {
      ...hsi,
      lockedDay: 1_800,
      stakedDays: 100,
      isLoaned: true,
      loan: { startDay: 1_000, loanedDays: 40, payments: 1 },
    };
    expect(loanDeadline(loaned)).toBe(816 + 1_000 + 30 + 90);
    expect(loanTermEnd(loaned)).toBe(816 + 1_000 + 40);
    expect(loanOutlastsStake(loaned)).toBe(true);
    expect(loanOutlastsStake({ ...loaned, stakedDays: 500 })).toBe(false);
  });

  it("scopes tokenAddress and contractAddress by chainId (M32)", () => {
    const ethWpls = tokenAddress(1, "WPLS");
    const plsWpls = tokenAddress(369, "WPLS");
    expect(ethWpls).not.toBe(plsWpls);
    expect(() => tokenAddress(1, "ETH")).toThrow();
    expect(() => tokenAddress(369, "PLS")).toThrow();
    expect(contractAddress(1, "HEX Stake Instance")).toBe(
      contractAddress(369, "HEX Stake Instance"),
    );
  });

  it("runs mapBatched with bounded chunking and concurrency (M37)", async () => {
    let active = 0;
    let maxActive = 0;
    const items = Array.from({ length: 100 }, (_, i) => i);
    const out = await mapBatched(
      items,
      async (n) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await Promise.resolve();
        active -= 1;
        return n * 2;
      },
      10,
      2,
    );
    expect(out).toEqual(items.map((n) => n * 2));
    // At most 2 chunks of 10 items in flight at once.
    expect(maxActive).toBeLessThanOrEqual(20);
  });
});

describe("readStakes and readChainStaking invariants (M27, M28, M31, M37, M38, G1-1, G1-8)", () => {
  beforeEach(() => {
    vi.mocked(getBlock).mockReset();
    vi.mocked(readContract).mockReset();
  });

  it("pins reads to one block, falls back unpinned on pruned block, clamps negative NFT earnings, and memoizes claimed rewards", async () => {
    const cfg = {} as Config;
    const account = getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdefabcd");
    const seenBlocks = new Set<bigint | undefined>();
    let claimedChecks = 0;

    vi.mocked(getBlock).mockResolvedValue({ number: 100n } as never);
    vi.mocked(readContract).mockImplementation(async (_c, rawParams) => {
      const params = rawParams as {
        address?: string;
        functionName: string;
        args?: readonly unknown[];
        blockNumber?: bigint;
      };
      seenBlocks.add(params.blockNumber);
      switch (params.functionName) {
        case "currentDay":
          return params.address === tokenAddress(1, "ICSA") ? 10n : 20n;
        case "dailyDataList":
          return [0n, 0n, 0n, 0, 3];
        case "stakeCount":
          return 2n;
        case "stakeLists":
          // Simulate duplicate stakeId=7 across sub-batches.
          return [7, 100n * HEX, TSHARE, 10, 100, 0, false];
        case "hsiCount":
          return 1n;
        case "balanceOf":
          return params.address === contractAddress(1, "We Are All the SA")
            ? 1n
            : 0n;
        case "hsiLists":
          return HSI_ADDRESS;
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
            5,
            0,
            15,
            95,
            61,
            1,
            true,
          ];
        case "hdrnStakes":
        case "icsaStakes":
          return [0n, 0n, 0n, false, 0n, 0n, 0n, 0];
        case "tokenOfOwnerByIndex":
          return 42n;
        case "nftStakes":
          // termDay (11) > icosa.currentDay (10), simulating cross-wave day skew.
          return [11n, 11n, 10n ** 18n, true, 0n, 0n, 0n, 0];
        case "nftPoolPayout":
          // payout[10] < payout[11] would go negative without clamping.
          return params.args?.[0] === 10n ? 50n : 100n;
        case "getCurrentPeriod":
          return 3n;
        case "stakes":
          return params.args?.[1] === 1n &&
            params.address === contractAddress(1, "BASE Diamond Hands Club")
            ? [account, 10n * HEX, 1n, 1n, true]
            : [zeroAddress, 0n, 0n, 0n, false];
        case "getClaimableAmount":
          return params.args?.[2] === "HEX"
            ? [5n * HEX, zeroAddress]
            : [0n, zeroAddress];
        case "didUserStakeClaimFromPeriod":
          claimedChecks += 1;
          return true;
        case "addressStakedCodeak":
          return 0n;
        case "addressEndBonusDebt":
          return [0, 0n];
        default:
          throw new Error(`unexpected ${params.functionName}`);
      }
    });

    const first = await readStakes(cfg, 1, account);
    expect([...seenBlocks]).toEqual([100n]);
    expect(first.hedronMintMultiplier).toBe(3);
    expect(first.hex).toHaveLength(1);
    expect(first.hsis[0]?.loan).toEqual({
      startDay: 15,
      loanedDays: 95,
      payments: 1,
    });
    expect(first.icosa[0]?.earnedIcsa).toBe(0n);
    expect(first.poolPeriods).toEqual({
      DECI: 3,
      LUCKY: 3,
      TRIO: 3,
      BASE: 3,
    });
    expect(claimedChecks).toBe(1);

    // Second read at a newer block reuses the memoized claimed reward without re-querying.
    vi.mocked(getBlock).mockResolvedValue({ number: 101n } as never);
    await readStakes(cfg, 1, account);
    expect(claimedChecks).toBe(1);

    // If an RPC rejects a pruned pinned block, readStakes retries once unpinned.
    const prunedCfg = {} as Config;
    vi.mocked(getBlock).mockResolvedValue({ number: 200n } as never);
    const orig = vi.mocked(readContract).getMockImplementation();
    vi.mocked(readContract).mockImplementation(async (c, rawParams) => {
      const params = rawParams as { blockNumber?: bigint };
      if (params.blockNumber === 200n) throw new Error("missing trie node");
      return orig?.(c, rawParams);
    });
    const retried = await readStakes(prunedCfg, 1, account);
    expect(retried.hex).toHaveLength(1);
  });

  it("chunks dailyDataRange into 500-day cached windows and captures hexGlobals (M28, M37, G1-1)", async () => {
    const cfg = {} as Config;
    const rangeCalls: [bigint, bigint][] = [];
    vi.mocked(getBlock).mockResolvedValue({ number: 50n } as never);
    vi.mocked(readContract).mockImplementation(async (_c, rawParams) => {
      const params = rawParams as {
        functionName: string;
        args?: readonly unknown[];
      };
      switch (params.functionName) {
        case "currentDay":
          return 1200n;
        case "globalInfo":
          return [
            1000n,
            200n,
            500_000n,
            300n,
            1200n,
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
          return Array.from({ length: Number(end - begin) }, () =>
            day(HEX, TSHARE),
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

    const first = await readChainStaking(cfg, 1);
    expect(rangeCalls).toEqual([
      [0n, 500n],
      [500n, 1000n],
      [1000n, 1200n],
    ]);
    expect(first.paidPerShare).toHaveLength(1201);
    expect(first.hexGlobals).toEqual({
      lockedHeartsTotal: 1000n,
      nextStakeSharesTotal: 200n,
      stakePenaltyTotal: 300n,
      stakeSharesTotal: 4000n,
      totalSupply: 5000n,
      storedDays: 1200,
    });

    // Second read at the same block reuses all 1,199 finalized days, only re-checking the newest day [1199,1200).
    rangeCalls.length = 0;
    await readChainStaking(cfg, 1);
    expect(rangeCalls).toEqual([[1199n, 1200n]]);

    // Once past finality (+65 blocks), one verification promotes the tail so later reads make 0 dailyDataRange calls.
    rangeCalls.length = 0;
    vi.mocked(getBlock).mockResolvedValue({ number: 115n } as never);
    await readChainStaking(cfg, 1);
    expect(rangeCalls).toEqual([[1199n, 1200n]]);

    rangeCalls.length = 0;
    vi.mocked(getBlock).mockResolvedValue({ number: 120n } as never);
    await readChainStaking(cfg, 1);
    expect(rangeCalls).toEqual([]);
  });
});
