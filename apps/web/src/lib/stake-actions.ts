import {
  type Config,
  getConnection,
  readContract,
  simulateContract,
} from "@wagmi/core";
import {
  type Abi,
  type Address,
  type ContractFunctionArgs,
  type ContractFunctionName,
  erc20Abi,
  erc721Abi,
  type Hash,
  parseAbi,
} from "viem";
import { isMock } from "../mock/config";
import { type AllowStep, allow, type Taken } from "./allowance";
import type { CommunisMint } from "./communis";
import { portfolioChains } from "./snapshot";
import {
  contractAddress,
  lockContract,
  rewardPayer,
  stakeAbis,
  tokenAddress,
} from "./stake-reads";
import {
  type ChainStaking,
  HEDRON_FIRST_DAY,
  type HexGlobals,
  type HexStake,
  type HsiStake,
  hexReturn,
  LOAN_PAYMENT_DAYS,
  type LockReward,
  lockOf,
  type Stake,
  type StakeAmount,
  sumBySymbol,
} from "./stakes";
import type { ChainId } from "./transfer";
import { checkCanSend, switchTo, writeContract } from "./wallet";

/** Only the functions used here. tests/abis.test.ts compares them with the contracts. */
export const stakeActionAbis = {
  hex: parseAbi([
    "function stakeStart(uint256 newStakedHearts, uint256 newStakedDays)",
    "function stakeEnd(uint256 stakeIndex, uint40 stakeIdParam)",
  ]),
  hedron: parseAbi([
    "function mintNative(uint256 stakeIndex, uint40 stakeId) returns (uint256)",
    "function mintInstanced(uint256 hsiIndex, address hsiAddress) returns (uint256)",
    "function loanInstanced(uint256 hsiIndex, address hsiAddress) returns (uint256)",
    "function loanPayment(uint256 hsiIndex, address hsiAddress) returns (uint256)",
    "function loanPayoff(uint256 hsiIndex, address hsiAddress) returns (uint256)",
  ]),
  hexStakeInstanceManager: parseAbi([
    "function hexStakeStart(uint256 amount, uint256 length) returns (address)",
    "function hexStakeEnd(uint256 hsiIndex, address hsiAddress) returns (uint256)",
    "function hexStakeTokenize(uint256 hsiIndex, address hsiAddress) returns (uint256)",
    "function hexStakeDetokenize(uint256 tokenId) returns (address)",
  ]),
  icosa: parseAbi([
    "function hdrnStakeStart(uint256 amount) returns (uint256)",
    "function hdrnStakeAddCapital(uint256 amount) returns (uint256)",
    "function hdrnStakeEnd() returns (uint256, uint256, uint256)",
    "function icsaStakeStart(uint256 amount) returns (uint256)",
    "function icsaStakeAddCapital(uint256 amount) returns (uint256)",
    "function icsaStakeEnd() returns (uint256, uint256, uint256, uint256, uint256)",
    "function nftStakeEnd(uint256 nftId) returns (uint256)",
    "function hexStakeSell(uint256 tokenId) returns (uint256)",
  ]),
  communis: parseAbi([
    "function mintStartBonus(uint256 stakeIndex, uint256 stakeID, bool applyRestakeBonus, address referrer, uint256 stakeAmount)",
    "function mintEndBonus(uint256 stakeIndex, uint256 stakeID, address referrer, uint256 stakeAmount)",
    "function mintStakeBonus()",
    "function withdrawStakedCodeak(uint256 withdrawAmount)",
  ]),
  diamondHandsClub: parseAbi([
    "function joinClub(uint256 amount)",
    "function earlyEndStakeToken(uint256 stakeID, uint256 amount)",
    "function endCompletedStake(uint256 stakeID, uint256 amount)",
    "function extendStake(uint256 stakeID)",
    "function restakeExpiredStake(uint256 stakeID)",
  ]),
  team: parseAbi([
    "function stakeTeam(uint256 amount)",
    "function earlyEndStakeTeam(uint256 stakeID, uint256 amount)",
    "function endCompletedStake(uint256 stakeID, uint256 amount)",
    "function extendStake(uint256 stakeID)",
    "function restakeExpiredStake(uint256 stakeID)",
  ]),
  /** WETH, and WPLS works the same. */
  weth: parseAbi([
    "function deposit() payable",
    "function withdraw(uint256 wad)",
  ]),
  /** The same for Diamond Hands and TEAM. */
  rewardDistributor: parseAbi([
    "function claimRewards(uint256 period, string ticker, uint256 stakeID)",
  ]),
};

const hexOn = (chainId: ChainId) =>
  ({
    address: tokenAddress(chainId, "HEX"),
    abi: stakeActionAbis.hex,
  }) as const;
const hedronOn = (chainId: ChainId) =>
  ({
    address: tokenAddress(chainId, "HDRN"),
    abi: stakeActionAbis.hedron,
  }) as const;
const hsimOn = (chainId: ChainId) =>
  ({
    address: contractAddress(chainId, "HEX Stake Instance"),
    abi: stakeActionAbis.hexStakeInstanceManager,
  }) as const;
const icosaOn = (chainId: ChainId) =>
  ({
    address: tokenAddress(chainId, "ICSA"),
    abi: stakeActionAbis.icosa,
  }) as const;
const communisOn = (chainId: ChainId) =>
  ({
    address: tokenAddress(chainId, "COM"),
    abi: stakeActionAbis.communis,
  }) as const;
const teamOn = (chainId: ChainId) =>
  ({
    address: lockContract("TEAM", chainId),
    abi: stakeActionAbis.team,
  }) as const;
const clubOf = (chainId: ChainId, symbol: string) =>
  ({
    address: lockContract(symbol, chainId),
    abi: stakeActionAbis.diamondHandsClub,
  }) as const;

export const MAX_STAKE_DAYS = 5555;
const LONGEST_BONUS_DAYS = 3640;
const LONGER_PAYS_BETTER = 1820;
const BIGGER_PAYS_BETTER_HEARTS = 150_000_000 * 1e8;
const BIGGER_PAYS_BETTER_CAP = 150_000_000n * 10n ** 8n;
const HEX_INFLATION_NUM = 10_000n;
const HEX_INFLATION_DEN = 100_448_995n;
const LATE_GRACE_DAYS = 14;
/** Minimum HDRN accepted by Icosa `hdrnStakeStart` and `hdrnStakeAddCapital` (`ICSA: TOO SMALL`). */
const MIN_ICOSA_HDRN_STAKE = 1_000_000n;

/** Exact integer shares HEX grants a new stake, matching `HEX._stakeStartBonusHearts`. */
function expectedHexShares(
  hearts: bigint,
  days: number,
  shareRate: bigint,
): bigint {
  if (hearts <= 0n || shareRate <= 0n || !Number.isInteger(days) || days < 1)
    return 0n;
  const longerDays = BigInt(Math.min(days - 1, LONGEST_BONUS_DAYS));
  const capped =
    hearts < BIGGER_PAYS_BETTER_CAP ? hearts : BIGGER_PAYS_BETTER_CAP;
  const bpbs = BIGGER_PAYS_BETTER_CAP * 10n;
  const bonus =
    (hearts * (longerDays * bpbs + capped * BigInt(LONGER_PAYS_BETTER))) /
    (BigInt(LONGER_PAYS_BETTER) * bpbs);
  return ((hearts + bonus) * 100_000n) / shareRate;
}

/** The shares HEX gives a new stake, in T-shares. */
export function newTShares(
  hearts: bigint,
  days: number,
  shareRate: bigint,
): number {
  if (shareRate <= 0n || hearts <= 0n || days < 1) return 0;
  const amount = Number(hearts);
  const longer = Math.min(days - 1, LONGEST_BONUS_DAYS) / LONGER_PAYS_BETTER;
  const bigger =
    Math.min(amount, BIGGER_PAYS_BETTER_HEARTS) /
    (BIGGER_PAYS_BETTER_HEARTS * 10);
  return (amount * (1 + longer + bigger) * 1e5) / Number(shareRate) / 1e12;
}

const MIN_PENALTY_DAYS = 90;

export interface EndResult {
  staked: number;
  earned: number;
  /** Taken from what was staked and earned, and never more than both. */
  penalty: number;
  returned: number;
  /** Whether the penalty is for ending it before its term is over. */
  early: boolean;
}

/**
 * Estimates one day's HEX payout (in whole HEX) for `shares` using HEX's `_estimatePayoutRewardsDay` rules.
 * When `forDay === storedDays`, live `stakePenaltyTotal` is included over `stakeSharesTotal`.
 * When `forDay > storedDays`, `_dailyDataUpdateAuto` has flushed `storedDays`, resetting `stakePenaltyTotal`
 * to 0 and folding `nextStakeSharesTotal` into `stakeSharesTotal`.
 */
function estimateHexDayPayout(
  shares: bigint,
  forDay: number,
  globals: HexGlobals,
): number {
  const allocatedSupply = globals.totalSupply + globals.lockedHeartsTotal;
  const basePayout = (allocatedSupply * HEX_INFLATION_NUM) / HEX_INFLATION_DEN;
  const isFirstUnstored = forDay <= globals.storedDays;
  const dayPayout = isFirstUnstored
    ? basePayout + globals.stakePenaltyTotal
    : basePayout;
  const dayShares = isFirstUnstored
    ? globals.stakeSharesTotal
    : globals.stakeSharesTotal + globals.nextStakeSharesTotal;
  if (dayShares <= 0n) return 0;
  return Number((dayPayout * shares) / dayShares) / 1e8;
}

/** What a stake pays if it ends today, following HEX's own rules. In whole HEX. */
export function endResult(
  stake: HexStake,
  chain: Pick<ChainStaking, "hexDay" | "paidPerShare"> &
    Pick<Partial<ChainStaking>, "hexGlobals">,
): EndResult {
  const { lockedDay, stakedDays, unlockedDay, shares } = stake;
  const { hexDay, paidPerShare, hexGlobals } = chain;
  const { staked, interest: earned, latePenalty } = hexReturn(stake, chain);
  const result = (penalty: number, early: boolean) => {
    const taken = Math.min(Math.max(0, penalty), staked + earned);
    return {
      staked,
      earned,
      penalty: taken,
      returned: Math.max(0, staked + earned - taken),
      early,
    };
  };

  // Until it locks, it can be taken back in full.
  if (hexDay < lockedDay) return result(0, true);
  const servedDays = hexDay - lockedDay;
  if (unlockedDay || servedDays >= stakedDays)
    return result(latePenalty, false);

  // The earnings of half its term, and of 90 days at least.
  const penaltyDays = Math.max(Math.ceil(stakedDays / 2), MIN_PENALTY_DAYS);
  const lastPaid = Math.max(0, paidPerShare.length - 1);
  const paid = (from: number, to: number) => {
    const lo = Math.min(Math.max(0, from), lastPaid);
    const hi = Math.min(Math.max(lo, to), lastPaid);
    return (
      (Number(shares) * ((paidPerShare[hi] ?? 0) - (paidPerShare[lo] ?? 0))) /
      1e8
    );
  };
  const lastStoredDay =
    paidPerShare.length >= 2 ? paid(lastPaid - 1, lastPaid) : 0;
  const estimatedDay = (forDay: number) =>
    hexGlobals
      ? estimateHexDayPayout(shares, forDay, hexGlobals)
      : lastStoredDay;

  if (servedDays === 0) return result(estimatedDay(hexDay) * penaltyDays, true);

  if (penaltyDays <= servedDays) {
    const penaltyEnd = lockedDay + penaltyDays;
    let penalty = paid(lockedDay, Math.min(penaltyEnd, lastPaid));
    for (let day = Math.max(lockedDay, lastPaid); day < penaltyEnd; day += 1)
      penalty += estimatedDay(day);
    return result(penalty, true);
  }

  // Not served that long, so HEX fills the missing days with the average so far.
  // Divide only by stored paid days (never unstored days before `dailyDataUpdate`).
  const paidDays = Math.max(0, Math.min(hexDay, lastPaid) - lockedDay);
  const average = paidDays > 0 ? earned / paidDays : estimatedDay(lockedDay);
  return result(average * penaltyDays, true);
}

/** What ending a stake now pays. */
export interface EndQuote {
  /** What is taken out of the stake. Missing for an Icosa NFT, which only has earnings. */
  staked?: StakeAmount;
  earned: StakeAmount[];
  /** Taken from both of those. */
  penalty: StakeAmount[];
  returned: StakeAmount[];
  /** Whether the penalty is for ending it before its term is over. */
  early: boolean;
}

/** Adds up what is left after the penalty. */
function quote(
  staked: StakeAmount | undefined,
  earned: StakeAmount[],
  penalty: StakeAmount[],
  early: boolean,
): EndQuote {
  const left = sumBySymbol([
    ...(staked ? [staked] : []),
    ...earned,
    ...penalty.map(({ symbol, amount }) => ({ symbol, amount: -amount })),
  ]);
  return {
    staked,
    earned,
    penalty: penalty.filter(({ amount }) => amount > 0),
    returned: left.map(({ symbol, amount }) => ({
      symbol,
      amount: Math.max(0, amount),
    })),
    early,
  };
}

/** Out of 10,000. */
const PENALTY_BASE = 10_000;

/** What ending a stake pays now, by its contract's rules. Only locks and staked COM can be ended in part. */
export function endQuote(
  stake: Stake,
  chain: ChainStaking,
  part?: number,
): EndQuote {
  const { staked, earned } = stake;
  switch (stake.kind) {
    case "hex":
    case "hsi":
    case "pool": {
      const result = endResult(stake.raw, chain);
      const inHex = (amount: number) => ({ symbol: "HEX", amount });
      return quote(
        inHex(result.staked),
        [inHex(result.earned)],
        [inHex(result.penalty)],
        result.early,
      );
    }
    case "icosa": {
      const { startDay, termDay, minDays } = stake.raw;
      const today = Math.max(
        stake.hedronDay ?? Number.NEGATIVE_INFINITY,
        chain.hexDay - HEDRON_FIRST_DAY,
      );
      // One that started today can be taken back in full.
      if (startDay === today) return quote(staked, [], [], false);
      const kept =
        minDays > 0 ? Math.max(0, Math.min(1, (today - termDay) / minDays)) : 1;
      const penalty = [...(staked ? [staked] : []), ...earned].map(
        ({ symbol, amount }) => ({ symbol, amount: amount * (1 - kept) }),
      );
      return quote(staked, earned, sumBySymbol(penalty), kept < 1);
    }
    case "locked": {
      const taken = staked && { ...staked, amount: part ?? staked.amount };
      const early = stake.status !== "free";
      const share = Number(lockOf(stake.asset)?.penalty ?? 0n) / PENALTY_BASE;
      // Its rewards are claimed apart from this, and stay.
      return quote(
        taken,
        [],
        taken && early ? [{ ...taken, amount: taken.amount * share }] : [],
        early,
      );
    }
    case "communis":
      return quote(
        staked && { ...staked, amount: part ?? staked.amount },
        [],
        [],
        false,
      );
    case "nft":
      return quote(undefined, earned, [], false);
  }
}

/** How a lock can be kept for the pool's next stake: extended in its last period, or locked again after it. */
export function renewal(
  stake: Stake,
  { pools }: ChainStaking,
): "extend" | "restake" | undefined {
  if (stake.kind !== "locked" || stake.raw.amount === 0n) return;
  const period = Math.max(
    pools[stake.raw.pool]?.period ?? 0,
    stake.poolPeriod ?? 0,
  );
  if (stake.raw.expiryPeriod < period) return "restake";
  return stake.raw.expiryPeriod === period && period % 2 === 1
    ? "extend"
    : undefined;
}

/** The days of its term that Hedron hasn't paid an HSI for yet. It lends HDRN for them ahead of time. */
const unpaidDays = ({ stakedDays, mintedDays }: HsiStake) =>
  Math.max(0, stakedDays - mintedDays);

/** The HDRN that Hedron lends against an HSI. In whole tokens. */
export const loanOffer = (stake: HsiStake) =>
  (Number(stake.shares) * unpaidDays(stake)) / 1e9;

/** What Icosa adds for a stake of the longest term. */
const LONGEST_SALE_BONUS = 110n;

/** The ICSA that Icosa pays for an HSI's NFT, by its contract's rules. In whole tokens. */
export function salePrice(stake: HsiStake, shareRate: bigint): number {
  if (shareRate < 10n) return 0;
  const payout = (stake.shares * BigInt(unpaidDays(stake))) / (shareRate / 10n);
  const launch = (payout * (1000n + BigInt(stake.launchBonus))) / 1000n;
  const longest =
    stake.stakedDays === MAX_STAKE_DAYS
      ? (payout * LONGEST_SALE_BONUS) / 100n
      : payout;
  return Number(launch + longest - payout) / 1e9;
}

/** Hedron holds these for their owner. As an NFT or behind a loan, they can't be ended or minted for. */
export type HexKind = Extract<Stake, { kind: "hex" | "hsi" }>;
export const isHexStake = (stake: Stake): stake is HexKind =>
  stake.kind === "hex" || stake.kind === "hsi";
export const isFree = (stake: Stake) =>
  isHexStake(stake) && stake.tokenId === undefined && !stake.isLoaned;

/** What can be done with an HSI, besides ending it and minting for it. */
export type HsiAction =
  "tokenize" | "unwrap" | "sell" | "borrow" | "pay" | "repay";
export function hsiActions(stake: Stake): HsiAction[] {
  if (stake.kind !== "hsi") return [];
  if (stake.isLoaned) {
    const { loan } = stake.raw;
    // When <= 30 days remain on the loan, `loanPayment` closes the whole loan and charges more interest than `loanPayoff`.
    const hasPartialPayment =
      !loan || (loan.payments + 1) * LOAN_PAYMENT_DAYS < loan.loanedDays;
    return hasPartialPayment ? ["pay", "repay"] : ["repay"];
  }
  const unpaid = unpaidDays(stake.raw) > 0;
  if (stake.tokenId !== undefined)
    return unpaid ? ["unwrap", "sell"] : ["unwrap"];
  // Matured HSIs have zero future days left to advance; borrowing only converts free mintable HDRN into debt.
  return unpaid && stake.status !== "ended"
    ? ["tokenize", "borrow"]
    : ["tokenize"];
}

export type StakeAction = { chainId: ChainId } & (
  | {
      type: "stake";
      symbol: string;
      amount: bigint;
      /** HEX's term, in days. */
      days?: number;
      /** Has Hedron hold a HEX stake, as an HSI. */
      hsi?: boolean;
      /** Icosa keeps one stake of each token for a wallet, and adds to it. */
      adding?: boolean;
    }
  | {
      type: "end";
      stake: Stake;
      /** For the ones that can be ended in part. */
      amount?: bigint;
    }
  | { type: "renew"; stake: Stake; how: "extend" | "restake" }
  | { type: "hedron" | HsiAction; stake: HexKind }
  /** Between ETH or PLS and its token, WETH or WPLS. */
  | { type: "wrap"; amount: bigint; back?: boolean }
  | {
      type: "communis";
      stake: HexKind;
      mint: CommunisMint;
      /** How much of it is staked as it is minted. */
      staking: bigint;
    }
  | { type: "bonus" }
  | { type: "reward"; reward: LockReward }
);

interface Call {
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
  /** ETH or PLS that goes with it. */
  value?: bigint;
  /** A token or an NFT the contract takes, which its owner has to allow first. */
  takes?: Taken;
}

const call = <
  const abi extends Abi,
  name extends ContractFunctionName<abi, "nonpayable" | "payable">,
>(
  { address, abi }: { address: Address; abi: abi },
  functionName: name,
  args: ContractFunctionArgs<abi, "nonpayable" | "payable", name>,
): Call => ({
  address,
  abi,
  functionName,
  args: args as readonly unknown[],
});

function startCall({
  chainId,
  symbol,
  amount,
  days,
  hsi,
  adding,
}: Extract<StakeAction, { type: "stake" }>): Call {
  if (amount <= 0n) throw new Error("Amount must be positive");
  switch (symbol) {
    case "HEX":
      if (
        days === undefined ||
        !Number.isInteger(days) ||
        days < 1 ||
        days > MAX_STAKE_DAYS
      )
        throw new Error("HEX stake term must be an integer from 1 to 5555");
      return hsi
        ? {
            ...call(hsimOn(chainId), "hexStakeStart", [amount, BigInt(days)]),
            takes: { token: tokenAddress(chainId, "HEX"), amount },
          }
        : call(hexOn(chainId), "stakeStart", [amount, BigInt(days)]);
    case "HDRN":
      return {
        ...call(
          icosaOn(chainId),
          adding ? "hdrnStakeAddCapital" : "hdrnStakeStart",
          [amount],
        ),
        takes: { token: tokenAddress(chainId, "HDRN"), amount },
      };
    // Icosa burns ICSA, and TEAM burns TEAM, so neither needs to be allowed.
    case "ICSA":
      return call(
        icosaOn(chainId),
        adding ? "icsaStakeAddCapital" : "icsaStakeStart",
        [amount],
      );
    case "TEAM":
      return call(teamOn(chainId), "stakeTeam", [amount]);
    default: {
      const token = lockOf(symbol) && tokenAddress(chainId, symbol);
      if (!token) throw new Error(`${symbol} can't be staked`);
      return {
        ...call(clubOf(chainId, symbol), "joinClub", [amount]),
        takes: { token, amount },
      };
    }
  }
}

/** Whose contract takes the tokens of an action, for the ones that have to be allowed first. */
export function takerOf(action: StakeAction): string | undefined {
  if (action.type === "sell") return "Icosa";
  if (action.type !== "stake") return;
  if (action.symbol === "HEX") return action.hsi ? "Hedron" : undefined;
  if (action.symbol === "HDRN") return "Icosa";
  return ["ICSA", "TEAM"].includes(action.symbol) ? undefined : "Diamond Hands";
}

/** The contracts check the ID or address, so if the list has changed they refuse instead of ending another stake. */
function endCall(stake: Stake, amount?: bigint): Call {
  const { chainId } = stake;
  switch (stake.kind) {
    case "hex":
      return call(hexOn(chainId), "stakeEnd", [
        BigInt(stake.raw.index),
        stake.raw.id,
      ]);
    case "hsi":
      if (stake.isLoaned) throw new Error("Loan must be repaid first");
      if (stake.tokenId !== undefined)
        throw new Error("NFT must be unwrapped first");
      return call(hsimOn(chainId), "hexStakeEnd", [
        BigInt(stake.raw.index),
        stake.raw.address,
      ]);
    case "icosa":
      return stake.raw.kind === "hdrn"
        ? call(icosaOn(chainId), "hdrnStakeEnd", [])
        : call(icosaOn(chainId), "icsaStakeEnd", []);
    case "nft":
      if (stake.raw.tokenId === undefined) throw new Error("Not an NFT");
      return call(icosaOn(chainId), "nftStakeEnd", [stake.raw.tokenId]);
    case "locked": {
      const taken = amount ?? stake.raw.amount;
      if (taken <= 0n || taken > stake.raw.amount)
        throw new Error("Invalid lock withdrawal amount");
      const args = [BigInt(stake.raw.id), taken] as const;
      if (stake.asset === "TEAM")
        return stake.status === "free"
          ? call(teamOn(chainId), "endCompletedStake", args)
          : call(teamOn(chainId), "earlyEndStakeTeam", args);
      return stake.status === "free"
        ? call(clubOf(chainId, stake.asset), "endCompletedStake", args)
        : call(clubOf(chainId, stake.asset), "earlyEndStakeToken", args);
    }
    case "communis": {
      const taken = amount ?? stake.raw.staked;
      if (taken <= 0n || taken > stake.raw.staked)
        throw new Error("Invalid COM withdrawal amount");
      return call(communisOn(chainId), "withdrawStakedCodeak", [taken]);
    }
    case "pool":
      throw new Error("Only the pool can end its stake");
  }
}

const hsiOnly = (stake: HexKind) => {
  if (stake.kind !== "hsi") throw new Error("Not an HSI");
  return stake.raw;
};

const nftOf = (stake: HexKind) => {
  const { tokenId, isLoaned } = hsiOnly(stake);
  if (isLoaned) throw new Error("Loaned HSI is not an NFT");
  if (tokenId === undefined) throw new Error("Not an NFT");
  return tokenId;
};

const LOAN_CALLS = {
  borrow: "loanInstanced",
  pay: "loanPayment",
  repay: "loanPayoff",
} as const;

/** The transaction an action is. */
export function callOf(action: StakeAction, account: Address): Call {
  if ("stake" in action && action.chainId !== action.stake.chainId)
    throw new Error("Stake is on another chain");
  const { chainId } = action;
  switch (action.type) {
    case "stake":
      return startCall(action);
    case "end":
      return endCall(action.stake, action.amount);
    case "renew": {
      if (action.stake.kind !== "locked") throw new Error("Not a lock");
      const { asset, raw } = action.stake;
      const id = [BigInt(raw.id)] as const;
      const name =
        action.how === "extend" ? "extendStake" : "restakeExpiredStake";
      return asset === "TEAM"
        ? call(teamOn(chainId), name, id)
        : call(clubOf(chainId, asset), name, id);
    }
    case "hedron":
      return hedronCall(action.stake);
    case "borrow": {
      const { index, address, isLoaned, tokenId } = hsiOnly(action.stake);
      if (isLoaned || tokenId !== undefined)
        throw new Error("HSI cannot borrow in its current state");
      return call(hedronOn(chainId), LOAN_CALLS.borrow, [
        BigInt(index),
        address,
      ]);
    }
    case "pay":
    case "repay": {
      const { index, address, isLoaned } = hsiOnly(action.stake);
      if (!isLoaned) throw new Error("HSI has no active loan");
      return call(hedronOn(chainId), LOAN_CALLS[action.type], [
        BigInt(index),
        address,
      ]);
    }
    case "tokenize": {
      const { index, address, isLoaned, tokenId } = hsiOnly(action.stake);
      if (isLoaned || tokenId !== undefined)
        throw new Error("HSI cannot be tokenized in its current state");
      return call(hsimOn(chainId), "hexStakeTokenize", [
        BigInt(index),
        address,
      ]);
    }
    case "unwrap":
      return call(hsimOn(chainId), "hexStakeDetokenize", [nftOf(action.stake)]);
    case "sell": {
      const tokenId = nftOf(action.stake);
      return {
        ...call(icosaOn(chainId), "hexStakeSell", [tokenId]),
        takes: {
          token: contractAddress(chainId, "HEX Stake Instance"),
          tokenId,
        },
      };
    }
    case "wrap": {
      if (action.amount <= 0n) throw new Error("Amount must be positive");
      const coin = portfolioChains.find(({ id }) => id === chainId);
      if (!coin) throw new Error(`No coin on ${chainId}`);
      const wrapped = { address: coin.wrapped, abi: stakeActionAbis.weth };
      return action.back
        ? call(wrapped, "withdraw", [action.amount])
        : { ...call(wrapped, "deposit", []), value: action.amount };
    }
    case "communis": {
      if (action.stake.kind !== "hex")
        throw new Error("Only native HEX stakes can mint COM");
      if (action.staking < 0n || action.staking > action.mint.amount)
        throw new Error("Invalid COM staking amount");
      const { index, id } = action.stake.raw;
      const { bonus, restake } = action.mint;
      // Naming yourself as the referrer pays you the 1% that would go to someone else.
      return bonus === "start"
        ? call(communisOn(chainId), "mintStartBonus", [
            BigInt(index),
            BigInt(id),
            restake,
            account,
            action.staking,
          ])
        : call(communisOn(chainId), "mintEndBonus", [
            BigInt(index),
            BigInt(id),
            account,
            action.staking,
          ]);
    }
    case "bonus":
      return call(communisOn(chainId), "mintStakeBonus", []);
    case "reward": {
      const { symbol, period, ticker, stakeId } = action.reward;
      return call(
        {
          address: rewardPayer(symbol, chainId),
          abi: stakeActionAbis.rewardDistributor,
        },
        "claimRewards",
        [BigInt(period), ticker, BigInt(stakeId)],
      );
    }
  }
}

const hedronCall = (stake: HexKind) => {
  const { chainId } = stake;
  if (stake.kind === "hsi") {
    if (stake.isLoaned || stake.tokenId !== undefined)
      throw new Error("HSI cannot mint HDRN while loaned or tokenized");
    return call(hedronOn(chainId), "mintInstanced", [
      BigInt(stake.raw.index),
      stake.raw.address,
    ]);
  }
  return call(hedronOn(chainId), "mintNative", [
    BigInt(stake.raw.index),
    stake.raw.id,
  ]);
};

/** Runs a call without sending it, so one that would fail never reaches the wallet. */
const simulate = (
  config: Config,
  account: Address,
  chainId: ChainId,
  { address, abi, functionName, args, value }: Call,
) =>
  simulateContract(config, {
    account,
    chainId,
    address,
    abi,
    functionName,
    args,
    // wagmi's type wants a payable function, which it can't see here.
    value: value as undefined,
  });

/** Asks Hedron how much HDRN a stake can mint now, bonuses included. */
export async function readMintable(
  config: Config,
  account: Address,
  stake: HexKind,
): Promise<number> {
  const { result } = await simulate(
    config,
    account,
    stake.chainId,
    hedronCall(stake),
  );
  return Number(result) / 1e9;
}

/** Asks Hedron how much HDRN a loan's next payment or the rest of it is. Fails when the wallet has less. */
export async function readLoan(
  config: Config,
  account: Address,
  stake: HexKind,
  type: "pay" | "repay" = "repay",
): Promise<number> {
  const { chainId } = stake;
  const { result } = await simulate(
    config,
    account,
    chainId,
    callOf({ type, chainId, stake }, account),
  );
  return Number(result) / 1e9;
}

export type ActionStep = AllowStep | "send";

/** Ensures the active connected account still matches `account` (protecting against account switch or watch-only sends). */
function assertConnectedAccount(config: Config, account: Address) {
  const connection = getConnection(config);
  if (connection.address !== undefined) {
    if (connection.address.toLowerCase() !== account.toLowerCase())
      throw new Error("Wallet account changed");
    return;
  }
  if (!isMock(config) || connection.status !== undefined)
    throw new Error("Wallet is not connected");
}

/**
 * Verifies preconditions before executing an on-chain `allow()` approval, so reverting dust/stale actions
 * never burn approval gas or leave lingering ERC-20/ERC-721 approvals.
 */
async function precheckBeforeAllow(
  config: Config,
  account: Address,
  action: StakeAction,
  takes: Taken,
) {
  const { chainId } = action;
  if ("tokenId" in takes) {
    if (
      action.type === "sell" &&
      action.stake.kind === "hsi" &&
      unpaidDays(action.stake.raw) <= 0
    )
      throw new Error("No unpaid days left to sell");
    const owner = await readContract(config, {
      chainId,
      address: takes.token,
      abi: erc721Abi,
      functionName: "ownerOf",
      args: [takes.tokenId],
    });
    if (owner.toLowerCase() !== account.toLowerCase())
      throw new Error("Wallet does not own this NFT");
    return;
  }

  const balance = await readContract(config, {
    chainId,
    address: takes.token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account],
  });
  if (balance < takes.amount) throw new Error("Insufficient token balance");

  if (action.type === "stake" && action.symbol === "HEX") {
    const info = await readContract(config, {
      chainId,
      address: tokenAddress(chainId, "HEX"),
      abi: stakeAbis.hex,
      functionName: "globalInfo",
    });
    if (expectedHexShares(action.amount, action.days ?? 0, info[2]) <= 0n)
      throw new Error("Stake amount is too small to earn shares");
  }

  if (action.type === "stake" && action.symbol === "HDRN") {
    if (action.amount < MIN_ICOSA_HDRN_STAKE)
      throw new Error("HDRN stake amount is too small");
    const [, , , isActive] = await readContract(config, {
      chainId,
      address: tokenAddress(chainId, "ICSA"),
      abi: stakeAbis.icosa,
      functionName: "hdrnStakes",
      args: [account],
    });
    if (isActive !== Boolean(action.adding))
      throw new Error("HDRN stake state changed; refresh and try again");
  }
}

/**
 * For destructive `end` actions quoted penalty-free (or active lock early-end), cross-checks the fresh
 * on-chain day/period so a stale-`hexDay` post-midnight rollover cannot silently slash principal.
 */
async function checkFreshEndState(
  config: Config,
  action: Extract<StakeAction, { type: "end" }>,
) {
  const { chainId, stake } = action;
  if (stake.kind === "hex" || stake.kind === "hsi") {
    const quotedPending = stake.status === "pending";
    const quotedGrace =
      stake.status === "ended" && !stake.latePenalty && !stake.raw.unlockedDay;
    if (!quotedPending && !quotedGrace) return;
    const today = Number(
      await readContract(config, {
        chainId,
        address: tokenAddress(chainId, "HEX"),
        abi: stakeAbis.hex,
        functionName: "currentDay",
      }),
    );
    if (quotedPending && today >= stake.raw.lockedDay)
      throw new Error("Stake locked after midnight; refresh before ending");
    if (
      quotedGrace &&
      today > stake.raw.lockedDay + stake.raw.stakedDays + LATE_GRACE_DAYS
    )
      throw new Error(
        "Late penalty started after midnight; refresh before ending",
      );
    return;
  }

  if (stake.kind === "icosa") {
    const quotedSameDayCancel =
      stake.status === "active" &&
      (stake.hedronDay === stake.raw.startDay ||
        (stake.hedronDay === undefined &&
          stake.raw.startDay === stake.raw.termDay &&
          stake.progress === 0));
    if (!quotedSameDayCancel) return;
    const today = Number(
      await readContract(config, {
        chainId,
        address: tokenAddress(chainId, "HDRN"),
        abi: stakeAbis.hedron,
        functionName: "currentDay",
      }),
    );
    if (today !== stake.raw.startDay)
      throw new Error(
        "Stake day changed after midnight; refresh before ending",
      );
    return;
  }

  if (stake.kind === "locked" && stake.status === "active") {
    const freshPeriod = Number(
      await readContract(config, {
        chainId,
        address: tokenAddress(chainId, stake.raw.pool),
        abi: stakeAbis.perpetualPool,
        functionName: "getCurrentPeriod",
      }),
    );
    if (freshPeriod > stake.raw.expiryPeriod)
      throw new Error(
        "Lock period already completed; refresh to end without penalty",
      );
  }
}

/** Asks the connected wallet to send an action, and returns once it has. */
export async function sendAction(
  config: Config,
  account: Address,
  action: StakeAction,
  onStep: (step: ActionStep) => void = () => {},
  signal?: AbortSignal,
): Promise<Hash> {
  signal?.throwIfAborted();
  checkCanSend(config);
  assertConnectedAccount(config, account);
  const { chainId } = action;
  const wanted = callOf(action, account);
  if (action.type === "end") await checkFreshEndState(config, action);
  if (wanted.takes) {
    await precheckBeforeAllow(config, account, action, wanted.takes);
    signal?.throwIfAborted();
    assertConnectedAccount(config, account);
    await allow(
      config,
      account,
      { chainId, spender: wanted.address, ...wanted.takes },
      onStep,
      signal,
    );
  }
  signal?.throwIfAborted();
  assertConnectedAccount(config, account);
  onStep("send");
  const { request, result } = await simulate(config, account, chainId, wanted);
  // Minted somewhere else since the list was read. Hedron would accept it, and pay nothing.
  if (action.type === "hedron" && result === 0n)
    throw new Error("Nothing to mint");
  signal?.throwIfAborted();
  assertConnectedAccount(config, account);
  await switchTo(config, chainId);
  signal?.throwIfAborted();
  assertConnectedAccount(config, account);
  return writeContract(config, request as Parameters<typeof writeContract>[1]);
}
