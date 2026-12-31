import { queryOptions, useQueries } from "@tanstack/react-query";
import { type Address, getAddress } from "viem";
import { type Config, useConfig } from "wagmi";
import { demoSnapshot, isDemo } from "./demo";
import type { SavedWallet } from "./saved-wallets";
import { type PortfolioChain, portfolioChains, readSnapshot } from "./snapshot";
import { priceTokens } from "./valuation";

const REFRESH_MS = 60_000;

const snapshotQuery = (
  config: Config,
  chain: PortfolioChain,
  account: Address,
) =>
  queryOptions({
    queryKey: ["portfolio", chain.id, account],
    queryFn: () =>
      isDemo(account)
        ? demoSnapshot(chain.id)
        : readSnapshot(config, chain, account),
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
  });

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
  const reads = accounts.flatMap((account) =>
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

/** The dollar price of ETH or PLS. */
export function useNativePrice(account: Address, symbol: string | undefined) {
  const query = useSnapshots([account]).find(
    ({ chain }) => chain?.symbol === symbol,
  )?.query;
  const price =
    query?.data && priceTokens(query.data).get(query.data.native.wrapped);
  return { price, isPending: query?.isPending ?? false };
}
