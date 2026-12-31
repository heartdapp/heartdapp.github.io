import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { type Address, erc20Abi } from "viem";
import { type Config, useConfig, useReadContracts } from "wagmi";
import { readCommunisMints } from "./communis";
import { portfolioChains } from "./snapshot";
import {
  type HexKind,
  isFree,
  isHexStake,
  readLoan,
  readMintable,
} from "./stake-actions";
import {
  HEX,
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
} from "./stakes";
import type { ChainId } from "./transfer";
import { type ChainSnapshot, tokensOn, type WalletPart } from "./valuation";

const MINUTE_MS = 60_000;

const stakesQuery = (config: Config, chainId: ChainId, account: Address) =>
  queryOptions({
    queryKey: ["stakes", chainId, account],
    queryFn: () => readStakes(config, chainId, account),
    staleTime: MINUTE_MS,
    refetchInterval: 5 * MINUTE_MS,
    refetchOnWindowFocus: true,
  });

// HEX pays once a day, so this rarely changes.
const chainStakingQuery = (config: Config, chainId: ChainId) =>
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

/** How much HDRN each stake can mint now, by its key. Those with none are left out. */
export function useMintable(account: Address | undefined, own: OwnStake[]) {
  const config = useConfig();
  const ready = own
    .filter(canMint)
    .flatMap(({ stake }) => (isHexStake(stake) ? stake : []));
  return useQuery({
    // An HSI's place in the list can change when another one ends.
    queryKey: [
      "mintable",
      "hedron",
      account,
      ready.map(({ key, raw }) => `${key} ${raw.index}`),
    ],
    enabled: !!account,
    staleTime: MINUTE_MS,
    queryFn: async () => {
      const amounts = new Map<string, number>();
      for (let from = 0; account && from < ready.length; from += MINT_READS)
        await Promise.all(
          ready.slice(from, from + MINT_READS).map(async (stake) => {
            const amount = await readMintable(config, account, stake);
            if (amount > 0) amounts.set(stake.key, amount);
          }),
        );
      return amounts;
    },
  });
}

/** How much COM each HEX stake can mint now, by its key. Those with none are left out. */
export function useCommunisMints(
  account: Address | undefined,
  own: OwnStake[],
) {
  const config = useConfig();
  const native = own.filter(({ stake }) => stake.kind === "hex");
  const reads = useAccountStakes(account ? [account] : []);
  return useQuery({
    queryKey: [
      "mintable",
      "communis",
      account,
      native.map(({ stake }) => stake.key),
    ],
    enabled:
      !!account && reads.every(({ query }) => query.data || query.isError),
    staleTime: MINUTE_MS,
    queryFn: async () => {
      if (!account) return new Map();
      const byChain = await Promise.all(
        reads.map(async ({ query, chainId }) => {
          const stakes = native
            .filter(({ stake }) => stake.chainId === chainId)
            .map(({ stake }) => stake);
          if (!query.data || stakes.length === 0) return [];
          const { chainId: id, communis } = query.data;
          return [
            ...(await readCommunisMints(config, account, id, stakes, communis)),
          ];
        }),
      );
      return new Map(byChain.flat());
    },
  });
}

/** The HDRN that an HSI's loan takes to pay off, or its next payment. Fails when the wallet has less. */
export function useLoan(
  account: Address,
  stake: HexKind | undefined,
  part: "pay" | "repay" = "repay",
) {
  const config = useConfig();
  return useQuery({
    queryKey: ["mintable", "loan", account, stake?.key, part],
    enabled: !!stake?.isLoaned,
    retry: false,
    queryFn: () => {
      if (!stake) throw new Error("No loan");
      return readLoan(config, account, stake, part);
    },
  });
}

/** What a new HEX stake's shares cost on a chain, and HEX's day there. Each is missing until it is read. */
export function useHexToday(chainId: number, enabled: boolean) {
  const hex = { address: HEX, abi: stakeAbis.hex, chainId } as const;
  const { data } = useReadContracts({
    allowFailure: false,
    contracts: [
      { ...hex, functionName: "globalInfo" },
      { ...hex, functionName: "currentDay" },
    ],
    query: { enabled },
  });
  return {
    shareRate: data?.[0][2],
    today: data && Number(data[1]),
  };
}

/** All there is of HDRN or ICSA on a chain, which decides how long Icosa locks a stake. */
export function useSupply(chainId: number, symbol: string): bigint | undefined {
  const { data } = useReadContracts({
    allowFailure: false,
    contracts: [
      {
        address: tokenAddress(symbol),
        abi: erc20Abi,
        chainId,
        functionName: "totalSupply",
      },
    ],
    query: { enabled: ["HDRN", "ICSA"].includes(symbol) },
  });
  return data?.[0];
}
