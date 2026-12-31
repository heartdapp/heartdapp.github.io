import { type Config, simulateContract } from "@wagmi/core";
import {
  type Abi,
  type Address,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type Hash,
  parseAbi,
} from "viem";
import { type AllowStep, allow, type Taken } from "./allowance";
import type { CommunisMint } from "./communis";
import { portfolioChains } from "./snapshot";
import {
  COMMUNIS,
  HEDRON,
  HEX,
  HSIM,
  ICOSA,
  lockContract,
  rewardPayer,
  tokenAddress,
} from "./stake-reads";
import {
  type ChainStaking,
  HEDRON_FIRST_DAY,
  type HexStake,
  type HsiStake,
  hexReturn,
  type LockReward,
  lockOf,
  type Stake,
  type StakeAmount,
  sumBySymbol,
} from "./stakes";
import type { ChainId } from "./transfer";
import { switchTo, writeContract } from "./wallet";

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

const hex = { address: HEX, abi: stakeActionAbis.hex } as const;
const hedron = { address: HEDRON, abi: stakeActionAbis.hedron } as const;
const hsim = {
  address: HSIM,
  abi: stakeActionAbis.hexStakeInstanceManager,
} as const;
const icosa = { address: ICOSA, abi: stakeActionAbis.icosa } as const;
const communis = { address: COMMUNIS, abi: stakeActionAbis.communis } as const;
const team = {
  address: lockContract("TEAM"),
  abi: stakeActionAbis.team,
} as const;
const clubOf = (symbol: string) =>
  ({
    address: lockContract(symbol),
    abi: stakeActionAbis.diamondHandsClub,
  }) as const;

export const MAX_STAKE_DAYS = 5555;
const LONGEST_BONUS_DAYS = 3640;
const LONGER_PAYS_BETTER = 1820;
const BIGGER_PAYS_BETTER_HEARTS = 150_000_000 * 1e8;

/** The shares HEX gives a new stake, in T-shares. */
export function newTShares(
  hearts: bigint,
  days: number,
  shareRate: bigint,
): number {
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

/** What a stake pays if it ends today, following HEX's own rules. In whole HEX. */
export function endResult(
  stake: HexStake,
  chain: Pick<ChainStaking, "hexDay" | "paidPerShare">,
): EndResult {
  const { lockedDay, stakedDays, unlockedDay, shares } = stake;
  const { hexDay, paidPerShare } = chain;
  const { staked, interest: earned, latePenalty } = hexReturn(stake, chain);
  const result = (penalty: number, early: boolean) => {
    const taken = Math.min(penalty, staked + earned);
    return {
      staked,
      earned,
      penalty: taken,
      returned: staked + earned - taken,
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
  const lastPaid = paidPerShare.length - 1;
  const paid = (from: number, to: number) =>
    (Number(shares) *
      ((paidPerShare[Math.min(to, lastPaid)] ?? 0) -
        (paidPerShare[Math.min(from, lastPaid)] ?? 0))) /
    1e8;
  if (penaltyDays <= servedDays)
    return result(paid(lockedDay, lockedDay + penaltyDays), true);
  // Not served that long, so HEX fills the missing days with the average so far, or on the first day
  // with what that day should pay.
  const average =
    servedDays > 0 ? earned / servedDays : paid(lastPaid - 1, lastPaid);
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
      const today = chain.hexDay - HEDRON_FIRST_DAY;
      // One that started today can be taken back in full.
      if (startDay === today) return quote(staked, [], [], false);
      const kept = Math.min(1, (today - termDay) / minDays);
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
  const period = pools[stake.raw.pool]?.period ?? 0;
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
  if (stake.isLoaned) return ["pay", "repay"];
  const unpaid = unpaidDays(stake.raw) > 0;
  if (stake.tokenId !== undefined)
    return unpaid ? ["unwrap", "sell"] : ["unwrap"];
  return unpaid ? ["tokenize", "borrow"] : ["tokenize"];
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
  symbol,
  amount,
  days = 0,
  hsi,
  adding,
}: Extract<StakeAction, { type: "stake" }>): Call {
  switch (symbol) {
    case "HEX":
      return hsi
        ? {
            ...call(hsim, "hexStakeStart", [amount, BigInt(days)]),
            takes: { token: HEX, amount },
          }
        : call(hex, "stakeStart", [amount, BigInt(days)]);
    case "HDRN":
      return {
        ...call(icosa, adding ? "hdrnStakeAddCapital" : "hdrnStakeStart", [
          amount,
        ]),
        takes: { token: HEDRON, amount },
      };
    // Icosa burns ICSA, and TEAM burns TEAM, so neither needs to be allowed.
    case "ICSA":
      return call(icosa, adding ? "icsaStakeAddCapital" : "icsaStakeStart", [
        amount,
      ]);
    case "TEAM":
      return call(team, "stakeTeam", [amount]);
    default: {
      const token = lockOf(symbol) && tokenAddress(symbol);
      if (!token) throw new Error(`${symbol} can't be staked`);
      return {
        ...call(clubOf(symbol), "joinClub", [amount]),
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
  switch (stake.kind) {
    case "hex":
      return call(hex, "stakeEnd", [BigInt(stake.raw.index), stake.raw.id]);
    case "hsi":
      return call(hsim, "hexStakeEnd", [
        BigInt(stake.raw.index),
        stake.raw.address,
      ]);
    case "icosa":
      return stake.raw.kind === "hdrn"
        ? call(icosa, "hdrnStakeEnd", [])
        : call(icosa, "icsaStakeEnd", []);
    case "nft":
      return call(icosa, "nftStakeEnd", [stake.raw.tokenId ?? 0n]);
    case "locked": {
      const args = [BigInt(stake.raw.id), amount ?? stake.raw.amount] as const;
      if (stake.asset === "TEAM")
        return stake.status === "free"
          ? call(team, "endCompletedStake", args)
          : call(team, "earlyEndStakeTeam", args);
      return stake.status === "free"
        ? call(clubOf(stake.asset), "endCompletedStake", args)
        : call(clubOf(stake.asset), "earlyEndStakeToken", args);
    }
    case "communis":
      return call(communis, "withdrawStakedCodeak", [
        amount ?? stake.raw.staked,
      ]);
    case "pool":
      throw new Error("Only the pool can end its stake");
  }
}

const hsiOnly = (stake: HexKind) => {
  if (stake.kind !== "hsi") throw new Error("Not an HSI");
  return stake.raw;
};

const nftOf = (stake: HexKind) => {
  const { tokenId } = hsiOnly(stake);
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
  switch (action.type) {
    case "stake":
      return startCall(action);
    case "end":
      return endCall(action.stake, action.amount);
    case "renew": {
      const { asset, raw } = action.stake;
      if (action.stake.kind !== "locked") throw new Error("Not a lock");
      const id = [BigInt((raw as { id: number }).id)] as const;
      const name =
        action.how === "extend" ? "extendStake" : "restakeExpiredStake";
      return asset === "TEAM"
        ? call(team, name, id)
        : call(clubOf(asset), name, id);
    }
    case "hedron":
      return hedronCall(action.stake);
    case "borrow":
    case "pay":
    case "repay": {
      const { index, address } = hsiOnly(action.stake);
      return call(hedron, LOAN_CALLS[action.type], [BigInt(index), address]);
    }
    case "tokenize": {
      const { index, address } = hsiOnly(action.stake);
      return call(hsim, "hexStakeTokenize", [BigInt(index), address]);
    }
    case "unwrap":
      return call(hsim, "hexStakeDetokenize", [nftOf(action.stake)]);
    case "sell": {
      const tokenId = nftOf(action.stake);
      return {
        ...call(icosa, "hexStakeSell", [tokenId]),
        takes: { token: HSIM, tokenId },
      };
    }
    case "wrap": {
      const coin = portfolioChains.find(({ id }) => id === action.chainId);
      if (!coin) throw new Error(`No coin on ${action.chainId}`);
      const wrapped = { address: coin.wrapped, abi: stakeActionAbis.weth };
      return action.back
        ? call(wrapped, "withdraw", [action.amount])
        : { ...call(wrapped, "deposit", []), value: action.amount };
    }
    case "communis": {
      const { index, id } = action.stake.raw;
      const { bonus, restake } = action.mint;
      // Naming yourself as the referrer pays you the 1% that would go to someone else.
      return bonus === "start"
        ? call(communis, "mintStartBonus", [
            BigInt(index),
            BigInt(id),
            restake,
            account,
            action.staking,
          ])
        : call(communis, "mintEndBonus", [
            BigInt(index),
            BigInt(id),
            account,
            action.staking,
          ]);
    }
    case "bonus":
      return call(communis, "mintStakeBonus", []);
    case "reward": {
      const { symbol, period, ticker, stakeId } = action.reward;
      return call(
        {
          address: rewardPayer(symbol),
          abi: stakeActionAbis.rewardDistributor,
        },
        "claimRewards",
        [BigInt(period), ticker, BigInt(stakeId)],
      );
    }
  }
}

const hedronCall = (stake: HexKind) =>
  stake.kind === "hsi"
    ? call(hedron, "mintInstanced", [
        BigInt(stake.raw.index),
        stake.raw.address,
      ])
    : call(hedron, "mintNative", [BigInt(stake.raw.index), stake.raw.id]);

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

/** Asks the connected wallet to send an action, and returns once it has. */
export async function sendAction(
  config: Config,
  account: Address,
  action: StakeAction,
  onStep: (step: ActionStep) => void = () => {},
): Promise<Hash> {
  const { chainId } = action;
  const wanted = callOf(action, account);
  if (wanted.takes)
    await allow(
      config,
      account,
      { chainId, spender: wanted.address, ...wanted.takes },
      onStep,
    );
  onStep("send");
  const { request, result } = await simulate(config, account, chainId, wanted);
  // Minted somewhere else since the list was read. Hedron would accept it, and pay nothing.
  if (action.type === "hedron" && result === 0n)
    throw new Error("Nothing to mint");
  await switchTo(config, chainId);
  return writeContract(config, request as Parameters<typeof writeContract>[1]);
}
