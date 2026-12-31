import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { type Address, erc20Abi } from "viem";
import { type Config, useConfig, useReadContracts } from "wagmi";
import { readCommunisMints } from "./communis";
import {
  demoChainStaking,
  demoCommunisMints,
  demoHex,
  demoLoan,
  demoMintable,
  demoStakes,
  demoSupply,
  isDemo,
} from "./demo";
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
import { type ChainAmount, type ChainSnapshot, tokensOn } from "./valuation";

const MINUTE_MS = 60_000;

const stakesQuery = (config: Config, chainId: ChainId, account: Address) =>
  queryOptions({
    queryKey: ["stakes", chainId, account],
    queryFn: () =>
      isDemo(account)
        ? demoStakes(chainId)
        : readStakes(config, chainId, account),
    staleTime: MINUTE_MS,
    refetchInterval: 5 * MINUTE_MS,
    refetchOnWindowFocus: true,
  });

// HEX pays once a day, so this rarely changes.
const chainStakingQuery = (config: Config, chainId: ChainId, demo: boolean) =>
  queryOptions({
    queryKey: ["staking", chainId, demo],
    queryFn: () =>
      demo ? demoChainStaking(chainId) : readChainStaking(config, chainId),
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

function useChainStaking(
  accounts: Address[],
  needed: (chainId: number) => boolean,
) {
  const config = useConfig();
  const queries = useQueries({
    queries: portfolioChains.map(({ id }) => ({
      ...chainStakingQuery(config, id, accounts.some(isDemo)),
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
  const chains = useChainStaking(
    accounts,
    (id) => staked(id) || holdsPool(id),
  ).filter(({ chainId }) => chainId !== undefined && staked(chainId));
  return {
    stakes: chains.flatMap(({ query }) =>
      query.data ? listStakes(onChain(query.data.chainId), query.data) : [],
    ),
    reads: [...reads, ...chains],
  };
}

/** The part of the pools' HEX stakes that a wallet's pool tokens stand for, on each chain. */
export function usePoolShares(
  accounts: Address[],
  symbol: string,
  held: ChainAmount[],
): Stake[] {
  const isPool = POOLS.includes(symbol);
  const amountOn = (id: number) =>
    held.find(({ chainId }) => chainId === id)?.amount ?? 0;
  return useChainStaking(accounts, (id) => isPool && amountOn(id) > 0)
    .flatMap(({ query, chainId }) =>
      isPool && query.data && chainId
        ? (poolShare(symbol, query.data, amountOn(chainId)) ?? [])
        : [],
    )
    .sort(bySoonest);
}

/** A stake the connected wallet can act on, with what its chain's stakes earn. */
export interface OwnStake {
  stake: Stake;
  chain: ChainStaking;
}

/** One wallet's own stakes of a token, the next to end first. */
export function useOwnStakes(
  account: Address | undefined,
  symbol: string,
): OwnStake[] {
  const accounts = account ? [account] : [];
  const reads = useAccountStakes(accounts);
  const onChain = (id: number) =>
    reads.flatMap(({ query, chainId }) =>
      chainId === id ? (query.data ?? []) : [],
    );
  return useChainStaking(accounts, (id) => onChain(id).some(hasStakes))
    .flatMap(({ query: { data: chain } }) =>
      chain
        ? listStakes(onChain(chain.chainId), chain)
            .filter(({ asset }) => asset === symbol)
            .map((stake) => ({ stake, chain }))
        : [],
    )
    .sort((a, b) => bySoonest(a.stake, b.stake));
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
    ...chainStakingQuery(config, chainId, isDemo(account)),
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
            const amount = isDemo(account)
              ? demoMintable(stake)
              : await readMintable(config, account, stake);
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
            ...(isDemo(account)
              ? demoCommunisMints(id, stakes)
              : await readCommunisMints(config, account, id, stakes, communis)),
          ];
        }),
      );
      return new Map(byChain.flat());
    },
  });
}

/** The HDRN that pays off an HSI's loan. Fails when the wallet has less. */
export function useLoan(account: Address, stake: HexKind | undefined) {
  const config = useConfig();
  return useQuery({
    queryKey: ["mintable", "loan", account, stake?.key],
    enabled: !!stake?.isLoaned,
    retry: false,
    queryFn: () => {
      if (!stake) throw new Error("No loan");
      return isDemo(account)
        ? demoLoan(stake)
        : readLoan(config, account, stake);
    },
  });
}

/** What a new HEX stake's shares cost on a chain, and HEX's day there. Each is missing until it is read. */
export function useHexToday(
  account: Address,
  chainId: number,
  enabled: boolean,
) {
  const demo = isDemo(account);
  const hex = { address: HEX, abi: stakeAbis.hex, chainId } as const;
  const { data } = useReadContracts({
    allowFailure: false,
    contracts: [
      { ...hex, functionName: "globalInfo" },
      { ...hex, functionName: "currentDay" },
    ],
    query: { enabled: enabled && !demo },
  });
  if (demo) return demoHex();
  return {
    shareRate: data?.[0][2],
    today: data && Number(data[1]),
  };
}

/** All there is of HDRN or ICSA on a chain, which decides how long Icosa locks a stake. */
export function useSupply(
  account: Address,
  chainId: number,
  symbol: string,
): bigint | undefined {
  const demo = isDemo(account);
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
    query: { enabled: !demo && ["HDRN", "ICSA"].includes(symbol) },
  });
  return demo ? demoSupply(symbol) : data?.[0];
}
