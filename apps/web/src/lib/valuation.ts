import { type Contract, contracts, tokenList } from "@heartican/contracts";
import { formatUnits } from "viem";

/** What a pool says about its price: Uniswap V3's square root price, or the reserves of a V2 pair. */
export type PoolState =
  { sqrtPriceX96: bigint } | { reserves: [bigint, bigint] };

/** Token balances and pool states by lowercase address, all read at one block. */
export interface ChainSnapshot {
  chainId: number;
  native: { symbol: string; wrapped: string; balance: bigint };
  balances: ReadonlyMap<string, bigint>;
  pools: ReadonlyMap<string, PoolState>;
}

/** An amount of one token on one chain, in whole tokens. */
export interface ChainAmount {
  chainId: number;
  amount: number;
  /** Missing when there is no price. */
  usd?: number;
}

export interface Holding {
  symbol: string;
  usd: number;
  /** Whole tokens, added up across chains. */
  amount: number;
  /** The same total by chain. A token's price can differ between them. */
  chains: ChainAmount[];
}

export interface Valuation {
  /** Largest first. A symbol held on both chains counts once. */
  holdings: Holding[];
  total: number;
  /** Tokens held that no pool in the index can price. One chain's version can have a price when the other's has none. */
  unpriced: { symbol: string; chainId: number; amount: number }[];
}

const decimals = new Map(
  tokenList.tokens.map((token) => [
    `${token.chainId}_${token.address}`,
    token.decimals,
  ]),
);

/** token1 per token0, in whole tokens. */
function poolPrice(
  state: PoolState,
  decimals0: number,
  decimals1: number,
): number {
  if ("sqrtPriceX96" in state) {
    const root = Number(state.sqrtPriceX96) / 2 ** 96;
    return root * root * 10 ** (decimals0 - decimals1);
  }
  const reserve0 = Number(formatUnits(state.reserves[0], decimals0));
  const reserve1 = Number(formatUnits(state.reserves[1], decimals1));
  return reserve0 > 0 ? reserve1 / reserve0 : 0;
}

export const poolsOn = (chainId: number): Contract[] =>
  contracts.filter((c) => c.chainId === chainId && c.type === "pool");

export const tokensOn = (chainId: number) =>
  tokenList.tokens.filter((token) => token.chainId === chainId);

/** Counts stablecoins as $1, then follows the pools outward from them to price everything else. */
export function priceTokens({
  chainId,
  pools,
}: Pick<ChainSnapshot, "chainId" | "pools">): Map<string, number> {
  const prices = new Map<string, number>();
  for (const token of tokensOn(chainId)) {
    if (token.tags.includes("stablecoin")) prices.set(token.address, 1);
  }
  for (let found = true; found; ) {
    found = false;
    for (const pool of poolsOn(chainId)) {
      const state = pools.get(pool.address);
      if (!state || !pool.tokens) continue;
      const [token0, token1] = pool.tokens;
      const price = poolPrice(
        state,
        decimals.get(`${chainId}_${token0}`) ?? 18,
        decimals.get(`${chainId}_${token1}`) ?? 18,
      );
      if (!Number.isFinite(price) || price <= 0) continue;
      const usd0 = prices.get(token0);
      const usd1 = prices.get(token1);
      if (usd0 === undefined && usd1 !== undefined) {
        prices.set(token0, usd1 * price);
        found = true;
      } else if (usd1 === undefined && usd0 !== undefined) {
        prices.set(token1, usd0 / price);
        found = true;
      }
    }
  }
  return prices;
}

export function valuePortfolio(snapshots: ChainSnapshot[]): Valuation {
  const bySymbol = new Map<string, Holding>();
  const unpriced = new Map<string, Valuation["unpriced"][number]>();
  for (const snapshot of snapshots) {
    const { chainId, native, balances } = snapshot;
    const prices = priceTokens(snapshot);
    const add = (
      symbol: string,
      balance: bigint,
      units: number,
      price: number | undefined,
    ) => {
      if (balance === 0n) return;
      const amount = Number(formatUnits(balance, units));
      if (price === undefined) {
        const key = `${chainId}_${symbol}`;
        const held = unpriced.get(key)?.amount ?? 0;
        unpriced.set(key, { symbol, chainId, amount: held + amount });
        return;
      }
      const usd = amount * price;
      const held = bySymbol.get(symbol) ?? {
        symbol,
        usd: 0,
        amount: 0,
        chains: [],
      };
      const here = held.chains.find((chain) => chain.chainId === chainId);
      bySymbol.set(symbol, {
        symbol,
        usd: held.usd + usd,
        amount: held.amount + amount,
        chains: [
          ...held.chains.filter((chain) => chain !== here),
          {
            chainId,
            amount: (here?.amount ?? 0) + amount,
            usd: (here?.usd ?? 0) + usd,
          },
        ],
      });
    };
    add(native.symbol, native.balance, 18, prices.get(native.wrapped));
    for (const token of tokensOn(chainId)) {
      add(
        token.symbol,
        balances.get(token.address) ?? 0n,
        token.decimals,
        prices.get(token.address),
      );
    }
  }
  const holdings = [...bySymbol.values()].sort((a, b) => b.usd - a.usd);
  return {
    holdings,
    total: holdings.reduce((sum, { usd }) => sum + usd, 0),
    unpriced: [...unpriced.values()],
  };
}

export interface Slice extends Omit<Holding, "amount" | "chains"> {
  share: number;
  /** Missing for "Other", whose tokens cannot be added up. */
  amount?: number;
  /** The holdings inside "Other". */
  includes?: Holding[];
}

/** The largest holdings, then everything else as "Other", which is listed even when it is empty. */
export function toSlices({ holdings, total }: Valuation, largest = 6): Slice[] {
  if (total <= 0) return [];
  const slices: Slice[] = holdings
    .slice(0, largest)
    .map((holding) => ({ ...holding, share: holding.usd / total }));
  const includes = holdings.slice(largest);
  const usd = includes.reduce((sum, holding) => sum + holding.usd, 0);
  return [...slices, { symbol: "Other", usd, share: usd / total, includes }];
}
