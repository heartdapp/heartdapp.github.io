import { type Config, readContract } from "@wagmi/core";
import { type Address, getAddress, parseAbi } from "viem";
import {
  cacheCommunisPaid,
  getCachedCommunisPaid,
  invalidateCommunisPaid,
} from "./history-cache";
import { mapBatched, stakeAbis, tokenAddress } from "./stake-reads";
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
  if (hearts <= 0n || shares <= 0n || stakedDays < 1)
    return { rate: 0n, full: 0n };
  const days = BigInt(stakedDays);
  const bonusHearts = (longerDays: bigint) =>
    (hearts *
      (longerDays * 15n * 10n ** 16n + least(hearts, 15n * E15) * 1820n)) /
    (273n * 10n ** 18n);
  const rate =
    ((hearts + bonusHearts(least(days - 1n, 3640n))) * 100_000n) / shares;
  if (rate <= 0n) return { rate: 0n, full: 0n };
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
  if (rate <= 0n || full <= 0n) return 0n;
  const days = BigInt(stakedDays);
  const later = (from: bigint, over: bigint, by: bigint) =>
    (by * E10 * (((days - from) * E10) / over)) / E10;
  const divisor = restake
    ? 5n * E10 - later(365n, 5190n, 3n)
    : stakedDays >= MIN_END_DAYS
      ? 10n * E10 - later(365n, 5190n, 6n)
      : 20n * E10 - later(180n, 185n, 10n);
  if (divisor <= 0n) return 0n;
  const payout = (full * E10) / divisor;
  if (hexDay === lockedDay) return payout;
  if (shareRate <= 0n) return 0n;
  return (payout * ((rate * E15) / shareRate)) / E15;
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
  if (payout.rate <= 0n || payout.full <= 0n) return;
  // The contract adds 1% for the referrer, which is the wallet itself here.
  const withReferral = (amount: bigint) => amount + amount / 100n;

  const endDay = lockedDay + stakedDays;
  if (
    stakedDays >= MIN_END_DAYS &&
    today.hexDay >= endDay &&
    today.hexDay <= endDay + GRACE_DAYS
  ) {
    if (payout.full <= paid.start) return;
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

const NO_ENDED = { stakedDays: 0, day: 0, shares: 0n } as const;

/**
 * Computes mints across multiple stakes of one wallet on one chain, awarding Communis's single-use
 * `addressRestakeEndDebt` restake bonus to at most one qualifying stake (the highest-gain one).
 */
export function communisMintsFor(
  entries: readonly { key: string; stake: HexStake; paid: CommunisPaid }[],
  wallet: CommunisWallet,
  today: { hexDay: number; shareRate: bigint },
): Map<string, CommunisMint> {
  const withoutRestake = { ...wallet, ended: NO_ENDED };
  const evaluated = entries.map(({ key, stake, paid }) => {
    const withRestake = communisMint(stake, paid, wallet, today);
    const base = withRestake?.restake
      ? communisMint(stake, paid, withoutRestake, today)
      : withRestake;
    return { key, stake, withRestake, base };
  });

  // Communis clears `addressRestakeEndDebt` on first use, so at most one stake can claim restake.
  let bestRestakeKey: string | undefined;
  let bestGain = -1n;
  let bestId = Number.POSITIVE_INFINITY;
  for (const { key, stake, withRestake, base } of evaluated) {
    if (!withRestake?.restake) continue;
    const gain = withRestake.amount - (base?.amount ?? 0n);
    if (gain > bestGain || (gain === bestGain && stake.id < bestId)) {
      bestGain = gain;
      bestId = stake.id;
      bestRestakeKey = key;
    }
  }

  return new Map(
    evaluated.flatMap(({ key, withRestake, base }) => {
      const mint = key === bestRestakeKey ? withRestake : base;
      return mint ? [[key, mint] as const] : [];
    }),
  );
}

/** The COM each HEX stake can mint now, by its key. Those with none are left out. HSIs can't mint any. */
export async function readCommunisMints(
  config: Config,
  rawAccount: Address,
  chainId: ChainId,
  stakes: Stake[],
  wallet: CommunisStake,
  signal?: AbortSignal,
): Promise<Map<string, CommunisMint>> {
  signal?.throwIfAborted();
  const native = stakes.flatMap((stake) =>
    stake.kind === "hex" &&
    stake.raw.shares >= MIN_SHARES &&
    stake.raw.stakedDays >= MIN_START_DAYS
      ? stake
      : [],
  );
  if (native.length === 0) return new Map();
  const account = getAddress(rawAccount);
  const com = {
    chainId,
    address: tokenAddress(chainId, "COM"),
    abi: communisAbi,
  } as const;
  const hex = {
    chainId,
    address: tokenAddress(chainId, "HEX"),
    abi: stakeAbis.hex,
  } as const;
  const [info, today, [stakedDays, day, shares], settled] = await Promise.all([
    readContract(config, { ...hex, functionName: "globalInfo" }),
    readContract(config, { ...hex, functionName: "currentDay" }),
    readContract(config, {
      ...com,
      functionName: "addressRestakeEndDebt",
      args: [account],
    }),
    mapBatched(
      native,
      async ({ key, raw }) => {
        try {
          const id = BigInt(raw.id);
          const readPaid = async (kind: "start" | "end") => {
            const cached = getCachedCommunisPaid(config, chainId, id, kind);
            if (cached !== undefined) return cached;
            const amount =
              (await readContract(config, {
                ...com,
                functionName:
                  kind === "start"
                    ? "stakeIdStartBonusPayout"
                    : "stakeIdEndBonusPayout",
                args: [id],
              })) ?? 0n;
            if (amount > 0n)
              cacheCommunisPaid(config, chainId, id, kind, amount);
            else invalidateCommunisPaid(config, chainId, id, kind);
            return amount;
          };
          const [start, end] = await Promise.all([
            readPaid("start"),
            raw.stakedDays >= MIN_END_DAYS ? readPaid("end") : 0n,
          ]);
          return {
            status: "fulfilled" as const,
            value: {
              key,
              stake: raw,
              paid: { start, end },
            },
          };
        } catch (reason) {
          return { status: "rejected" as const, reason };
        }
      },
      undefined,
      undefined,
      signal,
    ),
  ]);
  const fulfilled = settled.flatMap((item) =>
    item.status === "fulfilled" ? [item.value] : [],
  );
  if (fulfilled.length === 0) {
    const firstError = settled.find((item) => item.status === "rejected");
    if (firstError?.status === "rejected") throw firstError.reason;
    return new Map();
  }
  return communisMintsFor(
    fulfilled,
    { ...wallet, ended: { stakedDays, day, shares } },
    { hexDay: Number(today), shareRate: info[2] },
  );
}
