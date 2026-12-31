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
  POOLS,
  type PoolStake,
  sumDailyPayouts,
} from "./stakes";

const ICOSA_STAKE =
  "uint64 stakeStart, uint64 capitalAdded, uint120 stakePoints, bool isActive, uint80 payoutPreCapitalAddIcsa, uint80 payoutPreCapitalAddHdrn, uint80 stakeAmount, uint16 minStakeLength";

/** Only the functions read here. A test compares them with the contracts' full ABIs. */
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
  ]),
  perpetualPool: parseAbi([
    "function totalSupply() view returns (uint256)",
    "function getCurrentPeriod() view returns (uint256)",
    "function RELOAD_PHASE_END() view returns (uint256)",
  ]),
  diamondHandsClub: parseAbi([
    "function USER_AMOUNT_STAKED(address) view returns (uint256)",
    "function stakes(address, uint256) view returns (address staker, uint256 balance, uint256 stakeID, uint256 stake_expiry_period, bool initiated)",
  ]),
};

const token = (symbol: string) => {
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
const HEX = token("HEX");
const HEDRON = token("HDRN");
const ICOSA = token("ICSA");
const COMMUNIS = token("COM");
const HSIM = contract("HEX Stake Instance");
const WAATSA = contract("We Are All the SA");
/** Diamond Hands keeps a pool's locked tokens. TEAM keeps its own, in the same way. */
const lockContract = (symbol: string) =>
  symbol === "TEAM" ? token(symbol) : contract(`${symbol} Diamond Hands Club`);

const RESOLUTION = 10n ** 18n;

const upTo = <Item>(count: bigint, read: (index: bigint) => Promise<Item>) =>
  Promise.all(
    Array.from({ length: Number(count) }, (_, index) => read(BigInt(index))),
  );

const toHexStake = ([
  ,
  hearts,
  shares,
  lockedDay,
  stakedDays,
  unlockedDay,
]: readonly [
  number,
  bigint,
  bigint,
  number,
  number,
  number,
  boolean,
]): HexStake => ({ hearts, shares, lockedDay, stakedDays, unlockedDay });

/**
 * Reads everything a wallet has staked on a chain. wagmi sends reads made at the same time as one
 * request. Throws if any of them fails, so a failure never looks like having no stakes.
 */
export async function readStakes(
  config: Config,
  chainId: number,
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
    tokenId?: bigint,
  ): Promise<HsiStake> => {
    const hsi = { chainId, address, abi: stakeAbis.hexStakeInstance } as const;
    const [stake, [, mintedDays, launchBonus, , , , , isLoaned]] =
      await Promise.all([
        readContract(config, { ...hsi, functionName: "stakeDataFetch" }),
        readContract(config, { ...hsi, functionName: "share" }),
      ]);
    return {
      hearts: stake.stakedHearts,
      shares: stake.stakeShares,
      lockedDay: stake.lockedDay,
      stakedDays: stake.stakedDays,
      unlockedDay: stake.unlockedDay,
      tokenId,
      mintedDays,
      launchBonus,
      isLoaned,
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
        return readHsi(address, tokenId);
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
          termDay: Number(termDay),
          minDays: stake[7],
          earnedIcsa,
          earnedHdrn,
        };
      }),
    );
  };

  const readLocked = async ({
    symbol,
    pool,
  }: (typeof LOCKS)[number]): Promise<LockedStake[]> => {
    const club = {
      chainId,
      address: lockContract(symbol),
      abi: stakeAbis.diamondHandsClub,
    } as const;
    const total = await readContract(config, {
      ...club,
      functionName: "USER_AMOUNT_STAKED",
      args: [account],
    });
    if (total === 0n) return [];
    const period = await readContract(config, {
      chainId,
      address: token(pool),
      abi: stakeAbis.perpetualPool,
      functionName: "getCurrentPeriod",
    });
    // A stake is numbered after the first period it serves. Those are odd, up to the next one.
    const stakes = await upTo((period + 3n) / 2n, async (index) => {
      const id = 2n * index + 1n;
      const [, amount, , expiryPeriod] = await readContract(config, {
        ...club,
        functionName: "stakes",
        args: [account, id],
      });
      return { symbol, pool, amount, expiryPeriod: Number(expiryPeriod) };
    });
    return stakes.filter(({ amount }) => amount > 0n);
  };

  const [day, hexStakes, hsis, icosa, locked, communis] = await Promise.all([
    hedronDay,
    readHexStakes(),
    readHsis(),
    readIcosaStakes(),
    Promise.all(LOCKS.map(readLocked)),
    readContract(config, {
      chainId,
      address: COMMUNIS,
      abi: stakeAbis.communis,
      functionName: "addressStakedCodeak",
      args: [account],
    }),
  ]);
  return {
    chainId,
    hedronDay: Number(day),
    hex: hexStakes,
    hsis,
    icosa,
    locked: locked.flat(),
    communis,
  };
}

/** Reads what a chain's stakes earn: HEX's daily payouts and the pools' own stakes. */
export async function readChainStaking(
  config: Config,
  chainId: number,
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
    const address = token(symbol);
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
      stake: stake && toHexStake(stake),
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
