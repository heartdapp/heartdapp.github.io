import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import {
  type Address,
  BaseError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  erc20Abi,
  getAddress,
} from "viem";
import { type Config, useConfig, useReadContracts } from "wagmi";
import { type CommunisMint, readCommunisMints } from "./communis";
import { portfolioChains } from "./snapshot";
import {
  type HexKind,
  isFree,
  isHexStake,
  readLoan,
  readMintable,
} from "./stake-actions";
import {
  readChainStaking,
  readStakes,
  stakeAbis,
  tokenAddress,
} from "./stake-reads";
import {
  type AccountStakes,
  bySoonest,
  type ChainStaking,
  hasStakes,
  type LockReward,
  listStakes,
  POOLS,
  poolShare,
  type Stake,
  type StakeAmount,
} from "./stakes";
import { type ChainId, toWhole } from "./transfer";
import { type ChainSnapshot, tokensOn, type WalletPart } from "./valuation";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Wait a few seconds past 00:00 UTC so the first post-midnight block is mined before refetching. */
const MIDNIGHT_BUFFER_MS = 5_000;

/** Milliseconds until the next UTC midnight, when HEX and Hedron advance to a new day. */
export function msUntilUtcMidnight(now = Date.now()): number {
  const intoDay = ((now % DAY_MS) + DAY_MS) % DAY_MS;
  return DAY_MS - intoDay;
}

const toChainId = (chainId: number): ChainId | undefined =>
  chainId === 1 || chainId === 369 ? chainId : undefined;

const uniqueAccounts = (accounts: readonly Address[]): Address[] => {
  const seen = new Set<Address>();
  for (const account of accounts) seen.add(getAddress(account));
  return [...seen];
};

export const stakesQuery = (
  config: Config,
  chainId: ChainId,
  rawAccount: Address,
) => {
  const account = getAddress(rawAccount);
  return queryOptions({
    queryKey: ["stakes", chainId, account],
    queryFn: (ctx?: { signal?: AbortSignal }) =>
      readStakes(config, chainId, account, ctx?.signal),
    staleTime: MINUTE_MS,
    refetchInterval: 5 * MINUTE_MS,
    refetchOnWindowFocus: true,
  });
};

// HEX and Maximus periods can flip right at 00:00 UTC, so refresh on focus and right after midnight.
export const chainStakingQuery = (config: Config, chainId: ChainId) =>
  queryOptions({
    queryKey: ["staking", chainId],
    queryFn: (ctx?: { signal?: AbortSignal }) =>
      readChainStaking(config, chainId, ctx?.signal),
    staleTime: MINUTE_MS,
    refetchInterval: () =>
      Math.min(5 * MINUTE_MS, msUntilUtcMidnight() + MIDNIGHT_BUFFER_MS),
    refetchOnWindowFocus: true,
  });

/** Each wallet on each chain is its own query, like its balances. */
function useAccountStakes(accounts: Address[]) {
  const config = useConfig();
  const reads = uniqueAccounts(accounts).flatMap((account) =>
    portfolioChains.map(({ id }) => ({ account, chainId: id })),
  );
  const queries = useQueries({
    queries: reads.map(({ account, chainId }) =>
      stakesQuery(config, chainId, account),
    ),
  });
  return queries.map((query, index) => ({
    query,
    chainId: reads[index]?.chainId,
  }));
}

function useChainStaking(needed: (chainId: number) => boolean) {
  const config = useConfig();
  const queries = useQueries({
    queries: portfolioChains.map(({ id }) => ({
      ...chainStakingQuery(config, id),
      enabled: needed(id),
    })),
  });
  return queries.map((query, index) => ({
    query,
    chainId: portfolioChains[index]?.id,
  }));
}

/** Every stake in the wallets, and the reads they come from. */
export function useStakes(
  accounts: Address[],
  snapshots: ChainSnapshot[] = [],
) {
  const reads = useAccountStakes(accounts);
  const onChain = (id: number): AccountStakes[] =>
    reads.flatMap(({ query, chainId }) =>
      chainId === id ? (query.data ?? []) : [],
    );
  const staked = (id: number) => onChain(id).some(hasStakes);
  // Loaded ahead of time, so a pool token's drawer opens at its full height.
  const holdsPool = (id: number) =>
    tokensOn(id).some(
      ({ symbol, address }) =>
        POOLS.includes(symbol) &&
        snapshots.some(
          ({ chainId, balances }) => chainId === id && balances.get(address),
        ),
    );
  const chains = useChainStaking((id) => staked(id) || holdsPool(id));
  const needed = chains.filter(
    ({ chainId }) => chainId !== undefined && staked(chainId),
  );
  return {
    /** What each chain's stakes earn. Kept after the last one there has ended. */
    chains: chains.flatMap(({ query }) => query.data ?? []),
    stakes: needed.flatMap(({ query }) =>
      query.data ? listStakes(onChain(query.data.chainId), query.data) : [],
    ),
    reads: [...reads, ...needed],
  };
}

/** The part of the pools' HEX stakes that each wallet's pool tokens stand for, on each chain. */
export function usePoolShares(symbol: string, parts: WalletPart[]): Stake[] {
  const pooled = POOLS.includes(symbol)
    ? parts.flatMap(({ account, held }) =>
        held.chains
          // The bridge's copies have no part in the pool on their chain.
          .filter((one) => one.symbol === symbol && one.amount > 0)
          .map(({ chainId, amount }) => ({ account, chainId, amount })),
      )
    : [];
  return useChainStaking((id) => pooled.some(({ chainId }) => chainId === id))
    .flatMap(({ query: { data: chain } }) =>
      chain
        ? pooled
            .filter(({ chainId }) => chainId === chain.chainId)
            .flatMap(
              ({ account, amount }) =>
                poolShare(symbol, chain, account, amount) ?? [],
            )
        : [],
    )
    .sort(bySoonest);
}

/** A stake, with what its chain's stakes earn. */
export interface OwnStake {
  stake: Stake;
  chain: ChainStaking;
}

/** What one wallet's locks of a token earned and haven't been paid, on each chain. */
export function useOwnRewards(
  account: Address | undefined,
  symbol: string,
): (LockReward & { chainId: ChainId })[] {
  return useAccountStakes(account ? [account] : []).flatMap(
    ({ query: { data } }) =>
      (data?.rewards ?? [])
        .filter((reward) => reward.symbol === symbol)
        .map((reward) => ({ ...reward, chainId: data?.chainId ?? 1 })),
  );
}

/** What one wallet has staked on a chain, and what its chain's stakes earn. Missing until they are read. */
export function useWalletStaking(
  account: Address,
  chainId: ChainId,
  enabled: boolean,
) {
  const config = useConfig();
  const wallet = useQuery({
    ...stakesQuery(config, chainId, account),
    enabled,
  });
  const chain = useQuery({
    ...chainStakingQuery(config, chainId),
    enabled,
  });
  return {
    wallet: wallet.data,
    chain: chain.data,
    isError: [wallet, chain].some(({ data, isError }) => !data && isError),
    refetch: () => {
      wallet.refetch();
      chain.refetch();
    },
  };
}

/** Simulated mints in flight at once, so a wallet with hundreds of stakes doesn't flood the endpoint. */
const MINT_READS = 10;

/** Whether Hedron can pay for a stake: it has locked, and isn't an NFT or behind a loan. */
export const canMint = ({ stake, chain }: OwnStake) =>
  isFree(stake) && isHexStake(stake) && chain.hexDay >= stake.raw.lockedDay;

/** Whether an error is a deterministic on-chain contract revert that retrying will not fix. */
export function isContractRevert(error: unknown): boolean {
  if (error instanceof ContractFunctionRevertedError) return true;
  if (error instanceof BaseError) {
    const reverted = error.walk(
      (err) =>
        err instanceof ContractFunctionRevertedError ||
        (err instanceof ContractFunctionExecutionError &&
          /reverted/i.test(err.shortMessage)),
    );
    if (reverted) return true;
  }
  return false;
}

function mintableQueryOptions(
  config: Config,
  account: Address | undefined,
  own: readonly OwnStake[],
) {
  const normalized = account && getAddress(account);
  const ready = own.flatMap(({ stake, chain }) =>
    canMint({ stake, chain }) && isHexStake(stake) ? [{ stake, chain }] : [],
  );
  return queryOptions({
    // An HSI's place in the list can change when another one ends, and mintable HDRN grows each HEX day.
    queryKey: [
      "mintable",
      "hedron",
      normalized,
      ready.map(
        ({ stake, chain }) => `${stake.key} ${stake.raw.index} ${chain.hexDay}`,
      ),
    ],
    enabled: !!normalized,
    staleTime: MINUTE_MS,
    refetchOnWindowFocus: true,
    retry: (failureCount, error) =>
      failureCount < 2 && !isContractRevert(error),
    queryFn: async (ctx?: { signal?: AbortSignal }) => {
      const signal = ctx?.signal;
      const amounts = new Map<string, number>();
      if (!normalized || ready.length === 0) return amounts;
      let succeeded = 0;
      let firstError: unknown;
      for (let from = 0; from < ready.length; from += MINT_READS) {
        signal?.throwIfAborted();
        const settled = await Promise.allSettled(
          ready.slice(from, from + MINT_READS).map(async ({ stake }) => ({
            key: stake.key,
            amount: await readMintable(config, normalized, stake),
          })),
        );
        signal?.throwIfAborted();
        for (const result of settled) {
          if (result.status === "fulfilled") {
            succeeded += 1;
            if (result.value.amount > 0)
              amounts.set(result.value.key, result.value.amount);
          } else if (firstError === undefined) {
            firstError = result.reason;
          }
        }
      }
      if (succeeded === 0 && firstError !== undefined) throw firstError;
      return amounts;
    },
  });
}

/** How much HDRN each stake can mint now, by its key. Those with none are left out. */
export function useMintable(account: Address | undefined, own: OwnStake[]) {
  const config = useConfig();
  return useQuery(mintableQueryOptions(config, account, own));
}

interface CommunisChainRead {
  chainId: ChainId | undefined;
  query: {
    data?: AccountStakes;
    isError: boolean;
    error?: unknown;
  };
}

function communisMintsQueryOptions(
  config: Config,
  account: Address | undefined,
  native: readonly OwnStake[],
  reads: readonly CommunisChainRead[],
) {
  const normalized = account && getAddress(account);
  return queryOptions({
    queryKey: [
      "mintable",
      "communis",
      normalized,
      native.map(({ stake, chain }) => `${stake.key} ${chain.hexDay}`),
      reads.map(({ chainId, query }) =>
        query.data
          ? `${chainId}:${query.data.communis.staked.toString()}:${query.data.communis.needed.toString()}:${query.data.communis.bonusDay}`
          : `${chainId}:${query.isError ? "error" : "pending"}`,
      ),
    ],
    enabled:
      !!normalized &&
      (native.length === 0 ||
        reads.every(({ query }) => query.data || query.isError)),
    staleTime: MINUTE_MS,
    refetchOnWindowFocus: true,
    queryFn: async (ctx?: { signal?: AbortSignal }) => {
      const signal = ctx?.signal;
      const mints = new Map<string, CommunisMint>();
      if (!normalized || native.length === 0) return mints;
      const settled = await Promise.allSettled(
        reads.map(async ({ query, chainId }) => {
          signal?.throwIfAborted();
          if (chainId === undefined)
            return [] as readonly [string, CommunisMint][];
          const stakes = native
            .filter(({ stake }) => stake.chainId === chainId)
            .map(({ stake }) => stake);
          if (stakes.length === 0)
            return [] as readonly [string, CommunisMint][];
          if (!query.data)
            throw (
              query.error ??
              new Error(`Could not read Communis stake state on ${chainId}`)
            );
          const { chainId: id, communis } = query.data;
          return [
            ...(await readCommunisMints(
              config,
              normalized,
              id,
              stakes,
              communis,
              signal,
            )),
          ];
        }),
      );
      let succeeded = 0;
      let firstError: unknown;
      for (const result of settled) {
        if (result.status === "fulfilled") {
          succeeded += 1;
          for (const [key, mint] of result.value) mints.set(key, mint);
        } else if (firstError === undefined) {
          firstError = result.reason;
        }
      }
      if (succeeded === 0 && firstError !== undefined) throw firstError;
      return mints;
    },
  });
}

/** How much COM each HEX stake can mint now, by its key. Those with none are left out. */
export function useCommunisMints(
  account: Address | undefined,
  own: OwnStake[],
) {
  const config = useConfig();
  const normalized = account && getAddress(account);
  const native = own.filter(({ stake }) => stake.kind === "hex");
  const neededChains = [
    ...new Set(native.map(({ stake }) => stake.chainId)),
  ] as ChainId[];
  const queries = useQueries({
    queries: normalized
      ? neededChains.map((chainId) => stakesQuery(config, chainId, normalized))
      : [],
  });
  const reads = queries.map((query, index) => ({
    query,
    chainId: neededChains[index],
  }));
  return useQuery(communisMintsQueryOptions(config, normalized, native, reads));
}

/** Formats a stake's attached mintable HDRN and COM into display amounts. */
export function attachedAmountsFor(
  stakeKey: string,
  hedron: ReadonlyMap<string, number>,
  communis: ReadonlyMap<string, CommunisMint>,
): StakeAmount[] {
  const attached: StakeAmount[] = [];
  const hdrn = hedron.get(stakeKey);
  if (hdrn !== undefined && hdrn > 0) {
    attached.push({ symbol: "HDRN", amount: hdrn });
  }
  const com = communis.get(stakeKey);
  if (com !== undefined && com.amount > 0n) {
    const whole = toWhole(com.amount, 12);
    if (whole > 0) attached.push({ symbol: "COM", amount: whole });
  }
  return attached;
}

export interface StakeAttachmentStatus {
  hedronPending: boolean;
  hedronError: boolean;
  communisPending: boolean;
  communisError: boolean;
}

export interface StakeAttachments {
  /** Mintable HDRN per native HEX stake key. */
  hedron: ReadonlyMap<string, number>;
  /** Mintable COM per native HEX stake key. */
  communis: ReadonlyMap<string, CommunisMint>;
  /** Attached HDRN/COM amounts per stake key for `StakeRow` / `StakeDetail`. */
  byKey: ReadonlyMap<string, readonly StakeAmount[]>;
  /** Per-owner loading/error state so `StakeDetail` reuses list queries without refetching. */
  statusFor: (owner: Address | undefined) => StakeAttachmentStatus;
}

const IDLE_ATTACHMENT_STATUS: StakeAttachmentStatus = {
  hedronPending: false,
  hedronError: false,
  communisPending: false,
  communisError: false,
};

/** Reads mintable Hedron (HDRN) and Communis (COM) across all native HEX stakes, grouped by owner. */
export function useStakeAttachments(
  stakes: readonly Stake[],
  chains: readonly ChainStaking[],
): StakeAttachments {
  const config = useConfig();
  const byOwner = new Map<Address, OwnStake[]>();
  for (const stake of stakes) {
    if (stake.kind !== "hex") continue;
    const chain = chains.find(({ chainId }) => chainId === stake.chainId);
    if (!chain) continue;
    const owner = getAddress(stake.owner);
    const list = byOwner.get(owner);
    if (list) list.push({ stake, chain });
    else byOwner.set(owner, [{ stake, chain }]);
  }
  const owners = [...byOwner.entries()];
  const stakeReadSpecs = owners.flatMap(([owner, own]) => {
    const chainIds = [...new Set(own.map(({ stake }) => stake.chainId))];
    return chainIds.map((chainId) => ({ owner, chainId }));
  });
  const stakeReads = useQueries({
    queries: stakeReadSpecs.map(({ owner, chainId }) =>
      stakesQuery(config, chainId, owner),
    ),
  });
  const readsByOwner = new Map<Address, CommunisChainRead[]>();
  stakeReadSpecs.forEach(({ owner, chainId }, index) => {
    const query = stakeReads[index];
    if (!query) return;
    const list = readsByOwner.get(owner);
    const entry = { chainId, query };
    if (list) list.push(entry);
    else readsByOwner.set(owner, [entry]);
  });

  const hedronQueries = useQueries({
    queries: owners.map(([owner, own]) =>
      mintableQueryOptions(config, owner, own),
    ),
  });
  const communisQueries = useQueries({
    queries: owners.map(([owner, own]) =>
      communisMintsQueryOptions(
        config,
        owner,
        own,
        readsByOwner.get(owner) ?? [],
      ),
    ),
  });

  const hedron = new Map<string, number>();
  const communis = new Map<string, CommunisMint>();
  const ownerIndex = new Map<Address, number>();
  owners.forEach(([owner], index) => {
    ownerIndex.set(owner, index);
    const hdrnMap = hedronQueries[index]?.data;
    if (hdrnMap) {
      for (const [key, amount] of hdrnMap) hedron.set(key, amount);
    }
    const comMap = communisQueries[index]?.data;
    if (comMap) {
      for (const [key, mint] of comMap) communis.set(key, mint);
    }
  });

  const byKey = new Map<string, readonly StakeAmount[]>();
  for (const stake of stakes) {
    if (stake.kind !== "hex") continue;
    const amounts = attachedAmountsFor(stake.key, hedron, communis);
    if (amounts.length > 0) byKey.set(stake.key, amounts);
  }

  const statusFor = (owner: Address | undefined): StakeAttachmentStatus => {
    if (!owner) return IDLE_ATTACHMENT_STATUS;
    const index = ownerIndex.get(getAddress(owner));
    if (index === undefined) return IDLE_ATTACHMENT_STATUS;
    const hq = hedronQueries[index];
    const cq = communisQueries[index];
    return {
      hedronPending: Boolean(hq?.isPending),
      hedronError: Boolean(hq?.isError),
      communisPending: Boolean(cq?.isPending),
      communisError: Boolean(cq?.isError),
    };
  };

  return { hedron, communis, byKey, statusFor };
}

export interface UseLoanOptions {
  hexDay?: number;
  hdrnBalance?: bigint;
}

/** The HDRN that an HSI's loan takes to pay off, or its next payment. Fails when the wallet has less. */
export function useLoan(
  account: Address,
  stake: HexKind | undefined,
  part: "pay" | "repay" = "repay",
  options?: UseLoanOptions,
) {
  const config = useConfig();
  const normalized = getAddress(account);
  const payments = stake?.kind === "hsi" ? stake.raw.loan?.payments : undefined;
  return useQuery({
    queryKey: [
      "mintable",
      "loan",
      normalized,
      stake?.key,
      part,
      stake?.isLoaned,
      stake?.raw.index,
      payments,
      options?.hexDay,
      options?.hdrnBalance?.toString(),
    ],
    enabled: !!stake?.isLoaned,
    retry: false,
    refetchOnWindowFocus: true,
    queryFn: () => {
      if (!stake) throw new Error("No loan");
      return readLoan(config, normalized, stake, part);
    },
  });
}

/** What a new HEX stake's shares cost on a chain, and HEX's day there. Each is missing until it is read. */
export function useHexToday(chainId: number, enabled: boolean) {
  const validChain = toChainId(chainId);
  const active = enabled && validChain !== undefined;
  const hex =
    validChain !== undefined
      ? ({
          address: tokenAddress(validChain, "HEX"),
          abi: stakeAbis.hex,
          chainId: validChain,
        } as const)
      : undefined;
  const { data, isError, refetch } = useReadContracts({
    allowFailure: false,
    contracts: hex
      ? ([
          { ...hex, functionName: "globalInfo" },
          { ...hex, functionName: "currentDay" },
        ] as const)
      : undefined,
    query: {
      enabled: active,
      staleTime: MINUTE_MS,
      refetchOnWindowFocus: true,
    },
  });
  return {
    shareRate: data?.[0]?.[2],
    today: data?.[1] !== undefined ? Number(data[1]) : undefined,
    isError,
    refetch,
  };
}

/**
 * Reads total supply of HDRN or ICSA on a chain (including burned `Icosa.icsaStakedSupply()` for ICSA),
 * with error and refetch controls. Safe to call for non-Icosa symbols (such as `"ETH"` or `"PLS"`).
 */
export function useSupplyQuery(chainId: number, symbol: string) {
  const validChain = toChainId(chainId);
  const isHedron = symbol === "HDRN";
  const isIcosa = symbol === "ICSA";
  const enabled = validChain !== undefined && (isHedron || isIcosa);
  const hdrnAddress =
    validChain !== undefined && isHedron
      ? tokenAddress(validChain, "HDRN")
      : undefined;
  const icsaAddress =
    validChain !== undefined && isIcosa
      ? tokenAddress(validChain, "ICSA")
      : undefined;
  const { data, isError, refetch } = useReadContracts({
    allowFailure: false,
    contracts: icsaAddress
      ? ([
          {
            address: icsaAddress,
            abi: erc20Abi,
            chainId: validChain,
            functionName: "totalSupply",
          },
          {
            address: icsaAddress,
            abi: stakeAbis.icosa,
            chainId: validChain,
            functionName: "icsaStakedSupply",
          },
        ] as const)
      : hdrnAddress
        ? ([
            {
              address: hdrnAddress,
              abi: erc20Abi,
              chainId: validChain,
              functionName: "totalSupply",
            },
          ] as const)
        : undefined,
    query: {
      enabled,
      staleTime: MINUTE_MS,
      refetchOnWindowFocus: true,
    },
  });
  const total = data
    ? (data as readonly bigint[]).reduce((sum, part) => sum + part, 0n)
    : undefined;
  return { data: total, isError, refetch };
}

/** All there is of HDRN or ICSA on a chain, which decides how long Icosa locks a stake. */
export function useSupply(chainId: number, symbol: string): bigint | undefined {
  return useSupplyQuery(chainId, symbol).data;
}
