import type { PriceOf, StakedAmount } from "./valuation";

/** A HEX stake as the contract stores it. */
export interface HexStake {
  hearts: bigint;
  shares: bigint;
  lockedDay: number;
  stakedDays: number;
  /** The day someone stopped its late penalty by accounting for it, or 0. */
  unlockedDay: number;
}

/** A HEX stake Hedron holds for someone, directly or as an NFT. */
export interface HsiStake extends HexStake {
  tokenId?: bigint;
  mintedDays: number;
  launchBonus: number;
  isLoaned: boolean;
}

export interface IcosaStake {
  kind: "hdrn" | "icsa" | "nft";
  tokenId?: bigint;
  /** Staked HDRN or ICSA. An NFT stake has none to return. */
  amount: bigint;
  /** The day its minimum term counts from. Adding to the stake resets it. */
  termDay: number;
  minDays: number;
  earnedIcsa: bigint;
  earnedHdrn: bigint;
}

/** Pool or TEAM tokens locked for whole stakes of a pool. */
export interface LockedStake {
  symbol: string;
  /** The pool whose stakes it follows. */
  pool: string;
  amount: bigint;
  /** The last pool period it is committed to. */
  expiryPeriod: number;
}

/** Everything one wallet has staked on one chain. */
export interface AccountStakes {
  chainId: number;
  hedronDay: number;
  hex: HexStake[];
  hsis: HsiStake[];
  icosa: IcosaStake[];
  locked: LockedStake[];
  /** COM staked with Communis. */
  communis: bigint;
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
  chainId: number;
  hexDay: number;
  /** Hearts paid per share before each day, so the difference between two days is what a share earned. */
  paidPerShare: number[];
  pools: Record<string, PoolStake>;
}

export interface StakeAmount {
  symbol: string;
  amount: number;
}

/** A stake as the drawer lists it. */
export interface Stake {
  key: string;
  kind: "hex" | "hsi" | "icosa" | "nft" | "pool" | "locked" | "communis";
  /** The asset it belongs to, even while it holds none of it. */
  asset: string;
  chainId: number;
  tokenId?: bigint;
  /** What was put in. Missing when that was another asset, or an Icosa NFT. */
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
}

/** Maximus pools. Each keeps one HEX stake, and its token is a share of it. */
export const POOLS = ["MAXI", "DECI", "LUCKY", "TRIO", "BASE"];
/** The assets that can be staked, or are shares of a stake. */
export const STAKING_SYMBOLS = new Set([
  "HEX",
  "HDRN",
  "ICSA",
  "COM",
  "TEAM",
  ...POOLS,
]);

/** Diamond Hands clubs and TEAM lock tokens for a pool's whole stakes. Days are fixed in the pools. */
export const LOCKS = [
  { symbol: "DECI", pool: "DECI", stakeDays: 3696, reloadDays: 14 },
  { symbol: "LUCKY", pool: "LUCKY", stakeDays: 2555, reloadDays: 14 },
  { symbol: "TRIO", pool: "TRIO", stakeDays: 1111, reloadDays: 7 },
  { symbol: "BASE", pool: "BASE", stakeDays: 369, reloadDays: 7 },
  { symbol: "TEAM", pool: "BASE", stakeDays: 369, reloadDays: 7 },
] as const;

const DAY_MS = 86_400_000;
const HEX_LAUNCH = 1_575_331_200_000;
const HEDRON_LAUNCH = 1_645_833_600_000;
export const hexDate = (day: number) => HEX_LAUNCH + day * DAY_MS;
const hedronDate = (day: number) => HEDRON_LAUNCH + day * DAY_MS;

const served = (days: number, term: number) =>
  Math.min(Math.max(0, days / term), 1);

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
    ((staked + interest) * Math.min(lateDays, LATE_SCALE_DAYS)) /
    LATE_SCALE_DAYS;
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
export function mintableHdrn(stake: HsiStake, hexDay: number): number {
  if (stake.isLoaned) return 0;
  const daysServed = Math.min(hexDay - stake.lockedDay, stake.stakedDays);
  const days = Math.max(0, daysServed - stake.mintedDays);
  const hdrn = (Number(stake.shares) / 1e12) * 1000 * days;
  return stake.launchBonus > 0 ? (hdrn * (10 + stake.launchBonus)) / 10 : hdrn;
}

/** The first HEX day locked tokens can leave without a penalty. Someone restarts each pool stake by hand, so it can be later. */
export function unlockDay(
  { symbol, expiryPeriod }: Pick<LockedStake, "symbol" | "expiryPeriod">,
  { stake, period, reloadEndDay }: PoolStake,
): number | undefined {
  const lock = LOCKS.find((one) => one.symbol === symbol);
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
  communis,
}: AccountStakes) =>
  communis > 0n || [hex, hsis, icosa, locked].some(({ length }) => length > 0);

/** Adds up amounts of the same token. */
export function sumBySymbol(amounts: StakeAmount[]): StakeAmount[] {
  const totals = new Map<string, number>();
  for (const { symbol, amount } of amounts)
    totals.set(symbol, (totals.get(symbol) ?? 0) + amount);
  return [...totals].map(([symbol, amount]) => ({ symbol, amount }));
}

/** Every stake the wallets have on one chain. */
function listStakes(wallets: AccountStakes[], chain: ChainStaking): Stake[] {
  const { chainId, hexDay, pools } = chain;
  const stakes: Omit<Stake, "key" | "chainId">[] = [];

  const hexStake = (stake: HexStake) => {
    const { staked, interest, latePenalty } = hexReturn(stake, chain);
    return {
      staked: { symbol: "HEX", amount: staked },
      earned: some([{ symbol: "HEX", amount: interest }]),
      latePenalty: latePenalty || undefined,
      tShares: Number(stake.shares) / 1e12,
      ...hexStatus(stake, hexDay),
    };
  };

  for (const { hedronDay, hex, hsis, icosa, locked, communis } of wallets) {
    for (const stake of hex)
      stakes.push({ kind: "hex", asset: "HEX", ...hexStake(stake) });

    for (const stake of hsis) {
      const { earned, ...rest } = hexStake(stake);
      const mintable = mintableHdrn(stake, hexDay);
      stakes.push({
        kind: "hsi",
        asset: "HDRN",
        tokenId: stake.tokenId,
        isLoaned: stake.isLoaned,
        ...rest,
        earned: [...earned, ...some([{ symbol: "HDRN", amount: mintable }])],
      });
    }

    for (const stake of icosa) {
      const asset = stake.kind === "hdrn" ? "HDRN" : "ICSA";
      const earned = some([
        { symbol: "ICSA", amount: Number(stake.earnedIcsa) / 1e9 },
        { symbol: "HDRN", amount: Number(stake.earnedHdrn) / 1e9 },
      ]);
      if (stake.kind === "nft") {
        stakes.push({
          kind: "nft",
          asset,
          tokenId: stake.tokenId,
          earned,
          status: "free",
        });
        continue;
      }
      const endDay = stake.termDay + stake.minDays;
      stakes.push({
        kind: "icosa",
        asset,
        staked: { symbol: asset, amount: Number(stake.amount) / 1e9 },
        earned,
        status: hedronDay < endDay ? "active" : "ended",
        end: hedronDate(endDay),
        progress: served(hedronDay - stake.termDay, stake.minDays),
      });
    }

    for (const lock of locked) {
      const pool = pools[lock.pool];
      if (!pool) continue;
      const day = unlockDay(lock, pool);
      stakes.push({
        kind: "locked",
        asset: lock.symbol,
        staked: { symbol: lock.symbol, amount: Number(lock.amount) / 1e8 },
        earned: [],
        status: lock.expiryPeriod < pool.period ? "free" : "active",
        end: day && hexDate(day),
      });
    }

    if (communis > 0n)
      stakes.push({
        kind: "communis",
        asset: "COM",
        staked: { symbol: "COM", amount: Number(communis) / 1e12 },
        earned: [],
        status: "free",
      });
  }

  return stakes.map((stake, index) => ({
    ...stake,
    chainId,
    key: `${chainId} ${index}`,
  }));
}

/**
 * The stakes on one chain that hold an asset, with only their part of it. An HSI's HEX is listed under
 * HEX, and the HDRN it earned under HDRN. `balance` is all the wallets have of the asset there, locked or
 * not, which for a pool token is a share of the pool's stake.
 */
export function stakesOf(
  symbol: string,
  wallets: AccountStakes[],
  chain: ChainStaking,
  balance: number,
): Stake[] {
  const { chainId, hexDay, pools } = chain;
  const stakes = listStakes(wallets, chain)
    .filter(
      (stake) =>
        stake.asset === symbol ||
        contentsOf(stake).some((held) => held.symbol === symbol),
    )
    .map((stake) => ({
      ...stake,
      staked: stake.staked?.symbol === symbol ? stake.staked : undefined,
      earned: stake.earned.filter((one) => one.symbol === symbol),
      latePenalty: symbol === "HEX" ? stake.latePenalty : undefined,
    }));
  const pool = pools[symbol];
  const share = pool && (balance * 1e8) / Number(pool.supply);
  if (pool?.stake && share) {
    const { staked, interest, latePenalty } = hexReturn(pool.stake, chain);
    stakes.push({
      key: `${chainId} pool`,
      kind: "pool",
      asset: symbol,
      chainId,
      staked: { symbol: "HEX", amount: staked * share },
      earned: some([{ symbol: "HEX", amount: interest * share }]),
      latePenalty: latePenalty * share || undefined,
      ...hexStatus(pool.stake, hexDay),
    });
  }
  return stakes;
}

const sizeOf = ({ staked, earned }: Stake) =>
  (staked ?? earned[0])?.amount ?? 0;

/** The next to end first, then those with no end. */
export const bySoonest = (a: Stake, b: Stake) =>
  (a.end ?? Number.POSITIVE_INFINITY) - (b.end ?? Number.POSITIVE_INFINITY) ||
  sizeOf(b) - sizeOf(a);

/** All that a stake holds: what was put in and what it earned, less any late penalty. */
export const contentsOf = ({
  staked,
  earned,
  latePenalty = 0,
}: Stake): StakeAmount[] => [
  ...(staked ? [staked] : []),
  ...earned,
  ...(latePenalty > 0 ? [{ symbol: "HEX", amount: -latePenalty }] : []),
];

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
  return usd;
}

/** How much of an asset its stakes hold, and its value. For a pool token that is its share of the pool's HEX, without a value. */
export function totalStaked(
  symbol: string,
  stakes: Stake[],
  priceOf: PriceOf,
): StakeAmount & { usd?: number } {
  const shares = stakes.filter(({ kind }) => kind === "pool");
  let amount = 0;
  let usd: number | undefined;
  for (const stake of shares.length > 0 ? shares : stakes) {
    if (stake.isLoaned) continue;
    for (const held of contentsOf(stake)) amount += held.amount;
    const value = stakeValue(stake, priceOf);
    if (value !== undefined) usd = (usd ?? 0) + value;
  }
  return { symbol: shares.length > 0 ? "HEX" : symbol, amount, usd };
}

/** What the wallets' stakes on one chain add to each token's balance. A loaned HSI adds nothing, but its asset is still listed. */
export const stakedAmounts = (
  wallets: AccountStakes[],
  chain: ChainStaking,
): StakedAmount[] =>
  sumBySymbol(
    listStakes(wallets, chain).flatMap((stake) => [
      { symbol: stake.asset, amount: 0 },
      ...(stake.isLoaned ? [] : contentsOf(stake)),
    ]),
  ).map((total) => ({ ...total, chainId: chain.chainId }));
