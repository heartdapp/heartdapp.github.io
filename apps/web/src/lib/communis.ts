import { type Config, readContract } from "@wagmi/core";
import { type Address, parseAbi } from "viem";
import { COMMUNIS, HEX, stakeAbis } from "./stake-reads";
import type { CommunisStake, HexStake, Stake } from "./stakes";
import type { ChainId } from "./transfer";

/** Only the functions read here. tests/abis.test.ts compares them with the contract. */
export const communisAbi = parseAbi([
  "function stakeIdStartBonusPayout(uint256) view returns (uint256)",
  "function stakeIdEndBonusPayout(uint256) view returns (uint256)",
  "function addressRestakeEndDebt(address) view returns (uint16 stakedDays, uint16 endBonusPayoutDay, uint72 sharesDebt)",
]);

/** COM that can be minted for a HEX stake now. */
export interface CommunisMint {
  /** The start bonus is a part of it, paid early. The end bonus is the rest, for a stake that served its term. */
  bonus: "start" | "end";
  /** Pays double at the start, for replacing a stake that got its end bonus. */
  restake: boolean;
  amount: bigint;
  /** The least of it that has to be staked. */
  staking: bigint;
}

/** What Communis knows of a wallet. */
export interface CommunisWallet extends CommunisStake {
  /** The stakes it ended with a bonus and hasn't replaced. */
  ended: { stakedDays: number; day: number; shares: bigint };
}

/** What a stake has had already. */
export interface CommunisPaid {
  start: bigint;
  end: bigint;
}

const MIN_SHARES = 10_000n;
const MIN_START_DAYS = 180;
const MIN_END_DAYS = 365;
const MAX_DAYS = 5555;
/** How long after its term a stake can still get its end bonus. */
const GRACE_DAYS = 37;

const E10 = 10n ** 10n;
const E15 = 10n ** 15n;
const least = (a: bigint, b: bigint) => (a < b ? a : b);

/** Everything a stake can ever mint, and the share rate it started at. */
function fullPayout({ hearts, shares, stakedDays }: HexStake) {
  const days = BigInt(stakedDays);
  const bonusHearts = (longerDays: bigint) =>
    (hearts *
      (longerDays * 15n * 10n ** 16n + least(hearts, 15n * E15) * 1820n)) /
    (273n * 10n ** 18n);
  const rate =
    ((hearts + bonusHearts(least(days - 1n, 3640n))) * 100_000n) / shares;
  // HEX pays no more for terms over ten years. Communis does.
  const allShares = ((hearts + bonusHearts(days - 1n)) * 10n ** 17n) / rate;
  return { rate, full: (allShares * ((days * E15) / 5555n)) / E15 };
}

/** The part of it that is paid at the start, less for a stake that locked at a lower share rate. */
function startPayout(
  { stakedDays, lockedDay }: HexStake,
  { rate, full }: ReturnType<typeof fullPayout>,
  { hexDay, shareRate }: { hexDay: number; shareRate: bigint },
  restake: boolean,
) {
  const days = BigInt(stakedDays);
  const later = (from: bigint, over: bigint, by: bigint) =>
    (by * E10 * (((days - from) * E10) / over)) / E10;
  const divisor = restake
    ? 5n * E10 - later(365n, 5190n, 3n)
    : stakedDays >= MIN_END_DAYS
      ? 10n * E10 - later(365n, 5190n, 6n)
      : 20n * E10 - later(180n, 185n, 10n);
  const payout = (full * E10) / divisor;
  return hexDay === lockedDay
    ? payout
    : (payout * ((rate * E15) / shareRate)) / E15;
}

/** Whether a stake replaces the ones a wallet ended, by Communis's rules. */
const replaces = (
  { stakedDays, lockedDay, shares }: HexStake,
  { ended }: CommunisWallet,
) =>
  stakedDays >= MIN_END_DAYS &&
  ended.day > 0 &&
  lockedDay > ended.day &&
  (stakedDays === MAX_DAYS || stakedDays > ended.stakedDays) &&
  shares >= ended.shares &&
  shares <= 2n * ended.shares;

/** The COM a HEX stake can mint today, following the contract to the last digit. */
export function communisMint(
  stake: HexStake,
  paid: CommunisPaid,
  wallet: CommunisWallet,
  today: { hexDay: number; shareRate: bigint },
): CommunisMint | undefined {
  const { shares, stakedDays, lockedDay } = stake;
  if (shares < MIN_SHARES || paid.end > 0n) return;
  const payout = fullPayout(stake);
  // The contract adds 1% for the referrer, which is the wallet itself here.
  const withReferral = (amount: bigint) => amount + amount / 100n;

  const endDay = lockedDay + stakedDays;
  if (
    stakedDays >= MIN_END_DAYS &&
    today.hexDay >= endDay &&
    today.hexDay <= endDay + GRACE_DAYS
  ) {
    const amount = withReferral(payout.full - paid.start);
    const { needed, staked } = wallet;
    const staking = needed > staked ? needed - staked : 0n;
    return staking > amount
      ? undefined
      : { bonus: "end", restake: false, amount, staking };
  }
  if (
    paid.start > 0n ||
    stakedDays < MIN_START_DAYS ||
    today.hexDay < lockedDay
  )
    return;
  const restake = replaces(stake, wallet);
  const amount = withReferral(startPayout(stake, payout, today, restake));
  return amount > 0n
    ? { bonus: "start", restake, amount, staking: 0n }
    : undefined;
}

/** The COM each HEX stake can mint now, by its key. Those with none are left out. HSIs can't mint any. */
export async function readCommunisMints(
  config: Config,
  account: Address,
  chainId: ChainId,
  stakes: Stake[],
  wallet: CommunisStake,
): Promise<Map<string, CommunisMint>> {
  const native = stakes.flatMap((stake) => (stake.kind === "hex" ? stake : []));
  if (native.length === 0) return new Map();
  const com = { chainId, address: COMMUNIS, abi: communisAbi } as const;
  const hex = { chainId, address: HEX, abi: stakeAbis.hex } as const;
  const [info, today, [stakedDays, day, shares], paid] = await Promise.all([
    readContract(config, { ...hex, functionName: "globalInfo" }),
    readContract(config, { ...hex, functionName: "currentDay" }),
    readContract(config, {
      ...com,
      functionName: "addressRestakeEndDebt",
      args: [account],
    }),
    Promise.all(
      native.map(async ({ raw }) => {
        const [start, end] = await Promise.all(
          (["stakeIdStartBonusPayout", "stakeIdEndBonusPayout"] as const).map(
            (functionName) =>
              readContract(config, {
                ...com,
                functionName,
                args: [BigInt(raw.id)],
              }),
          ),
        );
        return { start: start ?? 0n, end: end ?? 0n };
      }),
    ),
  ]);
  return new Map(
    native.flatMap(({ key, raw }, index) => {
      const mint = communisMint(
        raw,
        paid[index] ?? { start: 0n, end: 0n },
        { ...wallet, ended: { stakedDays, day, shares } },
        { hexDay: Number(today), shareRate: info[2] },
      );
      return mint ? [[key, mint] as const] : [];
    }),
  );
}
