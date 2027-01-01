import { type Address, getAddress } from "viem";
import type { ChainId } from "./transfer";
import type { Holding, PriceOf, StakedAmount } from "./valuation";

/** A HEX stake as the contract stores it. */
export interface HexStake {
  id: number;
  /** Its place in its owner's list. It can change when another stake ends. */
  index: number;
  hearts: bigint;
  shares: bigint;
  lockedDay: number;
  stakedDays: number;
  /** The day someone stopped its late penalty by accounting for it, or 0. */
  unlockedDay: number;
}

/** A HEX stake Hedron holds for someone, directly or as an NFT. */
export interface HsiStake extends HexStake {
  address: Address;
  tokenId?: bigint;
  mintedDays: number;
  launchBonus: number;
  isLoaned: boolean;
  /** The Hedron day its loan started, how many days it was loaned for, and how many payments are made. */
  loan?: { startDay: number; loanedDays: number; payments: number };
}

export interface IcosaStake {
  kind: "hdrn" | "icsa" | "nft";
  tokenId?: bigint;
  /** Staked HDRN or ICSA. An NFT stake has none to return. */
  amount: bigint;
  startDay: number;
  /** The day its minimum term counts from. Adding to the stake resets it. */
  termDay: number;
  minDays: number;
  earnedIcsa: bigint;
  earnedHdrn: bigint;
}

/** Pool or TEAM tokens locked for whole stakes of a pool. */
export interface LockedStake {
  /** The first pool period it serves. */
  id: number;
  symbol: string;
  /** The pool whose stakes it follows. */
  pool: string;
  amount: bigint;
  /** The last pool period it is committed to. */
  expiryPeriod: number;
}

/** What a lock earned in a pool period that is over, still to be claimed. */
export interface LockReward {
  /** The locked token, and the ID of the lock it was earned with. */
  symbol: string;
  stakeId: number;
  period: number;
  /** What it is paid in. */
  ticker: string;
  /** In whole tokens. */
  amount: number;
}

/** COM staked with Communis. */
export interface CommunisStake {
  staked: bigint;
  /** Less than this staked earns no bonus. Zero until an end bonus is minted. */
  needed: bigint;
  /** The HEX day the next bonus is due. */
  bonusDay: number;
}

/** Everything one wallet has staked on one chain. */
export interface AccountStakes {
  account: Address;
  chainId: ChainId;
  hedronDay: number;
  /** Hedron's Advance-to-Mint Ratio bonus multiplier for `hedronDay`, in tenths (0 means 1x). */
  hedronMintMultiplier?: number;
  /** Fresh `getCurrentPeriod()` per Maximus pool observed alongside locked stakes. */
  poolPeriods?: Record<string, number>;
  hex: HexStake[];
  hsis: HsiStake[];
  icosa: IcosaStake[];
  locked: LockedStake[];
  rewards: LockReward[];
  communis: CommunisStake;
}

/** Live HEX globals used to estimate unstored and current-day payouts. */
export interface HexGlobals {
  lockedHeartsTotal: bigint;
  nextStakeSharesTotal: bigint;
  stakePenaltyTotal: bigint;
  stakeSharesTotal: bigint;
  totalSupply: bigint;
  storedDays: number;
}

export interface PoolStake {
  /** Missing between stakes. */
  stake?: HexStake;
  supply: bigint;
  /** Odd while the pool is staked. */
  period: number;
  /** The last day of the gap between two stakes. */
  reloadEndDay: number;
}

/** What a chain's stakes earn, the same for every wallet. */
export interface ChainStaking {
  chainId: ChainId;
  hexDay: number;
  /** Hearts paid per share before each day, so the difference between two days is what a share earned. */
  paidPerShare: number[];
  pools: Record<string, PoolStake>;
  hexGlobals?: HexGlobals;
}

export interface StakeAmount {
  symbol: string;
  amount: number;
}

/** What kind of stake it is, and how its contract stores it. */
export type StakeSource =
  | { kind: "hex"; raw: HexStake }
  | { kind: "hsi"; raw: HsiStake }
  | { kind: "icosa" | "nft"; raw: IcosaStake }
  /** Without its tokens, only its rewards are left. */
  | { kind: "locked"; raw: LockedStake }
  | { kind: "communis"; raw: CommunisStake }
  /** A share of a Maximus pool's stake, which only the pool can end. */
  | { kind: "pool"; raw: HexStake; balance?: number };

interface StakeDetails {
  /** The same for as long as the stake exists. */
  key: string;
  /** The wallet it belongs to. */
  owner: Address;
  /** What was staked. */
  asset: string;
  chainId: ChainId;
  /** The ID HEX gave it. */
  id?: number;
  tokenId?: bigint;
  /** What was put in. Missing for an Icosa NFT, and for a lock with only rewards left. */
  staked?: StakeAmount;
  /** What it adds so far, after any late penalty. */
  earned: StakeAmount[];
  latePenalty?: number;
  tShares?: number;
  isLoaned?: boolean;
  /** "free" can be taken out at any time. */
  status: "pending" | "active" | "ended" | "free";
  start?: number;
  end?: number;
  /** How much of its term it has served, from 0 to 1. */
  progress?: number;
  /** Fresh Hedron day observed when this stake was read (for Icosa quotes). */
  hedronDay?: number;
  /** Fresh pool period observed when this lock was read. */
  poolPeriod?: number;
}

/** A stake as the drawer lists it. */
export type Stake = StakeDetails & StakeSource;
/** A wallet-owned stake (excluding liquid Maximus pool shares). */
export type OwnedStake = Exclude<Stake, { kind: "pool" }>;

/** Maximus pools. Each keeps one HEX stake, and its token is a share of it. */
export const POOLS = ["MAXI", "DECI", "LUCKY", "TRIO", "BASE"];

/**
 * Diamond Hands clubs and TEAM lock tokens for a pool's whole stakes. Days are fixed in the pools, and the
 * penalty for leaving early, out of 10,000, in the clubs and TEAM.
 */
export const LOCKS = [
  {
    symbol: "DECI",
    pool: "DECI",
    stakeDays: 3696,
    reloadDays: 14,
    penalty: 2000n,
  },
  {
    symbol: "LUCKY",
    pool: "LUCKY",
    stakeDays: 2555,
    reloadDays: 14,
    penalty: 2000n,
  },
  {
    symbol: "TRIO",
    pool: "TRIO",
    stakeDays: 1111,
    reloadDays: 7,
    penalty: 2000n,
  },
  {
    symbol: "BASE",
    pool: "BASE",
    stakeDays: 369,
    reloadDays: 7,
    penalty: 2000n,
  },
  {
    symbol: "TEAM",
    pool: "BASE",
    stakeDays: 369,
    reloadDays: 7,
    penalty: 369n,
  },
] as const;
export const lockOf = (symbol: string) =>
  LOCKS.find((one) => one.symbol === symbol);

/** What someone can stake here. COM is staked as it is minted, and MAXI's only stake has started. */
export const STAKEABLE = new Set<string>([
  "HEX",
  "HDRN",
  "ICSA",
  ...LOCKS.map(({ symbol }) => symbol),
]);

const DAY_MS = 86_400_000;
const HEX_LAUNCH = 1_575_331_200_000;
/** HEX's day when Hedron launched. Hedron and Icosa count from there. */
export const HEDRON_FIRST_DAY = 816;
export const hexDate = (day: number) => HEX_LAUNCH + day * DAY_MS;
const hedronDate = (day: number) => hexDate(HEDRON_FIRST_DAY + day);

const served = (days: number, term: number) =>
  term > 0 ? Math.min(Math.max(0, days / term), 1) : 0;

const LATE_GRACE_DAYS = 14;
const LATE_SCALE_DAYS = 700;
const BIG_PAY_DAY = 352;
const HEARTS_PER_SATOSHI = 10_000;
const CLAIMABLE_ADDRESSES = 27_997_742;
const CLAIMABLE_SATOSHIS = 910_087_996_911_001;
const MASK_72 = (1n << 72n) - 1n;

/** Adds up HEX's packed daily data, with the one-time bonus that Big Pay Day's stakers share. */
export function sumDailyPayouts(
  days: readonly bigint[],
  claims: { unclaimed: bigint; claimed: bigint; addresses: bigint },
): number[] {
  const paid = [0];
  let total = 0;
  days.forEach((packed, day) => {
    const shares = Number((packed >> 72n) & MASK_72);
    let payout = Number(packed & MASK_72);
    if (day === BIG_PAY_DAY) {
      payout +=
        Number(claims.unclaimed) *
        HEARTS_PER_SATOSHI *
        (1 +
          Number(claims.addresses) / CLAIMABLE_ADDRESSES +
          Number(claims.claimed) / CLAIMABLE_SATOSHIS);
    }
    if (shares > 0) total += payout / shares;
    paid.push(total);
  });
  return paid;
}

/** What a HEX stake has earned, and what ending it late would cost. In whole HEX. */
export function hexReturn(
  stake: HexStake,
  { hexDay, paidPerShare }: Pick<ChainStaking, "hexDay" | "paidPerShare">,
) {
  const { lockedDay, stakedDays, unlockedDay } = stake;
  const endDay = lockedDay + stakedDays;
  const today = unlockedDay || hexDay;
  // A day pays once HEX has stored it.
  const lastPaid = paidPerShare.length - 1;
  const from = Math.min(lockedDay, lastPaid);
  const to = Math.max(from, Math.min(today, endDay, lastPaid));
  const staked = Number(stake.hearts) / 1e8;
  const interest =
    (Number(stake.shares) *
      ((paidPerShare[to] ?? 0) - (paidPerShare[from] ?? 0))) /
    1e8;
  const lateDays = Math.max(0, today - endDay - LATE_GRACE_DAYS);
  const latePenalty =
    lateDays >= LATE_SCALE_DAYS
      ? staked + interest
      : ((staked + interest) * lateDays) / LATE_SCALE_DAYS;
  return { staked, interest, latePenalty };
}

function hexStatus(
  { lockedDay, stakedDays }: HexStake,
  hexDay: number,
): Pick<Stake, "status" | "start" | "end" | "progress"> {
  const endDay = lockedDay + stakedDays;
  return {
    status:
      hexDay < lockedDay ? "pending" : hexDay < endDay ? "active" : "ended",
    start: hexDate(lockedDay),
    end: hexDate(endDay),
    progress: served(hexDay - lockedDay, stakedDays),
  };
}

/** HDRN an HSI can mint for the days it has served, as Hedron counts them. */
export function mintableHdrn(
  stake: HsiStake,
  hexDay: number,
  mintMultiplier = 0,
): number {
  if (stake.isLoaned) return 0;
  const daysServed = Math.min(hexDay - stake.lockedDay, stake.stakedDays);
  const days = Math.max(0, daysServed - stake.mintedDays);
  let hdrn = (Number(stake.shares) / 1e12) * 1000 * days;
  if (stake.launchBonus > 0) hdrn = (hdrn * (10 + stake.launchBonus)) / 10;
  if (mintMultiplier > 0) hdrn = (hdrn * (10 + mintMultiplier)) / 10;
  return hdrn;
}

export const LOAN_PAYMENT_DAYS = 30;
const LOAN_DEFAULT_DAYS = 90;
/**
 * The HEX day from which anyone can take a loaned HSI via Hedron `loanLiquidate`, unless another payment
 * is made before then. Hedron defaults at `loanStart + paymentsMade * 30 + 90` regardless of `loanedDays`.
 */
export const loanDeadline = ({ loan }: HsiStake) =>
  loan &&
  HEDRON_FIRST_DAY +
    loan.startDay +
    loan.payments * LOAN_PAYMENT_DAYS +
    LOAN_DEFAULT_DAYS;

/** The HEX day a loan's full `loanedDays` term finishes. */
export const loanTermEnd = ({ loan }: HsiStake) =>
  loan && HEDRON_FIRST_DAY + loan.startDay + loan.loanedDays;

/** Whether the loan liquidation deadline falls after the underlying HEX stake matures (incurring late penalties). */
export const loanOutlastsStake = (stake: HsiStake) => {
  const deadline = loanDeadline(stake);
  return (
    deadline !== undefined && deadline > stake.lockedDay + stake.stakedDays
  );
};

/** The pool period that tokens locked now serve. Those are odd. */
export const nextPeriod = (period: number) =>
  period % 2 === 1 ? period + 2 : period + 1;

/** The first HEX day locked tokens can leave without a penalty. Someone restarts each pool stake by hand, so it can be later. */
export function unlockDay(
  { symbol, expiryPeriod }: Pick<LockedStake, "symbol" | "expiryPeriod">,
  { stake, period, reloadEndDay }: PoolStake,
): number | undefined {
  const lock = lockOf(symbol);
  if (!lock || expiryPeriod < period) return;
  const poolEnd = stake && stake.lockedDay + stake.stakedDays;
  if (expiryPeriod === period) return poolEnd;
  const reloadEnd =
    period % 2 === 1
      ? poolEnd && poolEnd + lock.reloadDays
      : reloadEndDay || undefined;
  // The pool stakes the day after the gap, and HEX locks that a day later.
  return reloadEnd && reloadEnd + 1 + lock.stakeDays + 1;
}

const some = (amounts: StakeAmount[]) =>
  amounts.filter(({ amount }) => amount > 0);

export const hasStakes = ({
  hex,
  hsis,
  icosa,
  locked,
  rewards,
  communis,
}: AccountStakes) =>
  communis.staked > 0n ||
  [hex, hsis, icosa, locked, rewards].some(({ length }) => length > 0);

/** Icosa's shortest term by a stake's part of the supply, out of 100,000. */
const ICOSA_TERMS = [
  [1_000n, 360],
  [100n, 270],
  [10n, 180],
  [1n, 90],
] as const;
/** How many days Icosa locks a stake for, in full. */
export const icosaTerm = (amount: bigint, supply: bigint): number =>
  ICOSA_TERMS.find(([part]) => amount * 100_000n >= supply * part)?.[1] ?? 30;

const BONUS_EVERY_DAYS = 91;

/** The COM that staked COM has earned: an eightieth of it every 91 days. */
export function communisBonus(
  { staked, needed, bonusDay }: CommunisStake,
  hexDay: number,
): bigint {
  if (needed === 0n || staked < needed || hexDay < bonusDay) return 0n;
  const due = Math.floor((hexDay - bonusDay) / BONUS_EVERY_DAYS) + 1;
  return (staked * BigInt(due)) / 80n;
}

/** The HEX day staked COM earns its next bonus. Missing while it earns none. */
export function nextBonusDay(
  { staked, needed, bonusDay }: CommunisStake,
  hexDay: number,
): number | undefined {
  if (needed === 0n || staked < needed) return;
  const due = Math.floor((hexDay - bonusDay) / BONUS_EVERY_DAYS) + 1;
  return bonusDay + Math.max(0, due) * BONUS_EVERY_DAYS;
}

/** Adds up amounts of the same token. */
export function sumBySymbol(amounts: StakeAmount[]): StakeAmount[] {
  const totals = new Map<string, number>();
  for (const { symbol, amount } of amounts)
    totals.set(symbol, (totals.get(symbol) ?? 0) + amount);
  return [...totals].map(([symbol, amount]) => ({ symbol, amount }));
}

/** Every stake the wallets have on one chain, with all it holds. */
export function listStakes(
  wallets: AccountStakes[],
  chain: ChainStaking,
): OwnedStake[] {
  const { chainId, hexDay, pools } = chain;
  const stakes: OwnedStake[] = [];
  const seenWallets = new Set<Address>();

  const hexStake = (stake: HexStake) => {
    const { staked, interest, latePenalty } = hexReturn(stake, chain);
    return {
      id: stake.id,
      asset: "HEX",
      staked: { symbol: "HEX", amount: staked },
      earned: some([{ symbol: "HEX", amount: interest }]),
      latePenalty: latePenalty || undefined,
      tShares: Number(stake.shares) / 1e12,
      ...hexStatus(stake, hexDay),
    };
  };

  for (const wallet of wallets) {
    const account = getAddress(wallet.account);
    if (seenWallets.has(account)) continue;
    seenWallets.add(account);

    const {
      hedronDay,
      hedronMintMultiplier = 0,
      poolPeriods,
      hex,
      hsis,
      icosa,
      locked,
      rewards,
      communis,
    } = wallet;
    const add = (
      name: string | number | bigint | undefined,
      stake: Omit<StakeDetails, "key" | "owner" | "chainId"> &
        Exclude<StakeSource, { kind: "pool" }>,
    ) =>
      stakes.push({
        ...stake,
        owner: account,
        chainId,
        key: [chainId, account, stake.kind, stake.asset, name].join(" "),
      });

    const seenHex = new Set<number>();
    for (const raw of hex) {
      if (seenHex.has(raw.id)) continue;
      seenHex.add(raw.id);
      add(raw.id, { kind: "hex", raw, ...hexStake(raw) });
    }

    const hsisById = new Map<number, HsiStake>();
    for (const raw of hsis) {
      const existing = hsisById.get(raw.id);
      if (
        !existing ||
        (existing.tokenId === undefined && raw.tokenId !== undefined)
      )
        hsisById.set(raw.id, raw);
    }
    for (const raw of hsisById.values()) {
      const { earned, ...rest } = hexStake(raw);
      const mintable = mintableHdrn(raw, hexDay, hedronMintMultiplier);
      add(raw.id, {
        kind: "hsi",
        raw,
        tokenId: raw.tokenId,
        isLoaned: raw.isLoaned,
        ...rest,
        earned: [...earned, ...some([{ symbol: "HDRN", amount: mintable }])],
      });
    }

    for (const raw of icosa) {
      const asset = raw.kind === "hdrn" ? "HDRN" : "ICSA";
      const earned = some([
        { symbol: "ICSA", amount: Number(raw.earnedIcsa) / 1e9 },
        { symbol: "HDRN", amount: Number(raw.earnedHdrn) / 1e9 },
      ]);
      if (raw.kind === "nft") {
        add(raw.tokenId, {
          kind: "nft",
          raw,
          asset,
          tokenId: raw.tokenId,
          earned,
          status: "free",
        });
        continue;
      }
      const endDay = raw.termDay + raw.minDays;
      add(undefined, {
        kind: "icosa",
        raw,
        asset,
        staked: { symbol: asset, amount: Number(raw.amount) / 1e9 },
        earned,
        status: hedronDay < endDay ? "active" : "ended",
        end: hedronDate(endDay),
        progress: served(hedronDay - raw.termDay, raw.minDays),
        hedronDay,
      });
    }

    const rewardsByLock = new Map<string, StakeAmount[]>();
    for (const { symbol, stakeId, ticker, amount } of rewards) {
      const key = `${symbol}\0${stakeId}`;
      let list = rewardsByLock.get(key);
      if (!list) {
        list = [];
        rewardsByLock.set(key, list);
      }
      list.push({ symbol: ticker, amount });
    }
    for (const raw of locked) {
      const pool = pools[raw.pool];
      if (!pool) continue;
      const period = Math.max(pool.period, poolPeriods?.[raw.pool] ?? 0);
      const freshPool =
        period === pool.period
          ? pool
          : {
              ...pool,
              period,
              // If period advanced beyond stale `chain.pools`, don't reuse an outdated reloadEndDay.
              reloadEndDay:
                period % 2 === 0 && pool.stake
                  ? pool.stake.lockedDay +
                    pool.stake.stakedDays +
                    (lockOf(raw.symbol)?.reloadDays ?? 0)
                  : pool.reloadEndDay,
            };
      const day = unlockDay(raw, freshPool);
      const over = raw.expiryPeriod < period;
      const lockRewards = rewardsByLock.get(`${raw.symbol}\0${raw.id}`);
      add(raw.id, {
        kind: "locked",
        raw,
        asset: raw.symbol,
        staked:
          raw.amount > 0n
            ? { symbol: raw.symbol, amount: Number(raw.amount) / 1e8 }
            : undefined,
        earned: lockRewards ? sumBySymbol(lockRewards) : [],
        status: over || raw.amount === 0n ? "free" : "active",
        end: day && hexDate(day),
        poolPeriod: period,
      });
    }

    if (communis.staked > 0n)
      add(undefined, {
        kind: "communis",
        raw: communis,
        asset: "COM",
        staked: { symbol: "COM", amount: Number(communis.staked) / 1e12 },
        earned: some([
          {
            symbol: "COM",
            amount: Number(communisBonus(communis, hexDay)) / 1e12,
          },
        ]),
        status: "free",
      });
  }

  return stakes;
}

/** What a wallet's pool tokens are of their pool's HEX stake, or nothing between two of them. `balance` is in whole tokens. */
export function poolShare(
  symbol: string,
  chain: ChainStaking,
  owner: Address,
  balance: number,
): Stake | undefined {
  const pool = chain.pools[symbol];
  if (!pool?.stake || pool.supply <= 0n || balance <= 0) return;
  const share = (balance * 1e8) / Number(pool.supply);
  const { staked, interest, latePenalty } = hexReturn(pool.stake, chain);
  return {
    key: `${chain.chainId} ${owner} pool ${symbol}`,
    owner,
    kind: "pool",
    raw: pool.stake,
    balance,
    asset: symbol,
    chainId: chain.chainId,
    staked: { symbol: "HEX", amount: staked * share },
    earned: some([{ symbol: "HEX", amount: interest * share }]),
    latePenalty: latePenalty * share || undefined,
    ...hexStatus(pool.stake, chain.hexDay),
  };
}

const sizeOf = ({ staked, earned }: Stake) =>
  (staked ?? earned[0])?.amount ?? 0;

/** The next to end first, then those with no end. */
export const bySoonest = (a: Stake, b: Stake) =>
  (a.end ?? Number.POSITIVE_INFINITY) - (b.end ?? Number.POSITIVE_INFINITY) ||
  sizeOf(b) - sizeOf(a);

/** All that a stake holds: what was put in and what it earned, less any late penalty. */
export function contentsOf({
  staked,
  earned,
  latePenalty = 0,
}: Stake): StakeAmount[] {
  const combined = sumBySymbol([
    ...(staked ? [staked] : []),
    ...earned,
    ...(latePenalty > 0 ? [{ symbol: "HEX", amount: -latePenalty }] : []),
  ]);
  return combined
    .map(({ symbol, amount }) => ({ symbol, amount: Math.max(0, amount) }))
    .filter(({ amount }) => amount > 0);
}

export interface PoolFairValue {
  /** What the pool share's underlying HEX (principal + earned − late penalty) is worth at HEX's price. */
  usd: number;
  /**
   * Market price relative to fair value: negative means a discount (cheaper than backing HEX),
   * positive means a premium (more expensive than backing HEX).
   */
  spread?: number;
}

/** Fair (backing) value of a Maximus pool share, and its market discount or premium. */
export function poolFairValue(
  stake: Stake,
  priceOf: PriceOf,
): PoolFairValue | undefined {
  if (stake.kind !== "pool") return;
  const hexPrice = priceOf(stake.chainId, "HEX");
  if (hexPrice === undefined) return;
  const backingHex = contentsOf(stake)
    .filter(({ symbol }) => symbol === "HEX")
    .reduce((sum, { amount }) => sum + amount, 0);
  const usd = backingHex * hexPrice;
  const tokenPrice = priceOf(stake.chainId, stake.asset);
  const marketUsd =
    stake.balance !== undefined && tokenPrice !== undefined
      ? stake.balance * tokenPrice
      : undefined;
  const spread =
    usd > 0 && marketUsd !== undefined ? (marketUsd - usd) / usd : undefined;
  return { usd, spread };
}

/**
 * What a stake is worth now, or nothing when a price is missing. A loaned HSI also owes HDRN, so it gets no
 * value. Neither does a share of a pool, because its token already has a price of its own.
 */
export function stakeValue(stake: Stake, priceOf: PriceOf): number | undefined {
  if (stake.isLoaned || stake.kind === "pool") return;
  let usd = 0;
  for (const { symbol, amount } of contentsOf(stake)) {
    const price = priceOf(stake.chainId, symbol);
    if (price === undefined) return;
    usd += amount * price;
  }
  return Math.max(0, usd);
}

/** What stakes add to each token's balance. A loaned HSI or pool share adds nothing. */
export const stakedAmounts = (stakes: readonly Stake[]): StakedAmount[] =>
  stakes.flatMap((stake) =>
    stake.isLoaned || stake.kind === "pool"
      ? []
      : contentsOf(stake).map((held) => ({ ...held, chainId: stake.chainId })),
  );

/**
 * Stakes as assets of their own, one for each token that was staked. The amount is what they hold of that
 * token. The value also counts what they earned in others, only when every component of each stake on that
 * chain has a price (matching `stakeValue`). One that is loaned adds nothing to either; pool shares are excluded.
 */
export function stakedHoldings(
  stakes: readonly Stake[],
  priceOf: PriceOf,
): Holding[] {
  const bySymbol = new Map<
    string,
    { holding: Holding; incomplete: Set<number> }
  >();
  for (const stake of stakes) {
    if (stake.kind === "pool") continue;
    const { asset, chainId, isLoaned } = stake;
    let entry = bySymbol.get(asset);
    if (!entry) {
      entry = {
        holding: {
          symbol: asset,
          staked: true,
          amount: 0,
          chains: [],
        },
        incomplete: new Set(),
      };
      bySymbol.set(asset, entry);
    }
    const { holding: held, incomplete } = entry;
    let here = held.chains.find((chain) => chain.chainId === chainId);
    if (!here) {
      here = { chainId, symbol: asset, amount: 0 };
      held.chains.push(here);
    }
    if (isLoaned) continue;

    const contents = contentsOf(stake);
    for (const { symbol, amount } of contents) {
      if (symbol !== asset) continue;
      held.amount += amount;
      here.amount += amount;
    }

    const value = stakeValue(stake, priceOf);
    if (value === undefined) {
      incomplete.add(chainId);
      here.usd = undefined;
    } else if (!incomplete.has(chainId) && contents.length > 0) {
      here.usd = Math.max(0, (here.usd ?? 0) + value);
    }
  }

  return [...bySymbol.values()].map(({ holding }) => {
    let totalUsd: number | undefined;
    for (const chain of holding.chains) {
      if (chain.usd !== undefined)
        totalUsd = Math.max(0, (totalUsd ?? 0) + chain.usd);
    }
    return totalUsd === undefined ? holding : { ...holding, usd: totalUsd };
  });
}
