import * as abis from "@heartican/contracts/abis";
import { type Abi, toFunctionSignature } from "viem";
import { describe, expect, it } from "vitest";
import { stakeAbis } from "../src/lib/stake-reads";
import {
  type AccountStakes,
  type ChainStaking,
  communisBonus,
  type HexStake,
  hasStakes,
  hexDate,
  hexReturn,
  type IcosaStake,
  icosaTerm,
  type LockedStake,
  listStakes,
  mintableHdrn,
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

describe("ABIs", () => {
  const outputsOf = (abi: Abi, signature: string) =>
    abi.flatMap((item) =>
      item.type === "function" && toFunctionSignature(item) === signature
        ? [
            JSON.stringify(
              item.outputs.map((output) =>
                "components" in output
                  ? output.components.map(({ type }) => type)
                  : output.type,
              ),
            ),
          ]
        : [],
    );

  it.each(Object.entries(stakeAbis))(
    "reads %s as it is deployed",
    (name, abi) => {
      const full =
        new Map<string, Abi>(Object.entries(abis)).get(`${name}Abi`) ?? [];
      for (const item of abi as Abi) {
        if (item.type !== "function") continue;
        const signature = toFunctionSignature(item);
        expect(outputsOf(full, signature), signature).toEqual(
          outputsOf(abi, signature),
        );
      }
    },
  );

  it("locks TEAM the same way as Diamond Hands", () => {
    for (const item of stakeAbis.diamondHandsClub) {
      const signature = toFunctionSignature(item);
      expect(outputsOf(abis.teamAbi, signature), signature).toEqual(
        outputsOf(stakeAbis.diamondHandsClub, signature),
      );
    }
  });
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

  it("tells every stake apart, also between wallets", () => {
    const wallet = { ...none, hex: [hexStake(), hexStake({ id: 2 })] };
    const keys = listStakes([wallet, wallet], chainOn(40)).map(
      ({ key }) => key,
    );
    expect(new Set(keys).size).toBe(4);
  });
});

it("counts a pool's token as a share of its stake", () => {
  const pool = {
    stake: hexStake({ hearts: 1000n * HEX }),
    supply: 500n * HEX,
    period: 1,
    reloadEndDay: 0,
  };
  const share = poolShare("DECI", chainOn(40, { DECI: pool }), 50);
  expect(share).toMatchObject({ kind: "pool", staked: { amount: 100 } });
  expect(share?.earned[0]?.amount).toBeCloseTo(3);
  expect(poolShare("DECI", chainOn(40, { DECI: pool }), 0)).toBeUndefined();
  // Between two stakes there is nothing to share.
  const between = { ...pool, stake: undefined, period: 2 };
  expect(poolShare("DECI", chainOn(40, { DECI: between }), 30)).toBeUndefined();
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
