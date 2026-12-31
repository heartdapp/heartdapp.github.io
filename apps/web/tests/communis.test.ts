import * as abis from "@heartican/contracts/abis";
import { type Abi, toFunctionSignature } from "viem";
import { describe, expect, it } from "vitest";
import {
  type CommunisWallet,
  communisAbi,
  communisMint,
} from "../src/lib/communis";
import type { HexStake } from "../src/lib/stakes";

const stakeOf = (
  hearts: bigint,
  shares: bigint,
  lockedDay: number,
  stakedDays: number,
): HexStake => ({
  id: 1,
  index: 0,
  hearts,
  shares,
  lockedDay,
  stakedDays,
  unlockedDay: 0,
});

const wallet: CommunisWallet = {
  staked: 0n,
  needed: 0n,
  bonusDay: 0,
  ended: { stakedDays: 0, day: 0, shares: 0n },
};
const unpaid = { start: 0n, end: 0n };
const shareRate = 400_000n;
const withReferral = (amount: bigint) => amount + amount / 100n;

/** What the contract on PulseChain answers for these stakes, from getPayout and getStartBonusPayout. */
const year = {
  stake: stakeOf(500000000000000n, 20000000000000000n, 2500, 365),
  hexDay: 2500,
  full: 1314277039406052677159338274n,
  start: 131427703940605267715933827n,
  restake: 262855407881210535431867654n,
};
const known: {
  stake: HexStake;
  hexDay: number;
  full: bigint;
  start: bigint;
  restake?: bigint;
}[] = [
  year,
  {
    stake: stakeOf(123456789012345n, 9876543210123n, 1500, 5555),
    hexDay: 2585,
    full: 13337813160197337903102829n,
    start: 31269069139167937499999996n,
    restake: 62538138278335874999999993n,
  },
  {
    stake: stakeOf(100000000000000n, 3333333333333n, 2400, 200),
    hexDay: 2585,
    full: 120012036447457070025598n,
    start: 52809915214214762049064n,
  },
  {
    stake: stakeOf(25000000000000000n, 1900000000000000n, 1200, 1000),
    hexDay: 2585,
    full: 342034315205499061119415439n,
    start: 200218010795646733401523879n,
    restake: 400436021591293466803047759n,
  },
];

describe("communisMint", () => {
  it.each(known)(
    "pays the contract's start bonus for $stake.stakedDays days",
    ({ stake, hexDay, start }) => {
      const today = {
        hexDay: Math.min(hexDay, stake.lockedDay + stake.stakedDays - 1),
        shareRate,
      };
      expect(communisMint(stake, unpaid, wallet, today)).toEqual({
        bonus: "start",
        restake: false,
        amount: withReferral(start),
        staking: 0n,
      });
    },
  );

  it.each(known.filter(({ restake }) => restake))(
    "doubles it for a stake of $stake.stakedDays days that replaces an ended one",
    ({ stake, hexDay, restake = 0n }) => {
      const ended = {
        stakedDays: stake.stakedDays === 5555 ? 5555 : 364,
        day: stake.lockedDay - 1,
        shares: stake.shares,
      };
      const today = {
        hexDay: Math.min(hexDay, stake.lockedDay + stake.stakedDays - 1),
        shareRate,
      };
      const mint = (changes: Partial<typeof ended>) =>
        communisMint(
          stake,
          unpaid,
          { ...wallet, ended: { ...ended, ...changes } },
          today,
        );
      expect(mint({})).toMatchObject({
        restake: true,
        amount: withReferral(restake),
      });
      // It has to lock after the bonus, and hold between once and twice the shares.
      for (const change of [
        { day: stake.lockedDay },
        { shares: stake.shares + 1n },
        { shares: (stake.shares - 1n) / 2n },
      ])
        expect(mint(change)?.restake).toBe(false);
    },
  );

  it("pays the rest once the term is over, for 37 days", () => {
    const { stake, full, start } = year;
    const end = stake.lockedDay + stake.stakedDays;
    const on = (hexDay: number, paid = unpaid) =>
      communisMint(stake, paid, wallet, { hexDay, shareRate });
    expect(on(end)).toEqual({
      bonus: "end",
      restake: false,
      amount: withReferral(full),
      staking: 0n,
    });
    expect(on(end + 37, { start, end: 0n })?.amount).toBe(
      withReferral(full - start),
    );
    expect(on(end - 1, { start, end: 0n })).toBeUndefined();
    expect(on(end, { start, end: full })).toBeUndefined();
    expect(on(end + 38, { start, end: 0n })).toBeUndefined();
  });

  it("asks for as much of the end bonus as the wallet's stake is short of", () => {
    const { stake, full } = year;
    const today = { hexDay: stake.lockedDay + stake.stakedDays, shareRate };
    const mint = (needed: bigint, staked: bigint) =>
      communisMint(stake, unpaid, { ...wallet, needed, staked }, today);
    expect(mint(100n, 40n)?.staking).toBe(60n);
    expect(mint(100n, 140n)?.staking).toBe(0n);
    expect(mint(withReferral(full), 0n)?.staking).toBe(withReferral(full));
    expect(mint(withReferral(full) + 1n, 0n)).toBeUndefined();
  });

  it("offers nothing the contract would refuse", () => {
    const today = { hexDay: 2500, shareRate };
    const mint = (shares: bigint, lockedDay: number, days: number) =>
      communisMint(
        stakeOf(500000000000000n, shares, lockedDay, days),
        unpaid,
        wallet,
        today,
      );
    expect(mint(20000000000000000n, 2500, 180)).toBeDefined();
    expect(mint(20000000000000000n, 2500, 179)).toBeUndefined();
    expect(mint(20000000000000000n, 2501, 180)).toBeUndefined();
    expect(mint(9_999n, 2500, 180)).toBeUndefined();
  });
});

describe("communisAbi", () => {
  it("matches the contract's full ABI", () => {
    const known = (abis.communisAbi as Abi).flatMap((item) =>
      item.type === "function" ? toFunctionSignature(item) : [],
    );
    for (const item of communisAbi)
      expect(known).toContain(toFunctionSignature(item));
  });
});
