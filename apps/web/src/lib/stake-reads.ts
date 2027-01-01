import { contracts, tokenList } from "@heartdapp/contracts";
import { type Config, getBlock, readContract } from "@wagmi/core";
import { type Address, getAddress, parseAbi, zeroAddress } from "viem";
import {
  cacheHsiToken,
  cacheIcosaPayout,
  cacheRewardClaimed,
  getCachedHsiToken,
  getCachedIcosaPayout,
  invalidateRewardClaimed,
  isRewardClaimedCached,
  loadHexDaily,
  mergeHexDaily,
  trustedHexDays,
} from "./history-cache";
import {
  type AccountStakes,
  type ChainStaking,
  type HexGlobals,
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
  hedron: parseAbi([
    "function currentDay() view returns (uint256)",
    "function dailyDataList(uint256) view returns (uint72 dayMintedTotal, uint72 dayLoanedTotal, uint72 dayBurntTotal, uint32 dayInterestRate, uint8 dayMintMultiplier)",
  ]),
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
    "function icsaStakedSupply() view returns (uint256)",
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

const tokenAddresses = new Map<string, Address>();
for (const { chainId, symbol, address } of tokenList.tokens) {
  const key = `${chainId}:${symbol}`;
  if (!tokenAddresses.has(key)) tokenAddresses.set(key, address);
}

const contractAddresses = new Map<string, Address>();
for (const { chainId, name, address } of contracts) {
  const key = `${chainId}:${name}`;
  if (!contractAddresses.has(key)) contractAddresses.set(key, address);
}

export const tokenAddress = (chainId: ChainId, symbol: string): Address => {
  const found = tokenAddresses.get(`${chainId}:${symbol}`);
  if (!found)
    throw new Error(`${symbol} is not in the token list on ${chainId}`);
  return found;
};

export const contractAddress = (chainId: ChainId, name: string): Address => {
  const found = contractAddresses.get(`${chainId}:${name}`);
  if (!found)
    throw new Error(`${name} is not in the contract list on ${chainId}`);
  return found;
};

// Every staking contract has the same address on both chains; callers with a chainId still resolve scoped to it.
export const HEX = tokenAddress(1, "HEX");
export const HEDRON = tokenAddress(1, "HDRN");
export const ICOSA = tokenAddress(1, "ICSA");
export const COMMUNIS = tokenAddress(1, "COM");
export const HSIM = contractAddress(1, "HEX Stake Instance");
export const WAATSA = contractAddress(1, "We Are All the SA");
/** Diamond Hands keeps a pool's locked tokens. TEAM keeps its own, in the same way. */
export const lockContract = (symbol: string, chainId: ChainId = 1) =>
  symbol === "TEAM"
    ? tokenAddress(chainId, symbol)
    : contractAddress(chainId, `${symbol} Diamond Hands Club`);
/** Says what a lock earned. */
export const rewardContract = (symbol: string, chainId: ChainId = 1) =>
  symbol === "TEAM"
    ? tokenAddress(chainId, symbol)
    : contractAddress(chainId, `${symbol} Reward Bucket`);
/** Pays it out. */
export const rewardPayer = (symbol: string, chainId: ChainId = 1) =>
  contractAddress(chainId, `${symbol} Reward Distributor`);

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
const READ_CHUNK = 32;
const MAX_IN_FLIGHT = 3;
const DAILY_DATA_CHUNK = 500n;
/** Sanity ceilings protecting against untrusted public RPC count/period/day amplification. */
const MAX_READ_ITEMS = 2_000;
const MAX_LOCK_PERIOD = 10_000;
const MAX_HEX_STORED_DAYS = 65_535;

/** Runs `read` over `items` in bounded chunks with bounded concurrency so large stake ladders stay within RPC limits. */
export async function mapBatched<Input, Output>(
  items: readonly Input[],
  read: (item: Input) => Promise<Output>,
  chunkSize = READ_CHUNK,
  maxInFlight = MAX_IN_FLIGHT,
  signal?: AbortSignal,
): Promise<Output[]> {
  signal?.throwIfAborted();
  if (items.length === 0) return [];
  const chunks: Input[][] = [];
  for (let i = 0; i < items.length; i += chunkSize)
    chunks.push(items.slice(i, i + chunkSize));
  const results: Output[][] = new Array(chunks.length);
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      signal?.throwIfAborted();
      const current = next;
      next += 1;
      const chunk = chunks[current];
      if (chunk) results[current] = await Promise.all(chunk.map(read));
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(maxInFlight, chunks.length) }, worker),
  );
  signal?.throwIfAborted();
  return results.flat();
}

const upTo = <Item>(
  count: bigint,
  read: (index: bigint) => Promise<Item>,
  signal?: AbortSignal,
): Promise<Item[]> => {
  signal?.throwIfAborted();
  if (count <= 0n) return Promise.resolve([]);
  if (count > BigInt(MAX_READ_ITEMS)) {
    throw new Error(
      `RPC count ${count} exceeded safety bound ${MAX_READ_ITEMS}`,
    );
  }
  const total = Number(count);
  return mapBatched(
    Array.from({ length: total }, (_, index) => BigInt(index)),
    read,
    READ_CHUNK,
    MAX_IN_FLIGHT,
    signal,
  );
};

function isPinnedBlockError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const { name, message, details, shortMessage, cause } = current as {
      name?: string;
      message?: string;
      details?: string;
      shortMessage?: string;
      cause?: unknown;
    };
    if (name === "EndpointCapabilityError") return true;
    const text = `${name ?? ""} ${message ?? ""} ${shortMessage ?? ""} ${details ?? ""}`;
    if (
      /missing trie node|header not found|unknown block|block not found|distance to target block|historical state|pruned|archive node|state is not available/i.test(
        text,
      )
    )
      return true;
    current = cause;
  }
  return false;
}

/** Pins a multi-wave read to a single block number, retrying unpinned once if the RPC rejects historical block tags. */
async function withPinnedBlock<Result>(
  config: Config,
  chainId: ChainId,
  run: (blockNumber: bigint | undefined) => Promise<Result>,
): Promise<Result> {
  let blockNumber: bigint | undefined;
  try {
    const block = await getBlock(config, { chainId });
    blockNumber = typeof block?.number === "bigint" ? block.number : undefined;
  } catch {
    return run(undefined);
  }
  try {
    return await run(blockNumber);
  } catch (error) {
    if (blockNumber !== undefined && isPinnedBlockError(error))
      return run(undefined);
    throw error;
  }
}

function dedupHex(stakes: HexStake[]): HexStake[] {
  const seen = new Set<number>();
  return stakes.filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function dedupHsis(stakes: HsiStake[]): HsiStake[] {
  const byId = new Map<number, HsiStake>();
  for (const stake of stakes) {
    const existing = byId.get(stake.id);
    if (
      !existing ||
      (existing.tokenId === undefined && stake.tokenId !== undefined)
    )
      byId.set(stake.id, stake);
  }
  return [...byId.values()];
}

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
 * Reads everything a wallet has staked on a chain at one pinned block. Throws if any read fails, so a failure
 * never looks like having no stakes.
 */
export async function readStakes(
  config: Config,
  chainId: ChainId,
  rawAccount: Address,
  signal?: AbortSignal,
): Promise<AccountStakes> {
  signal?.throwIfAborted();
  const account = getAddress(rawAccount);
  const hexAddr = tokenAddress(chainId, "HEX");
  const hedronAddr = tokenAddress(chainId, "HDRN");
  const icosaAddr = tokenAddress(chainId, "ICSA");
  const communisAddr = tokenAddress(chainId, "COM");
  const hsimAddr = contractAddress(chainId, "HEX Stake Instance");
  const waatsaAddr = contractAddress(chainId, "We Are All the SA");

  return withPinnedBlock(config, chainId, async (blockNumber) => {
    const atBlock = blockNumber !== undefined ? { blockNumber } : {};
    const hex = { chainId, address: hexAddr, abi: stakeAbis.hex } as const;
    const hsim = {
      chainId,
      address: hsimAddr,
      abi: stakeAbis.hexStakeInstanceManager,
    } as const;

    const hedronDayPromise = readContract(config, {
      chainId,
      address: hedronAddr,
      abi: stakeAbis.hedron,
      functionName: "currentDay",
      ...atBlock,
    });
    const hedronMintMultiplierPromise = hedronDayPromise.then((day) =>
      readContract(config, {
        chainId,
        address: hedronAddr,
        abi: stakeAbis.hedron,
        functionName: "dailyDataList",
        args: [day],
        ...atBlock,
      }).then((row) => row[4]),
    );

    const readHexStakes = async () => {
      const count = await readContract(config, {
        ...hex,
        functionName: "stakeCount",
        args: [account],
        ...atBlock,
      });
      const stakes = await upTo(count, (index) =>
        readContract(config, {
          ...hex,
          functionName: "stakeLists",
          args: [account, index],
          ...atBlock,
        }),
      );
      return dedupHex(stakes.map(toHexStake));
    };

    const readHsi = async (
      address: Address,
      index: bigint,
      tokenId?: bigint,
    ): Promise<HsiStake> => {
      const hsi = {
        chainId,
        address,
        abi: stakeAbis.hexStakeInstance,
      } as const;
      const [stake, share] = await Promise.all([
        readContract(config, {
          ...hsi,
          functionName: "stakeDataFetch",
          ...atBlock,
        }),
        readContract(config, { ...hsi, functionName: "share", ...atBlock }),
      ]);
      const [
        ,
        mintedDays,
        launchBonus,
        startDay,
        loanedDays,
        ,
        payments,
        isLoaned,
      ] = share;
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
        ...(isLoaned && { loan: { startDay, loanedDays, payments } }),
      };
    };

    const readHsis = async () => {
      const [direct, asNfts] = await Promise.all([
        readContract(config, {
          ...hsim,
          functionName: "hsiCount",
          args: [account],
          ...atBlock,
        }),
        readContract(config, {
          ...hsim,
          functionName: "balanceOf",
          args: [account],
          ...atBlock,
        }),
      ]);
      const hsis = await Promise.all([
        upTo(direct, async (index) =>
          readHsi(
            await readContract(config, {
              ...hsim,
              functionName: "hsiLists",
              args: [account, index],
              ...atBlock,
            }),
            index,
          ),
        ),
        upTo(
          asNfts,
          async (index) => {
            const tokenId = await readContract(config, {
              ...hsim,
              functionName: "tokenOfOwnerByIndex",
              args: [account, index],
              ...atBlock,
            });
            let address = getCachedHsiToken(
              config,
              chainId,
              tokenId,
              blockNumber,
            );
            let fromCache = !!address;
            if (!address) {
              address = await readContract(config, {
                ...hsim,
                functionName: "hsiToken",
                args: [tokenId],
                ...atBlock,
              });
              fromCache = false;
            }
            if (getAddress(address) === zeroAddress) {
              throw new Error(`Invalid zero HSI contract for token ${tokenId}`);
            }
            const stake = await readHsi(address, index, tokenId);
            if (!fromCache) {
              cacheHsiToken(config, chainId, tokenId, address, blockNumber);
            }
            return stake;
          },
          signal,
        ),
      ]);
      return dedupHsis(hsis.flat());
    };

    const readIcosaStakes = async (): Promise<IcosaStake[]> => {
      const icosa = {
        chainId,
        address: icosaAddr,
        abi: stakeAbis.icosa,
      } as const;
      const waatsa = {
        chainId,
        address: waatsaAddr,
        abi: stakeAbis.weAreAllTheSA,
      } as const;
      const [lastDay, hdrnStake, icsaStake, nftCount] = await Promise.all([
        // Icosa adds a day's payouts once someone uses it, so its last day can be behind.
        readContract(config, {
          ...icosa,
          functionName: "currentDay",
          ...atBlock,
        }),
        readContract(config, {
          ...icosa,
          functionName: "hdrnStakes",
          args: [account],
          ...atBlock,
        }),
        readContract(config, {
          ...icosa,
          functionName: "icsaStakes",
          args: [account],
          ...atBlock,
        }),
        readContract(config, {
          ...waatsa,
          functionName: "balanceOf",
          args: [account],
          ...atBlock,
        }),
      ]);
      const toIcosaStake = async ({
        kind,
        tokenId,
        stake,
      }: {
        kind: "hdrn" | "icsa" | "nft";
        tokenId?: bigint;
        stake: typeof hdrnStake;
      }): Promise<IcosaStake> => {
        const [startDay, termDay, points, , icsaBefore, hdrnBefore] = stake;
        // One started today can be cancelled, and has earned nothing.
        const pending = kind !== "nft" && startDay === (await hedronDayPromise);
        const earned = async (
          before: bigint,
          functionName:
            | "hdrnPoolPayout"
            | "icsaPoolPayoutIcsa"
            | "icsaPoolPayoutHdrn"
            | "nftPoolPayout",
        ) => {
          if (pending) return 0n;
          if (points === 0n || lastDay === termDay) return before;
          // Running totals of what each point earned. Past days (< lastDay) are immutable on-chain.
          const readPayoutDay = async (day: bigint) => {
            if (day < lastDay) {
              const cached = getCachedIcosaPayout(
                config,
                chainId,
                functionName,
                day,
                blockNumber,
              );
              if (cached !== undefined) return cached;
            }
            const value =
              (await readContract(config, {
                ...icosa,
                functionName,
                args: [day],
                ...atBlock,
              })) ?? 0n;
            if (day < lastDay) {
              cacheIcosaPayout(
                config,
                chainId,
                functionName,
                day,
                lastDay,
                value,
                blockNumber,
              );
            }
            return value;
          };
          const [current, previous] = await Promise.all([
            readPayoutDay(lastDay),
            readPayoutDay(termDay),
          ]);
          const delta = current > previous ? current - previous : 0n;
          return before + (points * delta) / RESOLUTION;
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
      };

      const [hdrn, icsa, nfts] = await Promise.all([
        hdrnStake[3]
          ? toIcosaStake({ kind: "hdrn", stake: hdrnStake })
          : undefined,
        icsaStake[3]
          ? toIcosaStake({ kind: "icsa", stake: icsaStake })
          : undefined,
        upTo(nftCount, async (index) => {
          const tokenId = await readContract(config, {
            ...waatsa,
            functionName: "tokenOfOwnerByIndex",
            args: [account, index],
            ...atBlock,
          });
          const stake = await readContract(config, {
            ...icosa,
            functionName: "nftStakes",
            args: [tokenId],
            ...atBlock,
          });
          return stake[3]
            ? toIcosaStake({ kind: "nft", tokenId, stake })
            : undefined;
        }),
      ]);
      return [hdrn, icsa, ...nfts].filter(
        (one): one is IcosaStake => one !== undefined,
      );
    };

    const uniqueLockPools = [...new Set(LOCKS.map(({ pool }) => pool))];
    const poolPeriodsPromise = Promise.all(
      uniqueLockPools.map(
        async (pool) =>
          [
            pool,
            Number(
              await readContract(config, {
                chainId,
                address: tokenAddress(chainId, pool),
                abi: stakeAbis.perpetualPool,
                functionName: "getCurrentPeriod",
                ...atBlock,
              }),
            ),
          ] as const,
      ),
    ).then((entries) => Object.fromEntries(entries));

    /** A lock that has ended can still have rewards. They are set as each period ends, and never expire. */
    const readRewards = async (
      { symbol, id, expiryPeriod }: LockedStake,
      period: number,
    ): Promise<LockReward[]> => {
      const over: number[] = [];
      for (let one = id; one <= expiryPeriod && one < period; one += 2)
        over.push(one);
      if (over.length === 0) return [];
      const bucket = rewardContract(symbol, chainId);
      const payer = rewardPayer(symbol, chainId);
      const queries = over.flatMap((one) =>
        REWARDS.map(([ticker, decimals]) => ({ one, ticker, decimals })),
      );
      const rewards = await mapBatched(
        queries,
        async ({ one, ticker, decimals }) => {
          const claimKey = `${chainId}:${symbol}:${account.toLowerCase()}:${id}:${one}:${ticker}`;
          if (isRewardClaimedCached(config, claimKey, blockNumber)) return;
          const [amount] = await readContract(config, {
            chainId,
            address: bucket,
            abi: stakeAbis.rewardBucket,
            functionName: "getClaimableAmount",
            args: [account, BigInt(one), ticker, BigInt(id)],
            ...atBlock,
          });
          if (amount === 0n) {
            invalidateRewardClaimed(config, claimKey);
            return;
          }
          const claimed = await readContract(config, {
            chainId,
            address: payer,
            abi: stakeAbis.rewardDistributor,
            functionName: "didUserStakeClaimFromPeriod",
            args: [account, BigInt(id), BigInt(one), ticker],
            ...atBlock,
          });
          if (claimed) {
            cacheRewardClaimed(config, claimKey, blockNumber);
            return;
          }
          invalidateRewardClaimed(config, claimKey);
          return {
            symbol,
            stakeId: id,
            period: one,
            ticker,
            amount: Number(amount) / 10 ** decimals,
          };
        },
        READ_CHUNK,
        MAX_IN_FLIGHT,
        signal,
      );
      return rewards.flatMap((one) => one ?? []);
    };

    const readLocked = async ({ symbol, pool }: (typeof LOCKS)[number]) => {
      const periods = await poolPeriodsPromise;
      const rawPeriod = periods[pool] ?? 0;
      if (
        !Number.isSafeInteger(rawPeriod) ||
        rawPeriod < 0 ||
        rawPeriod > MAX_LOCK_PERIOD
      ) {
        throw new Error(`RPC period ${rawPeriod} out of safety bounds`);
      }
      const period = rawPeriod;
      const club = lockContract(symbol, chainId);
      // A stake is numbered after the first period it serves. Those are odd, up to the next one.
      const stakes = await upTo(
        BigInt(Math.floor((period + 3) / 2)),
        async (index) => {
          const id = 2 * Number(index) + 1;
          const [, amount, , expiryPeriod, exists] = await readContract(
            config,
            {
              chainId,
              address: club,
              abi: stakeAbis.diamondHandsClub,
              functionName: "stakes",
              args: [account, BigInt(id)],
              ...atBlock,
            },
          );
          if (!exists) return;
          const stake = {
            id,
            symbol,
            pool,
            amount,
            expiryPeriod: Math.min(Number(expiryPeriod), MAX_LOCK_PERIOD),
          };
          const rewards = await readRewards(stake, period);
          return { stake, rewards };
        },
        signal,
      );
      return stakes.flatMap((one) => one ?? []);
    };

    const communis = {
      chainId,
      address: communisAddr,
      abi: stakeAbis.communis,
      args: [account],
    } as const;
    const [
      day,
      hedronMintMultiplier,
      poolPeriods,
      hexStakes,
      hsis,
      icosa,
      locks,
      staked,
      debt,
    ] = await Promise.all([
      hedronDayPromise,
      hedronMintMultiplierPromise,
      poolPeriodsPromise,
      readHexStakes(),
      readHsis(),
      readIcosaStakes(),
      Promise.all(LOCKS.map(readLocked)),
      readContract(config, {
        ...communis,
        functionName: "addressStakedCodeak",
        ...atBlock,
      }),
      readContract(config, {
        ...communis,
        functionName: "addressEndBonusDebt",
        ...atBlock,
      }),
    ]);
    const locked = locks.flat();
    return {
      account,
      chainId,
      hedronDay: Number(day),
      hedronMintMultiplier,
      poolPeriods,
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
  });
}

/** Reads what a chain's stakes earn: HEX's daily payouts and the pools' own stakes, at one pinned block. */
export async function readChainStaking(
  config: Config,
  chainId: ChainId,
  signal?: AbortSignal,
): Promise<ChainStaking> {
  signal?.throwIfAborted();
  const hexAddr = tokenAddress(chainId, "HEX");

  return withPinnedBlock(config, chainId, async (blockNumber) => {
    const atBlock = blockNumber !== undefined ? { blockNumber } : {};
    const hex = { chainId, address: hexAddr, abi: stakeAbis.hex } as const;

    const readPayouts = async (): Promise<{
      paidPerShare: number[];
      hexGlobals: HexGlobals;
    }> => {
      const info = await readContract(config, {
        ...hex,
        functionName: "globalInfo",
        ...atBlock,
      });
      const [
        lockedHeartsTotal,
        nextStakeSharesTotal,
        ,
        stakePenaltyTotal,
        storedDays,
        stakeSharesTotal,
        ,
        unclaimed,
        claimed,
        addresses,
        ,
        totalSupply,
      ] = info;
      if (storedDays < 0n || storedDays > BigInt(MAX_HEX_STORED_DAYS)) {
        throw new Error(
          `HEX storedDays ${storedDays} exceeded uint16 safety bound`,
        );
      }
      const total = Number(storedDays);
      const cached = loadHexDaily(config, chainId);
      const trusted = trustedHexDays(cached, total);
      let days: readonly bigint[];
      if (trusted === total && cached) {
        days = cached.days.slice(0, total);
        if (cached.days.length > total) {
          // A shallow reorg shrank storedDays; trim the persisted tail cleanly.
          mergeHexDaily(config, chainId, cached, total, [], total, blockNumber);
        }
      } else {
        const windows: [bigint, bigint][] = [];
        for (
          let begin = BigInt(trusted);
          begin < storedDays;
          begin += DAILY_DATA_CHUNK
        ) {
          const end =
            begin + DAILY_DATA_CHUNK < storedDays
              ? begin + DAILY_DATA_CHUNK
              : storedDays;
          windows.push([begin, end]);
        }
        const fetched = (
          await mapBatched(
            windows,
            async ([begin, end]) => {
              const chunk = await readContract(config, {
                ...hex,
                functionName: "dailyDataRange",
                args: [begin, end],
                ...atBlock,
              });
              const expected = Number(end - begin);
              if (chunk.length !== expected) {
                throw new Error(
                  `dailyDataRange([${begin}, ${end}]) returned ${chunk.length} days, expected ${expected}`,
                );
              }
              return chunk;
            },
            1,
            MAX_IN_FLIGHT,
            signal,
          )
        ).flat();
        days = mergeHexDaily(
          config,
          chainId,
          cached,
          trusted,
          fetched,
          total,
          blockNumber,
        ).days;
      }
      return {
        paidPerShare: sumDailyPayouts(days, { unclaimed, claimed, addresses }),
        hexGlobals: {
          lockedHeartsTotal,
          nextStakeSharesTotal,
          stakePenaltyTotal,
          stakeSharesTotal,
          totalSupply,
          storedDays: total,
        },
      };
    };

    const readPool = async (symbol: string): Promise<PoolStake> => {
      const address = tokenAddress(chainId, symbol);
      const pool = {
        chainId,
        address,
        abi: stakeAbis.perpetualPool,
      } as const;
      const [count, supply, period, reloadEndDay] = await Promise.all([
        readContract(config, {
          ...hex,
          functionName: "stakeCount",
          args: [address],
          ...atBlock,
        }),
        readContract(config, {
          ...pool,
          functionName: "totalSupply",
          ...atBlock,
        }),
        // MAXI stakes once, so it has neither.
        symbol === "MAXI"
          ? 1n
          : readContract(config, {
              ...pool,
              functionName: "getCurrentPeriod",
              ...atBlock,
            }),
        symbol === "MAXI"
          ? 0n
          : readContract(config, {
              ...pool,
              functionName: "RELOAD_PHASE_END",
              ...atBlock,
            }),
      ]);
      // A pool has one stake, or none between two.
      const stake =
        count > 0n
          ? await readContract(config, {
              ...hex,
              functionName: "stakeLists",
              args: [address, 0n],
              ...atBlock,
            })
          : undefined;
      return {
        stake: stake && toHexStake(stake, 0),
        supply,
        period: Number(period),
        reloadEndDay: Number(reloadEndDay),
      };
    };

    const [hexDay, { paidPerShare, hexGlobals }, pools] = await Promise.all([
      readContract(config, { ...hex, functionName: "currentDay", ...atBlock }),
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
      hexGlobals,
    };
  });
}
