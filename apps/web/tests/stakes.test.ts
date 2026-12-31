import * as abis from "@heartican/contracts/abis";
import { type Abi, toFunctionSignature } from "viem";
import { describe, expect, it } from "vitest";
import { stakeAbis } from "../src/lib/stake-reads";
import {
  type AccountStakes,
  type ChainStaking,
  type HexStake,
  hasStakes,
  hexDate,
  hexReturn,
  mintableHdrn,
  type PoolStake,
  stakedAmounts,
  stakesOf,
  stakeValue,
  sumDailyPayouts,
  totalStaked,
  unlockDay,
} from "../src/lib/stakes";

const HEX = 100_000_000n;
const TSHARE = 1_000_000_000_000n;

/** A day that pays `payout` hearts to `shares`, packed the way HEX does. */
const day = (payout: bigint, shares: bigint) => (shares << 72n) | payout;
const noClaims = { unclaimed: 0n, claimed: 0n, addresses: 0n };

const hexStake = (changes: Partial<HexStake> = {}): HexStake => ({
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
  communis: 0n,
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
  const base = { symbol: "BASE", pool: "BASE", amount: 5n * HEX };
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
    expect(stakesOf("BASE", [wallet], chain, 0)[0]).toMatchObject({
      kind: "locked",
      status: "free",
      end: undefined,
    });
  });
});

describe("stakesOf", () => {
  it("finds nothing when nothing is staked", () => {
    expect(stakesOf("HEX", [none], chainOn(50), 1000)).toEqual([]);
    expect(hasStakes(none)).toBe(false);
  });

  it("lists each stake under every asset it holds, with only that asset", () => {
    const wallet: AccountStakes = {
      ...none,
      hex: [hexStake()],
      hsis: [{ ...hexStake(), mintedDays: 0, launchBonus: 0, isLoaned: false }],
      icosa: [
        {
          kind: "hdrn",
          amount: 2_000_000_000n,
          termDay: 20,
          minDays: 60,
          earnedIcsa: 3_000_000_000n,
          earnedHdrn: 0n,
        },
        {
          kind: "nft",
          tokenId: 7n,
          amount: 0n,
          termDay: 20,
          minDays: 0,
          earnedIcsa: 1_000_000_000n,
          earnedHdrn: 0n,
        },
      ],
      communis: 4_000_000_000_000n,
    };
    const chain = chainOn(40);
    const [hex, hsi] = stakesOf("HEX", [wallet], chain, 0);
    expect(hsi).toMatchObject({ kind: "hsi", staked: { symbol: "HEX" } });
    expect(hsi?.earned.map(({ symbol }) => symbol)).toEqual(["HEX"]);
    expect(hex).toMatchObject({
      status: "active",
      staked: { symbol: "HEX", amount: 1000 },
      tShares: 1,
      end: hexDate(110),
      progress: 0.3,
    });
    const hedron = stakesOf("HDRN", [wallet], chain, 0);
    expect(hedron.map(({ kind }) => kind)).toEqual(["hsi", "icosa"]);
    expect(hedron[0]?.staked).toBeUndefined();
    expect(hedron[0]?.earned.map(({ symbol }) => symbol)).toEqual(["HDRN"]);
    expect(hedron[1]).toMatchObject({
      status: "active",
      progress: 0.5,
      staked: { symbol: "HDRN", amount: 2 },
      earned: [],
    });
    expect(stakesOf("ICSA", [wallet], chain, 0)).toMatchObject([
      { kind: "icosa", earned: [{ symbol: "ICSA", amount: 3 }] },
      { kind: "nft", tokenId: 7n, status: "free" },
    ]);
    expect(stakesOf("COM", [wallet], chain, 0)).toMatchObject([
      { staked: { symbol: "COM", amount: 4 }, status: "free" },
    ]);
    expect(hasStakes(wallet)).toBe(true);
  });

  it("counts a pool's token as a share of its stake", () => {
    const pool = {
      stake: hexStake({ hearts: 1000n * HEX }),
      supply: 500n * HEX,
      period: 1,
      reloadEndDay: 0,
    };
    const [share] = stakesOf("DECI", [none], chainOn(40, { DECI: pool }), 50);
    expect(share).toMatchObject({ kind: "pool", staked: { amount: 100 } });
    expect(share?.earned[0]?.amount).toBeCloseTo(3);
    // Between two stakes there is nothing to share.
    const between = { ...pool, stake: undefined, period: 2 };
    expect(
      stakesOf("DECI", [none], chainOn(40, { DECI: between }), 30),
    ).toEqual([]);
  });
});

const prices: Record<string, number> = { HEX: 2, HDRN: 0.5, ICSA: 3, DECI: 4 };
const priceOf = (_: number, symbol: string) => prices[symbol];
const hsi = {
  ...hexStake(),
  mintedDays: 0,
  launchBonus: 0,
  isLoaned: false,
};
/** 1,000 HEX behind 500 tokens. */
const deci: PoolStake = {
  stake: hexStake(),
  supply: 500n * HEX,
  period: 1,
  reloadEndDay: 0,
};
const locked = [
  { symbol: "DECI", pool: "DECI", amount: 20n * HEX, expiryPeriod: 1 },
];

describe("stakedAmounts", () => {
  const amountsOf = (changes: Partial<AccountStakes>, chain = chainOn(40)) =>
    stakedAmounts([{ ...none, ...changes }], chain);

  it("adds up what every wallet staked and earned, less late penalties", () => {
    const wallet = { ...none, hex: [hexStake()] };
    const [hex, ...rest] = stakedAmounts([wallet, wallet], chainOn(131));
    expect(rest).toEqual([]);
    expect(hex).toMatchObject({ symbol: "HEX", chainId: 1 });
    expect(hex?.amount).toBeCloseTo(2 * (1100 - 11));
  });

  it("counts the HEX in an HSI as HEX, and only its HDRN as HDRN", () => {
    const amounts = amountsOf({ hsis: [hsi] });
    expect(amounts.map(({ symbol }) => symbol)).toEqual(["HDRN", "HEX"]);
    expect(amounts[0]?.amount).toBeCloseTo(30_000);
    expect(amounts[1]?.amount).toBeCloseTo(1030);
  });

  it("still lists an asset whose only stake has a loan", () => {
    expect(amountsOf({ hsis: [{ ...hsi, isLoaned: true }] })).toEqual([
      { symbol: "HDRN", chainId: 1, amount: 0 },
    ]);
  });

  it("counts locked pool tokens once, not their share of the pool too", () => {
    expect(amountsOf({ locked }, chainOn(40, { DECI: deci }))).toEqual([
      { symbol: "DECI", chainId: 1, amount: 20 },
    ]);
  });
});

describe("totalStaked", () => {
  const chain = chainOn(40, { DECI: deci });
  const wallet = { ...none, hex: [hexStake()], hsis: [hsi], locked };

  it("matches what the stakes add to the asset's balance", () => {
    for (const { symbol, amount } of stakedAmounts([wallet], chain)) {
      if (symbol === "DECI") continue;
      const total = totalStaked(
        symbol,
        stakesOf(symbol, [wallet], chain, 0),
        priceOf,
      );
      expect(total.amount).toBeCloseTo(amount);
      expect(total.usd).toBeCloseTo(amount * (prices[symbol] ?? 0));
      const each = stakesOf(symbol, [wallet], chain, 0).map(
        (stake) => stakeValue(stake, priceOf) ?? 0,
      );
      expect(each.reduce((sum, usd) => sum + usd, 0)).toBeCloseTo(
        total.usd ?? 0,
      );
    }
  });

  it("is a pool token's share of the HEX, without a second value", () => {
    const stakes = stakesOf("DECI", [wallet], chain, 50);
    const total = totalStaked("DECI", stakes, priceOf);
    expect(total.symbol).toBe("HEX");
    expect(total.amount).toBeCloseTo(103);
    expect(total.usd).toBeUndefined();
  });

  it("leaves out loaned HSIs and has no value without a price", () => {
    const loaned = { ...none, hsis: [{ ...hsi, isLoaned: true }] };
    const stakes = stakesOf("HEX", [loaned], chain, 0);
    expect(stakes).toHaveLength(1);
    expect(totalStaked("HEX", stakes, priceOf)).toMatchObject({ amount: 0 });
    const com = stakesOf("COM", [{ ...none, communis: 1n }], chain, 0);
    expect(totalStaked("COM", com, priceOf).usd).toBeUndefined();
  });
});

describe("stakeValue", () => {
  const [stake] = stakesOf(
    "HEX",
    [{ ...none, hex: [hexStake()] }],
    chainOn(131),
    0,
  );
  if (!stake) throw new Error("no stake");

  it("adds what it earned and takes off a late penalty", () => {
    expect(stakeValue(stake, () => 2)).toBeCloseTo(2 * (1100 - 11));
  });

  it("is unknown without a price, or when a loan is owed on it", () => {
    expect(stakeValue(stake, () => undefined)).toBeUndefined();
    expect(stakeValue({ ...stake, isLoaned: true }, () => 2)).toBeUndefined();
  });
});
