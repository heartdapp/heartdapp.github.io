import { contracts, tokenList } from "@heartican/contracts";
import { type Config, readContract } from "@wagmi/core";
import { type Address, parseAbi } from "viem";
import {
  type AccountStakes,
  type ChainStaking,
  type HexStake,
  type HsiStake,
  type IcosaStake,
  LOCKS,
  type LockedStake,
  type LockReward,
  POOLS,
  type PoolStake,
  sumDailyPayouts,
} from "./stakes";
import type { ChainId } from "./transfer";

const ICOSA_STAKE =
  "uint64 stakeStart, uint64 capitalAdded, uint120 stakePoints, bool isActive, uint80 payoutPreCapitalAddIcsa, uint80 payoutPreCapitalAddHdrn, uint80 stakeAmount, uint16 minStakeLength";

/** Only the functions read here. tests/abis.test.ts compares them with the contracts. */
export const stakeAbis = {
  hex: parseAbi([
    "function currentDay() view returns (uint256)",
    "function globalInfo() view returns (uint256[13])",
    "function dailyDataRange(uint256 beginDay, uint256 endDay) view returns (uint256[] list)",
    "function stakeCount(address stakerAddr) view returns (uint256)",
    "function stakeLists(address, uint256) view returns (uint40 stakeId, uint72 stakedHearts, uint72 stakeShares, uint16 lockedDay, uint16 stakedDays, uint16 unlockedDay, bool isAutoStake)",
  ]),
  hedron: parseAbi(["function currentDay() view returns (uint256)"]),
  hexStakeInstanceManager: parseAbi([
    "function hsiCount(address user) view returns (uint256)",
    "function hsiLists(address, uint256) view returns (address)",
    "function hsiToken(uint256) view returns (address)",
    "function balanceOf(address owner) view returns (uint256)",
    "function tokenOfOwnerByIndex(address owner, uint256 index) view returns (uint256)",
  ]),
  hexStakeInstance: parseAbi([
    "struct HexStake { uint40 stakeId; uint72 stakedHearts; uint72 stakeShares; uint16 lockedDay; uint16 stakedDays; uint16 unlockedDay; bool isAutoStake; }",
    "struct HexStakeMinimal { uint40 stakeId; uint72 stakeShares; uint16 lockedDay; uint16 stakedDays; }",
    "function stakeDataFetch() view returns (HexStake)",
    "function share() view returns (HexStakeMinimal stake, uint16 mintedDays, uint8 launchBonus, uint16 loanStart, uint16 loanedDays, uint32 interestRate, uint8 paymentsMade, bool isLoaned)",
  ]),
  icosa: parseAbi([
    "function currentDay() view returns (uint256)",
    `function hdrnStakes(address) view returns (${ICOSA_STAKE})`,
    `function icsaStakes(address) view returns (${ICOSA_STAKE})`,
    `function nftStakes(uint256) view returns (${ICOSA_STAKE})`,
    "function hdrnPoolPayout(uint256) view returns (uint256)",
    "function icsaPoolPayoutIcsa(uint256) view returns (uint256)",
    "function icsaPoolPayoutHdrn(uint256) view returns (uint256)",
    "function nftPoolPayout(uint256) view returns (uint256)",
  ]),
  weAreAllTheSA: parseAbi([
    "function balanceOf(address owner) view returns (uint256)",
    "function tokenOfOwnerByIndex(address owner, uint256 index) view returns (uint256)",
  ]),
  communis: parseAbi([
    "function addressStakedCodeak(address) view returns (uint256)",
    "function addressEndBonusDebt(address) view returns (uint16 nextPayoutDay, uint128 payoutDebt)",
  ]),
  perpetualPool: parseAbi([
    "function totalSupply() view returns (uint256)",
    "function getCurrentPeriod() view returns (uint256)",
    "function RELOAD_PHASE_END() view returns (uint256)",
  ]),
  diamondHandsClub: parseAbi([
    "function stakes(address, uint256) view returns (address staker, uint256 balance, uint256 stakeID, uint256 stake_expiry_period, bool initiated)",
  ]),
  rewardBucket: parseAbi([
    "function getClaimableAmount(address user, uint256 period, string ticker, uint256 stakeID) view returns (uint256, address)",
  ]),
  rewardDistributor: parseAbi([
    "function didUserStakeClaimFromPeriod(address, uint256, uint256, string) view returns (bool)",
  ]),
};

export const tokenAddress = (symbol: string) => {
  const found = tokenList.tokens.find((one) => one.symbol === symbol);
  if (!found) throw new Error(`${symbol} is not in the token list`);
  return found.address;
};
const contract = (name: string) => {
  const found = contracts.find((one) => one.name === name);
  if (!found) throw new Error(`${name} is not in the contract list`);
  return found.address;
};

// Every staking contract has the same address on both chains.
export const HEX = tokenAddress("HEX");
export const HEDRON = tokenAddress("HDRN");
export const ICOSA = tokenAddress("ICSA");
export const COMMUNIS = tokenAddress("COM");
export const HSIM = contract("HEX Stake Instance");
export const WAATSA = contract("We Are All the SA");
/** Diamond Hands keeps a pool's locked tokens. TEAM keeps its own, in the same way. */
export const lockContract = (symbol: string) =>
  symbol === "TEAM"
    ? tokenAddress(symbol)
    : contract(`${symbol} Diamond Hands Club`);
/** Says what a lock earned. */
export const rewardContract = (symbol: string) =>
  symbol === "TEAM"
    ? tokenAddress(symbol)
    : contract(`${symbol} Reward Bucket`);
/** Pays it out. */
export const rewardPayer = (symbol: string) =>
  contract(`${symbol} Reward Distributor`);

/** What locks can earn, by the name the contracts use, with its decimals. */
const REWARDS = Object.entries({
  HEX: 8,
  HDRN: 9,
  ICSA: 9,
  MAXI: 8,
  DECI: 8,
  LUCKY: 8,
  TRIO: 8,
  BASE: 8,
  TEAM: 8,
});

const RESOLUTION = 10n ** 18n;

const upTo = <Item>(count: bigint, read: (index: bigint) => Promise<Item>) =>
  Promise.all(
    Array.from({ length: Number(count) }, (_, index) => read(BigInt(index))),
  );

const toHexStake = (
  [id, hearts, shares, lockedDay, stakedDays, unlockedDay]: readonly [
    number,
    bigint,
    bigint,
    number,
    number,
    number,
    boolean,
  ],
  index: number,
): HexStake => ({
  id,
  index,
  hearts,
  shares,
  lockedDay,
  stakedDays,
  unlockedDay,
});

/**
 * Reads everything a wallet has staked on a chain. wagmi sends reads made at the same time as one
 * request. Throws if any of them fails, so a failure never looks like having no stakes.
 */
export async function readStakes(
  config: Config,
  chainId: ChainId,
  account: Address,
): Promise<AccountStakes> {
  const hex = { chainId, address: HEX, abi: stakeAbis.hex } as const;
  const hsim = {
    chainId,
    address: HSIM,
    abi: stakeAbis.hexStakeInstanceManager,
  } as const;

  const hedronDay = readContract(config, {
    chainId,
    address: HEDRON,
    abi: stakeAbis.hedron,
    functionName: "currentDay",
  });

  const readHexStakes = async () => {
    const count = await readContract(config, {
      ...hex,
      functionName: "stakeCount",
      args: [account],
    });
    const stakes = await upTo(count, (index) =>
      readContract(config, {
        ...hex,
        functionName: "stakeLists",
        args: [account, index],
      }),
    );
    return stakes.map(toHexStake);
  };

  const readHsi = async (
    address: Address,
    index: bigint,
    tokenId?: bigint,
  ): Promise<HsiStake> => {
    const hsi = { chainId, address, abi: stakeAbis.hexStakeInstance } as const;
    const [stake, share] = await Promise.all([
      readContract(config, { ...hsi, functionName: "stakeDataFetch" }),
      readContract(config, { ...hsi, functionName: "share" }),
    ]);
    const [, mintedDays, launchBonus, startDay, , , payments, isLoaned] = share;
    return {
      id: stake.stakeId,
      index: Number(index),
      address,
      hearts: stake.stakedHearts,
      shares: stake.stakeShares,
      lockedDay: stake.lockedDay,
      stakedDays: stake.stakedDays,
      unlockedDay: stake.unlockedDay,
      tokenId,
      mintedDays,
      launchBonus,
      isLoaned,
      ...(isLoaned && { loan: { startDay, payments } }),
    };
  };
  const readHsis = async () => {
    const [direct, asNfts] = await Promise.all([
      readContract(config, {
        ...hsim,
        functionName: "hsiCount",
        args: [account],
      }),
      readContract(config, {
        ...hsim,
        functionName: "balanceOf",
        args: [account],
      }),
    ]);
    const hsis = await Promise.all([
      upTo(direct, async (index) =>
        readHsi(
          await readContract(config, {
            ...hsim,
            functionName: "hsiLists",
            args: [account, index],
          }),
          index,
        ),
      ),
      upTo(asNfts, async (index) => {
        const tokenId = await readContract(config, {
          ...hsim,
          functionName: "tokenOfOwnerByIndex",
          args: [account, index],
        });
        const address = await readContract(config, {
          ...hsim,
          functionName: "hsiToken",
          args: [tokenId],
        });
        return readHsi(address, index, tokenId);
      }),
    ]);
    return hsis.flat();
  };

  const readIcosaStakes = async (): Promise<IcosaStake[]> => {
    const icosa = { chainId, address: ICOSA, abi: stakeAbis.icosa } as const;
    const waatsa = {
      chainId,
      address: WAATSA,
      abi: stakeAbis.weAreAllTheSA,
    } as const;
    const [lastDay, hdrnStake, icsaStake, nftCount] = await Promise.all([
      // Icosa adds a day's payouts once someone uses it, so its last day can be behind.
      readContract(config, { ...icosa, functionName: "currentDay" }),
      readContract(config, {
        ...icosa,
        functionName: "hdrnStakes",
        args: [account],
      }),
      readContract(config, {
        ...icosa,
        functionName: "icsaStakes",
        args: [account],
      }),
      readContract(config, {
        ...waatsa,
        functionName: "balanceOf",
        args: [account],
      }),
    ]);
    const nftStakes = await upTo(nftCount, async (index) => {
      const tokenId = await readContract(config, {
        ...waatsa,
        functionName: "tokenOfOwnerByIndex",
        args: [account, index],
      });
      const stake = await readContract(config, {
        ...icosa,
        functionName: "nftStakes",
        args: [tokenId],
      });
      return { kind: "nft" as const, tokenId, stake };
    });
    const active = [
      { kind: "hdrn" as const, tokenId: undefined, stake: hdrnStake },
      { kind: "icsa" as const, tokenId: undefined, stake: icsaStake },
      ...nftStakes,
    ].filter(({ stake: [, , , isActive] }) => isActive);

    return Promise.all(
      active.map(async ({ kind, tokenId, stake }) => {
        const [startDay, termDay, points, , icsaBefore, hdrnBefore] = stake;
        // One started today can be cancelled, and has earned nothing.
        const pending = kind !== "nft" && startDay === (await hedronDay);
        const earned = async (
          before: bigint,
          functionName:
            | "hdrnPoolPayout"
            | "icsaPoolPayoutIcsa"
            | "icsaPoolPayoutHdrn"
            | "nftPoolPayout",
        ) => {
          if (pending) return 0n;
          // Running totals of what each point earned.
          const [now, then] = await Promise.all(
            [lastDay, termDay].map((day) =>
              readContract(config, { ...icosa, functionName, args: [day] }),
            ),
          );
          return before + (points * ((now ?? 0n) - (then ?? 0n))) / RESOLUTION;
        };
        const [earnedIcsa, earnedHdrn] = await Promise.all([
          earned(
            icsaBefore,
            kind === "hdrn"
              ? "hdrnPoolPayout"
              : kind === "icsa"
                ? "icsaPoolPayoutIcsa"
                : "nftPoolPayout",
          ),
          kind === "icsa" ? earned(hdrnBefore, "icsaPoolPayoutHdrn") : 0n,
        ]);
        return {
          kind,
          tokenId,
          amount: stake[6],
          startDay: Number(startDay),
          termDay: Number(termDay),
          minDays: stake[7],
          earnedIcsa,
          earnedHdrn,
        };
      }),
    );
  };

  const readLocked = async ({ symbol, pool }: (typeof LOCKS)[number]) => {
    const period = Number(
      await readContract(config, {
        chainId,
        address: tokenAddress(pool),
        abi: stakeAbis.perpetualPool,
        functionName: "getCurrentPeriod",
      }),
    );
    // A stake is numbered after the first period it serves. Those are odd, up to the next one.
    const stakes = await upTo(BigInt((period + 3) >> 1), async (index) => {
      const id = 2 * Number(index) + 1;
      const [, amount, , expiryPeriod, exists] = await readContract(config, {
        chainId,
        address: lockContract(symbol),
        abi: stakeAbis.diamondHandsClub,
        functionName: "stakes",
        args: [account, BigInt(id)],
      });
      if (!exists) return;
      const stake = {
        id,
        symbol,
        pool,
        amount,
        expiryPeriod: Number(expiryPeriod),
      };
      const rewards = await readRewards(stake, period);
      return { stake, rewards };
    });
    return stakes.flatMap((one) => one ?? []);
  };

  /** A lock that has ended can still have rewards. They are set as each period ends, and never expire. */
  const readRewards = async (
    { symbol, id, expiryPeriod }: LockedStake,
    period: number,
  ): Promise<LockReward[]> => {
    const over: number[] = [];
    for (let one = id; one <= expiryPeriod && one < period; one += 2)
      over.push(one);
    const rewards = await Promise.all(
      over.flatMap((one) =>
        REWARDS.map(async ([ticker, decimals]) => {
          const [amount] = await readContract(config, {
            chainId,
            address: rewardContract(symbol),
            abi: stakeAbis.rewardBucket,
            functionName: "getClaimableAmount",
            args: [account, BigInt(one), ticker, BigInt(id)],
          });
          if (amount === 0n) return;
          const claimed = await readContract(config, {
            chainId,
            address: rewardPayer(symbol),
            abi: stakeAbis.rewardDistributor,
            functionName: "didUserStakeClaimFromPeriod",
            args: [account, BigInt(id), BigInt(one), ticker],
          });
          if (claimed) return;
          return {
            symbol,
            stakeId: id,
            period: one,
            ticker,
            amount: Number(amount) / 10 ** decimals,
          };
        }),
      ),
    );
    return rewards.flatMap((one) => one ?? []);
  };

  const communis = {
    chainId,
    address: COMMUNIS,
    abi: stakeAbis.communis,
    args: [account],
  } as const;
  const [day, hexStakes, hsis, icosa, locks, staked, debt] = await Promise.all([
    hedronDay,
    readHexStakes(),
    readHsis(),
    readIcosaStakes(),
    Promise.all(LOCKS.map(readLocked)),
    readContract(config, { ...communis, functionName: "addressStakedCodeak" }),
    readContract(config, { ...communis, functionName: "addressEndBonusDebt" }),
  ]);
  const locked = locks.flat();
  return {
    account,
    chainId,
    hedronDay: Number(day),
    hex: hexStakes,
    hsis,
    icosa,
    // What is left of one that has ended is only listed for its rewards.
    locked: locked
      .filter(({ stake, rewards }) => stake.amount > 0n || rewards.length > 0)
      .map(({ stake }) => stake),
    rewards: locked.flatMap(({ rewards }) => rewards),
    communis: { staked, needed: debt[1], bonusDay: debt[0] },
  };
}

/** Reads what a chain's stakes earn: HEX's daily payouts and the pools' own stakes. */
export async function readChainStaking(
  config: Config,
  chainId: ChainId,
): Promise<ChainStaking> {
  const hex = { chainId, address: HEX, abi: stakeAbis.hex } as const;

  const readPayouts = async () => {
    const info = await readContract(config, {
      ...hex,
      functionName: "globalInfo",
    });
    const [, , , , storedDays, , , unclaimed, claimed, addresses] = info;
    const days = await readContract(config, {
      ...hex,
      functionName: "dailyDataRange",
      args: [0n, storedDays],
    });
    return sumDailyPayouts(days, { unclaimed, claimed, addresses });
  };

  const readPool = async (symbol: string): Promise<PoolStake> => {
    const address = tokenAddress(symbol);
    const pool = { chainId, address, abi: stakeAbis.perpetualPool } as const;
    const [count, supply, period, reloadEndDay] = await Promise.all([
      readContract(config, {
        ...hex,
        functionName: "stakeCount",
        args: [address],
      }),
      readContract(config, { ...pool, functionName: "totalSupply" }),
      // MAXI stakes once, so it has neither.
      symbol === "MAXI"
        ? 1n
        : readContract(config, { ...pool, functionName: "getCurrentPeriod" }),
      symbol === "MAXI"
        ? 0n
        : readContract(config, { ...pool, functionName: "RELOAD_PHASE_END" }),
    ]);
    // A pool has one stake, or none between two.
    const [stake] = await upTo(count, (index) =>
      readContract(config, {
        ...hex,
        functionName: "stakeLists",
        args: [address, index],
      }),
    );
    return {
      stake: stake && toHexStake(stake, 0),
      supply,
      period: Number(period),
      reloadEndDay: Number(reloadEndDay),
    };
  };

  const [hexDay, paidPerShare, pools] = await Promise.all([
    readContract(config, { ...hex, functionName: "currentDay" }),
    readPayouts(),
    Promise.all(
      POOLS.map(async (symbol) => [symbol, await readPool(symbol)] as const),
    ),
  ]);
  return {
    chainId,
    hexDay: Number(hexDay),
    paidPerShare,
    pools: Object.fromEntries(pools),
  };
}
