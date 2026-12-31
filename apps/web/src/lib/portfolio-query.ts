import {
  queryOptions,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import { type Address, getAddress } from "viem";
import { type Config, useConfig } from "wagmi";
import type { SavedWallet } from "./saved-wallets";
import { type PortfolioChain, portfolioChains, readSnapshot } from "./snapshot";
import { type ChainSnapshot, priceBySymbol } from "./valuation";

const REFRESH_MS = 60_000;

export const snapshotQuery = (
  config: Config,
  chain: PortfolioChain,
  account: Address,
) => {
  const normalized = getAddress(account);
  return queryOptions({
    queryKey: ["portfolio", chain.id, normalized],
    queryFn: () => readSnapshot(config, chain, normalized),
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
  });
};

/** The wallets the portfolio adds up. One that is both connected and saved counts once. */
export function portfolioAccounts(
  connected: Address | undefined,
  saved: SavedWallet[],
): Address[] {
  const addresses = saved.map(({ address }) => address);
  if (connected) addresses.unshift(connected);
  return [...new Set(addresses.map((address) => getAddress(address)))];
}

/** Every account on every chain. Each is its own query, so adding a wallet loads only that one. */
export function useSnapshots(accounts: Address[]) {
  const config = useConfig();
  const normalized = [
    ...new Set(accounts.map((address) => getAddress(address))),
  ];
  const reads = normalized.flatMap((account) =>
    portfolioChains.map((chain) => ({ account, chain })),
  );
  const queries = useQueries({
    queries: reads.map(({ account, chain }) =>
      snapshotQuery(config, chain, account),
    ),
  });
  return queries.map((query, index) => ({
    query,
    chain: reads[index]?.chain,
    account: reads[index]?.account,
  }));
}

/** The dollar price of ETH or PLS, using the freshest cached snapshot on that chain. */
export function useNativePrice(account: Address, symbol: string | undefined) {
  const queryClient = useQueryClient();
  const match = useSnapshots([account]).find(
    ({ chain }) => chain?.symbol === symbol,
  );
  const chain = match?.chain;
  const query = match?.query;
  const cached = chain
    ? queryClient
        .getQueriesData<ChainSnapshot>({ queryKey: ["portfolio", chain.id] })
        .flatMap(([, data]) => (data ? [data] : []))
    : [];
  const snapshots = query?.data ? [query.data, ...cached] : cached;
  const price =
    chain && symbol && snapshots.length > 0
      ? priceBySymbol(snapshots)(chain.id, symbol)
      : undefined;
  return { price, isPending: query?.isPending ?? false };
}
