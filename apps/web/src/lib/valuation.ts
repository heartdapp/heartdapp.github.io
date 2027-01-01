import { type Contract, contracts, tokenList } from "@heartdapp/contracts";
import { type Address, formatUnits } from "viem";

/** What a pool says about its price: Uniswap V3's square root price (and active liquidity), or the reserves of a V2 pair. */
export type PoolState =
  { sqrtPriceX96: bigint; liquidity?: bigint } | { reserves: [bigint, bigint] };

/** Token balances and pool states by lowercase address, all read at one block. */
export interface ChainSnapshot {
  chainId: number;
  native: { symbol: string; wrapped: string; balance: bigint };
  balances: ReadonlyMap<string, bigint>;
  pools: ReadonlyMap<string, PoolState>;
  /** When this snapshot was read (ms since epoch), used to prefer fresher prices across wallets. */
  updatedAt?: number;
}

/** An amount of one token on one chain, in whole tokens. */
export interface ChainAmount {
  chainId: number;
  /** The token itself, which can be a copy the bridge made of the asset it counts as. */
  symbol: string;
  amount: number;
  /** Missing when there is no price. */
  usd?: number;
}

/** What stakes add to a token's balance on one chain. */
export interface StakedAmount {
  symbol: string;
  chainId: number;
  amount: number;
}

/** What a token costs on a chain, or nothing when it has no price there. */
export type PriceOf = (chainId: number, symbol: string) => number | undefined;

export interface Holding {
  symbol: string;
  /** Set when these are stakes of the token, which are an asset apart from the token itself. */
  staked?: boolean;
  /** What it is worth on the chains where it has a price. Missing when none has one. */
  usd?: number;
  /** Whole tokens, added up across chains. */
  amount: number;
  /** The same total by token and chain. The price can differ between them, or be missing on one. */
  chains: ChainAmount[];
}

/** What one wallet has of an asset. */
export interface WalletPart {
  account: Address;
  held: Holding;
}

export interface Valuation {
  /** One for each asset, with its copies on every chain. Largest value first, then those without a price. */
  holdings: Holding[];
  total: number;
}

const decimals = new Map(
  tokenList.tokens.map((token) => [
    `${token.chainId}_${token.address.toLowerCase()}`,
    token.decimals,
  ]),
);

/** Minimum raw V2 reserve on each side (matching Uniswap V2's MINIMUM_LIQUIDITY) to ignore dust pools. */
const MIN_V2_RESERVE = 1_000n;

/** token1 per token0, in whole tokens. */
function poolPrice(
  state: PoolState,
  decimals0: number,
  decimals1: number,
): number {
  if ("sqrtPriceX96" in state) {
    if (state.sqrtPriceX96 <= 0n) return 0;
    if (state.liquidity !== undefined && state.liquidity <= 0n) return 0;
    const root = Number(state.sqrtPriceX96) / 2 ** 96;
    return root * root * 10 ** (decimals0 - decimals1);
  }
  if (
    state.reserves[0] < MIN_V2_RESERVE ||
    state.reserves[1] < MIN_V2_RESERVE
  ) {
    return 0;
  }
  const reserve0 = Number(formatUnits(state.reserves[0], decimals0));
  const reserve1 = Number(formatUnits(state.reserves[1], decimals1));
  return reserve0 > 0 ? reserve1 / reserve0 : 0;
}

const poolsByChain = new Map<number, Contract[]>();
/** The pools that set the prices. Swaps go through more of them. */
export const poolsOn = (chainId: number): Contract[] => {
  let cached = poolsByChain.get(chainId);
  if (!cached) {
    cached = contracts.filter(
      (c) => c.chainId === chainId && c.type === "pool" && !c.swapOnly,
    );
    poolsByChain.set(chainId, cached);
  }
  return cached;
};

const tokensByChain = new Map<number, (typeof tokenList.tokens)[number][]>();
export const tokensOn = (chainId: number) => {
  let cached = tokensByChain.get(chainId);
  if (!cached) {
    cached = tokenList.tokens.filter((token) => token.chainId === chainId);
    tokensByChain.set(chainId, cached);
  }
  return cached;
};

const bridgedTokens = new Set(
  tokenList.tokens.flatMap(({ chainId, symbol, tags }) =>
    tags.includes("bridged") ? [`${chainId}_${symbol}`] : [],
  ),
);

/**
 * Whether a token on a chain is a bridged copy — both `e`/`p`-prefixed copies and unprefixed copies
 * (such as Ethereum WPLS/PLSX/INC and PulseChain DAI/USDC/WETH).
 */
export const isBridged = (chainId: number, symbol: string): boolean =>
  bridgedTokens.has(`${chainId}_${symbol}`);

// The other chain has a token of its own by these names, so the list calls the bridge's copies "e…" or "p…".
const originals = new Map(
  tokenList.tokens.flatMap(({ symbol, tags }) => {
    const original = symbol.replace(/^[ep](?=[A-Z])/, "");
    return tags.includes("bridged") && original !== symbol
      ? [[symbol, original] as const]
      : [];
  }),
);
/** What a token counts as. A copy the bridge made is the same asset, though its price is its own. */
export const assetOf = (symbol: string) => originals.get(symbol) ?? symbol;

/** Counts stablecoins as $1, then follows the pools outward from them to price everything else. */
export function priceTokens({
  chainId,
  pools,
}: Pick<ChainSnapshot, "chainId" | "pools">): Map<string, number> {
  const prices = new Map<string, number>();
  for (const token of tokensOn(chainId)) {
    if (token.tags.includes("stablecoin")) prices.set(token.address, 1);
  }
  const chainPools = poolsOn(chainId);
  for (let found = true; found; ) {
    found = false;
    for (const pool of chainPools) {
      if (!pool.tokens) continue;
      const [token0, token1] = pool.tokens;
      const usd0 = prices.get(token0);
      const usd1 = prices.get(token1);
      if ((usd0 === undefined) === (usd1 === undefined)) continue;
      const state =
        pools.get(pool.address) ?? pools.get(pool.address.toLowerCase());
      if (!state) continue;
      const decimals0 = decimals.get(`${chainId}_${token0.toLowerCase()}`);
      const decimals1 = decimals.get(`${chainId}_${token1.toLowerCase()}`);
      if (decimals0 === undefined || decimals1 === undefined) continue;
      const price = poolPrice(state, decimals0, decimals1);
      if (!Number.isFinite(price) || price <= 0) continue;
      if (usd0 === undefined && usd1 !== undefined) {
        const derived = usd1 * price;
        if (Number.isFinite(derived) && derived > 0) {
          prices.set(token0, derived);
          found = true;
        }
      } else if (usd1 === undefined && usd0 !== undefined) {
        const derived = usd0 / price;
        if (Number.isFinite(derived) && derived > 0) {
          prices.set(token1, derived);
          found = true;
        }
      }
    }
  }
  return prices;
}

/** What tokens trade for. Prefers the freshest snapshot per chain (and earlier snapshots on tie). */
export function priceBySymbol(snapshots: ChainSnapshot[]): PriceOf {
  const prices = new Map<string, number>();
  const chains = new Map<number, ChainSnapshot>();
  for (const one of snapshots) {
    const current = chains.get(one.chainId);
    if (!current) {
      chains.set(one.chainId, one);
      continue;
    }
    // Never let a newer partial-failure snapshot with empty pools wipe valid chain prices.
    if (one.pools.size === 0 && current.pools.size > 0) continue;
    if (one.pools.size > 0 && current.pools.size === 0) {
      chains.set(one.chainId, one);
      continue;
    }
    const nextAt = one.updatedAt ?? -1;
    const currentAt = current.updatedAt ?? -1;
    if (nextAt > currentAt) chains.set(one.chainId, one);
  }
  for (const [chainId, snapshot] of chains) {
    const byAddress = priceTokens(snapshot);
    const { native } = snapshot;
    for (const { symbol, address } of [
      { symbol: native.symbol, address: native.wrapped },
      ...tokensOn(chainId),
    ]) {
      const price = byAddress.get(address);
      if (price !== undefined) prices.set(`${chainId}_${symbol}`, price);
    }
  }
  return (chainId: number, symbol: string) =>
    prices.get(`${chainId}_${symbol}`);
}

/** Largest value first, then those without a price. */
export const byValue = (a: Holding, b: Holding) =>
  (b.usd ?? -1) - (a.usd ?? -1);

/**
 * What the wallets hold of each asset, with what they have staked when that is given. Every token in it is
 * valued at its own price.
 */
export function valuePortfolio(
  snapshots: ChainSnapshot[],
  staked: StakedAmount[] = [],
  priceOf: PriceOf = priceBySymbol(snapshots),
): Valuation {
  const bySymbol = new Map<string, Holding>();
  const add = ({ symbol, chainId, amount }: StakedAmount) => {
    if (!Number.isFinite(amount) || amount <= 0) return;
    const asset = assetOf(symbol);
    const held = bySymbol.get(asset) ?? {
      symbol: asset,
      amount: 0,
      chains: [],
    };
    bySymbol.set(asset, held);
    let here = held.chains.find(
      (chain) => chain.chainId === chainId && chain.symbol === symbol,
    );
    if (!here) {
      here = { chainId, symbol, amount: 0 };
      held.chains.push(here);
    }
    const price = priceOf(chainId, symbol);
    const validPrice =
      price !== undefined && Number.isFinite(price) && price > 0
        ? price
        : undefined;
    for (const total of [held, here]) {
      total.amount = Math.max(0, total.amount + amount);
      if (validPrice !== undefined)
        total.usd = Math.max(0, (total.usd ?? 0) + amount * validPrice);
    }
  };
  for (const { chainId, native, balances } of snapshots) {
    const hold = (symbol: string, balance: bigint, units: number) => {
      if (balance <= 0n) return;
      add({ symbol, chainId, amount: Number(formatUnits(balance, units)) });
    };
    hold(native.symbol, native.balance, 18);
    for (const { symbol, address, decimals: units } of tokensOn(chainId))
      hold(symbol, balances.get(address) ?? 0n, units);
  }
  staked.forEach(add);
  const holdings = [...bySymbol.values()]
    .map((held) => ({
      ...held,
      amount: Math.max(0, held.amount),
      usd: held.usd === undefined ? undefined : Math.max(0, held.usd),
      chains: held.chains
        .filter((chain) => chain.amount > 0)
        .map((chain) => ({
          ...chain,
          amount: Math.max(0, chain.amount),
          usd: chain.usd === undefined ? undefined : Math.max(0, chain.usd),
        })),
    }))
    .filter((held) => held.amount > 0 && held.chains.length > 0)
    .sort(byValue);
  return {
    holdings,
    total: Math.max(
      0,
      holdings.reduce((sum, { usd = 0 }) => sum + usd, 0),
    ),
  };
}

/** A holding with a price on at least one chain. */
export type PricedHolding = Holding & { usd: number };

export interface Slice extends Omit<PricedHolding, "amount" | "chains"> {
  share: number;
  /** Missing for "Other", whose tokens cannot be added up. */
  amount?: number;
  /** The holdings inside "Other". */
  includes?: PricedHolding[];
}

/** The largest holdings, then everything else as "Other", which is listed even when it is empty. */
export function toSlices({ holdings, total }: Valuation, largest = 5): Slice[] {
  if (total <= 0) return [];
  const priced = holdings.filter(
    (holding): holding is PricedHolding => holding.usd !== undefined,
  );
  const slices: Slice[] = priced
    .slice(0, largest)
    .map((holding) => ({ ...holding, share: holding.usd / total }));
  const includes = priced.slice(largest);
  const usd = includes.reduce((sum, holding) => sum + holding.usd, 0);
  return [...slices, { symbol: "Other", usd, share: usd / total, includes }];
}
