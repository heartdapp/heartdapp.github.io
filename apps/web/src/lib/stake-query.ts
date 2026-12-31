import { queryOptions, useQueries } from "@tanstack/react-query";
import type { Address } from "viem";
import { type Config, useConfig } from "wagmi";
import { portfolioChains } from "./snapshot";
import { readChainStaking, readStakes } from "./stake-reads";
import {
  type AccountStakes,
  bySoonest,
  hasStakes,
  POOLS,
  STAKING_SYMBOLS,
  type Stake,
  stakedAmounts,
  stakesOf,
} from "./stakes";
import { type ChainSnapshot, type Holding, tokensOn } from "./valuation";

const MINUTE_MS = 60_000;

const stakesQuery = (config: Config, chainId: number, account: Address) =>
  queryOptions({
    queryKey: ["stakes", chainId, account],
    queryFn: () => readStakes(config, chainId, account),
    staleTime: MINUTE_MS,
    refetchInterval: 5 * MINUTE_MS,
    refetchOnWindowFocus: true,
  });

// HEX pays once a day, so this rarely changes.
const chainStakingQuery = (config: Config, chainId: number) =>
  queryOptions({
    queryKey: ["staking", chainId],
    queryFn: () => readChainStaking(config, chainId),
    staleTime: 10 * MINUTE_MS,
    refetchInterval: 30 * MINUTE_MS,
  });

/** Each wallet on each chain is its own query, like its balances. */
function useAccountStakes(accounts: Address[]) {
  const config = useConfig();
  const reads = accounts.flatMap((account) =>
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

/** What the wallets' stakes add to their balances, and the reads it comes from. */
export function useStakedAmounts(
  accounts: Address[],
  snapshots: ChainSnapshot[],
) {
  const reads = useAccountStakes(accounts);
  const onChain = (id: number) =>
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
  const chains = useChainStaking((id) => staked(id) || holdsPool(id)).filter(
    ({ chainId }) => chainId !== undefined && staked(chainId),
  );
  return {
    amounts: chains
      .flatMap(({ query }) => query.data ?? [])
      // Without the chain's pools, its stakes would look like they have no price.
      .filter((chain) => snapshots.some((one) => one.chainId === chain.chainId))
      .flatMap((chain) => stakedAmounts(onChain(chain.chainId), chain)),
    reads: [...reads, ...chains],
  };
}

export interface AssetStakes {
  stakes: Stake[];
  loading: boolean;
  /** Chains whose stakes couldn't be read, so they never look like having none. */
  failed: string[];
  retry: () => void;
}

/** One asset's stakes in every wallet, or nothing when it can't be staked. */
export function useAssetStakes(
  { symbol, chains: held }: Holding,
  accounts: Address[],
): AssetStakes | undefined {
  const balanceOn = (id: number) =>
    held.find(({ chainId }) => chainId === id)?.amount ?? 0;
  const reads = useAccountStakes(accounts);
  const onChain = (chainId: number): AccountStakes[] =>
    reads.flatMap(({ query, chainId: id }) =>
      id === chainId ? (query.data ?? []) : [],
    );
  const needed = (chainId: number) =>
    (POOLS.includes(symbol) && balanceOn(chainId) > 0) ||
    onChain(chainId).some(hasStakes);
  const chains = useChainStaking(needed).filter(
    ({ chainId }) => chainId !== undefined && needed(chainId),
  );

  if (!STAKING_SYMBOLS.has(symbol)) return;
  const all = [...reads, ...chains];
  const failed = portfolioChains.filter(({ id }) =>
    all.some(
      ({ query, chainId }) => chainId === id && query.isError && !query.data,
    ),
  );
  return {
    stakes: chains
      .flatMap(({ query, chainId = 0 }) =>
        query.data
          ? stakesOf(symbol, onChain(chainId), query.data, balanceOn(chainId))
          : [],
      )
      .sort(bySoonest),
    loading: all.some(({ query }) => query.isPending),
    failed: failed.map(({ name }) => name),
    retry: () => {
      for (const { query } of all) if (query.isError) query.refetch();
    },
  };
}
