import { contracts } from "@heartdapp/contracts";
import {
  type Config,
  getBlock,
  getBlockNumber,
  multicall,
  simulateContract,
} from "@wagmi/core";
import {
  type Address,
  BaseError,
  type ContractFunctionParameters,
  ContractFunctionRevertedError,
  encodeFunctionData,
  type Hash,
  type Hex,
  parseAbi,
  zeroAddress,
} from "viem";
import { type AllowStep, allow } from "./allowance";
import { isSlippage } from "./slippage";
import { pairAbi, portfolioChains, v3Abi } from "./snapshot";
import type { ChainId, TokenBalance } from "./transfer";
import { checkActiveAccount, switchTo, writeContract } from "./wallet";

/*
 * Swaps on one chain, made directly on its exchanges: Uniswap on Ethereum, PulseX and 9mm on PulseChain. The
 * price comes from the pools in packages/contracts, so no other server is asked for one. A swap is one call to
 * the exchange's own router, however many pools it goes through.
 */

/** Maximum allowed price impact before a swap is refused as a mistake. */
export const TOO_MUCH = 0.5;

/** Only the functions used here. tests/abis.test.ts compares them with the contracts. */
export const swapAbis = {
  router: parseAbi([
    "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[])",
    "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
    "function sweepToken(address token, uint256 amountMinimum, address recipient) payable",
    "function refundETH() payable",
  ]),
  v3Router: parseAbi([
    "struct ExactInputParams { bytes path; address recipient; uint256 amountIn; uint256 amountOutMinimum; }",
    "function exactInput(ExactInputParams params) payable returns (uint256 amountOut)",
  ]),
  uniswapRouter: parseAbi([
    "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to) payable returns (uint256 amountOut)",
  ]),
  pulseXRouter: parseAbi([
    "function swapExactTokensForTokensV1(uint256 amountIn, uint256 amountOutMin, address[] path, address to) payable returns (uint256 amountOut)",
    "function swapExactTokensForTokensV2(uint256 amountIn, uint256 amountOutMin, address[] path, address to) payable returns (uint256 amountOut)",
  ]),
  quoter: parseAbi([
    "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256, uint160[], uint32[], uint256)",
  ]),
  v3Pool: parseAbi(["function liquidity() view returns (uint128)"]),
};

export interface Exchange {
  /** Its pools' names in packages/contracts start with this. */
  name: "Uniswap" | "PulseX" | "9mm";
  chainId: ChainId;
  router: Address;
  /** Works out what V3 pools pay, which takes more than their price. */
  quoter?: Address;
  /** Whether the quoter supports mixed V2+V3 paths using `V2_IN_PATH`. */
  mixedQuoter?: boolean;
  /** Which router ABI encodes V1/V2 hops on this exchange. */
  v2Style: "uniswap" | "pulsex";
  /** What its V2 pools keep of each swap, in millionths. V3 pools each have a fee of their own. */
  pairFee: number;
}

export const EXCHANGES: Exchange[] = [
  {
    name: "Uniswap",
    chainId: 1,
    router: "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45",
    quoter: "0x84e44095eebfec7793cd7d5b57b7e401d7f1ca2e",
    mixedQuoter: true,
    v2Style: "uniswap",
    pairFee: 3_000,
  },
  {
    name: "PulseX",
    chainId: 369,
    router: "0xda9aba4eacf54e0273f56dffee6b8f1e20b23bba",
    v2Style: "pulsex",
    pairFee: 2_900,
  },
  {
    name: "9mm",
    chainId: 369,
    router: "0xa9444246d80d6e3496c9242395213b4f22226a59",
    quoter: "0x500260dd7c27ece20b89ea0808d05a13cf867279",
    mixedQuoter: false,
    v2Style: "uniswap",
    pairFee: 0,
  },
];

export interface SwapPool {
  address: Address;
  version: "V1" | "V2" | "V3";
  tokens: [Address, Address];
  /** In millionths. */
  fee: number;
}

const isPoolVersion = (
  value: string | undefined,
): value is SwapPool["version"] =>
  value === "V1" || value === "V2" || value === "V3";

/** The pools of an exchange. */
export const poolsOf = ({ name, chainId, pairFee }: Exchange): SwapPool[] =>
  contracts.flatMap((contract) => {
    const { address, tokens, fee = pairFee } = contract;
    if (contract.chainId !== chainId || contract.type !== "pool" || !tokens)
      return [];
    const [exchange, version] = contract.name.split(" ");
    if (exchange !== name || !isPoolVersion(version)) return [];
    // V3 pools must declare an explicit fee; V1/V2 pools must not have a V3 fee mismatch.
    if ((version === "V3") !== (contract.fee !== undefined)) return [];
    return [{ address, tokens, fee, version }];
  });

interface PoolEdge {
  pool: SwapPool;
  next: Address;
  nextLower: string;
}

const POOLS = new Map(EXCHANGES.map((one) => [one, poolsOf(one)]));
const ADJACENCY = new Map<Exchange, Map<string, PoolEdge[]>>(
  EXCHANGES.map((exchange) => {
    const adj = new Map<string, PoolEdge[]>();
    const add = (fromLower: string, pool: SwapPool, next: Address) => {
      let edges = adj.get(fromLower);
      if (!edges) {
        edges = [];
        adj.set(fromLower, edges);
      }
      edges.push({ pool, next, nextLower: next.toLowerCase() });
    };
    for (const pool of POOLS.get(exchange) ?? []) {
      const [token0, token1] = pool.tokens;
      add(token0.toLowerCase(), pool, token1);
      add(token1.toLowerCase(), pool, token0);
    }
    return [exchange, adj];
  }),
);
const EXCHANGES_BY_CHAIN = new Map<ChainId, Exchange[]>(
  ([1, 369] as const).map((chainId) => [
    chainId,
    EXCHANGES.filter((exchange) => exchange.chainId === chainId),
  ]),
);
const exchangesOn = (chainId: ChainId) => EXCHANGES_BY_CHAIN.get(chainId) ?? [];

/** One pool on the way from a token to another. */
export interface SwapHop {
  pool: SwapPool;
  from: Address;
  to: Address;
}

/** Enough to reach the dollar from any token. Every pool more is more gas, and another fee. */
const MAX_HOPS = 4;
const MILLION = 1_000_000n;

const across = ({ tokens: [token0, token1] }: SwapPool, from: Address) => {
  const lower = from.toLowerCase();
  if (lower === token0.toLowerCase()) return token1;
  if (lower === token1.toLowerCase()) return token0;
  return undefined;
};

/** The token that pools know something by. ETH and PLS trade as WETH and WPLS. */
const tradedAs = ({
  chainId,
  token,
}: Pick<TokenBalance, "chainId" | "token">) =>
  token ??
  (portfolioChains.find(({ id }) => id === chainId)?.wrapped as Address);

const reached = new Map<string, Set<string>>();
const relevantCache = new Map<
  string,
  { exchange: Exchange; pools: SwapPool[] }[]
>();

/** Every token that one can be swapped for (lowercase), without the token itself. */
function reachableFrom(chainId: ChainId, from: Address): Set<string> {
  const normalized = from.toLowerCase();
  const key = `${chainId} ${normalized}`;
  const known = reached.get(key);
  if (known) return known;
  const all = new Set<string>();
  for (const exchange of exchangesOn(chainId)) {
    const adj = ADJACENCY.get(exchange);
    if (!adj?.has(normalized)) continue;
    const seen = new Set([normalized]);
    let edge: string[] = [normalized];
    for (let hop = 0; hop < MAX_HOPS && edge.length > 0; hop += 1) {
      const nextEdge: string[] = [];
      for (const token of edge) {
        const edges = adj.get(token);
        if (!edges) continue;
        for (const { nextLower } of edges) {
          if (seen.has(nextLower)) continue;
          seen.add(nextLower);
          all.add(nextLower);
          nextEdge.push(nextLower);
        }
      }
      edge = nextEdge;
    }
  }
  reached.set(key, all);
  return all;
}

/** Shortest distances from `start` up to `MAX_HOPS - 1` hops, never passing through `avoid`. */
function distances(
  adj: Map<string, PoolEdge[]>,
  start: string,
  avoid: string,
): Map<string, number> {
  const dist = new Map<string, number>([[start, 0]]);
  let edge: string[] = [start];
  for (let depth = 1; depth < MAX_HOPS && edge.length > 0; depth += 1) {
    const nextEdge: string[] = [];
    for (const token of edge) {
      const edges = adj.get(token);
      if (!edges) continue;
      for (const { nextLower } of edges) {
        if (nextLower === avoid || dist.has(nextLower)) continue;
        dist.set(nextLower, depth);
        nextEdge.push(nextLower);
      }
    }
    edge = nextEdge;
  }
  return dist;
}

/** Only pools that can lie on a simple `<= MAX_HOPS` path between `from` and `to`. */
function relevantFor(
  chainId: ChainId,
  from: Address,
  to: Address,
  exchangeFilter?: Exchange,
): { exchange: Exchange; pools: SwapPool[] }[] {
  const fromLower = from.toLowerCase();
  const toLower = to.toLowerCase();
  const key = `${chainId} ${fromLower} ${toLower} ${exchangeFilter?.name ?? ""}`;
  const known = relevantCache.get(key);
  if (known) return known;
  const exchanges = exchangeFilter
    ? exchangesOn(chainId).filter((one) => one.name === exchangeFilter.name)
    : exchangesOn(chainId);
  const relevant: { exchange: Exchange; pools: SwapPool[] }[] = [];
  for (const exchange of exchanges) {
    const adj = ADJACENCY.get(exchange);
    if (!adj?.has(fromLower) || !adj.has(toLower)) continue;
    const distFrom = distances(adj, fromLower, toLower);
    const distTo = distances(adj, toLower, fromLower);
    const pools: SwapPool[] = [];
    for (const pool of POOLS.get(exchange) ?? []) {
      const u = pool.tokens[0].toLowerCase();
      const v = pool.tokens[1].toLowerCase();
      const dfu = distFrom.get(u);
      const dtv = distTo.get(v);
      const dfv = distFrom.get(v);
      const dtu = distTo.get(u);
      const forward =
        dfu !== undefined && dtv !== undefined && dfu + 1 + dtv <= MAX_HOPS;
      const reverse =
        dfv !== undefined && dtu !== undefined && dfv + 1 + dtu <= MAX_HOPS;
      if (forward || reverse) pools.push(pool);
    }
    if (pools.length > 0) relevant.push({ exchange, pools });
  }
  relevantCache.set(key, relevant);
  return relevant;
}

/** Whether there are pools between two tokens. ETH and WETH are the same to them, so those only wrap. */
export const canSwap = (from: TokenBalance, to: TokenBalance) =>
  from.chainId === to.chainId &&
  reachableFrom(from.chainId, tradedAs(from)).has(tradedAs(to).toLowerCase());

/** Whether a token can be swapped for anything at all. */
export const isTraded = (held: TokenBalance) =>
  reachableFrom(held.chainId, tradedAs(held)).size > 0;

/** What has been chosen in Swap so far. A swap stays on one chain, so what it is for needs no chain. */
export interface SwapDraft {
  from?: Pick<TokenBalance, "chainId" | "symbol">;
  /** A token's symbol. Missing until it is chosen. */
  to?: string;
  /** Optional TWAP split configuration for this swap. */
  twap?: {
    enabled: boolean;
    chunkText: string;
    chunkUnit?: "usd" | "units";
    intervalSeconds: 0 | 60 | 300 | 900 | 3600;
  };
}

/** Finds what was chosen among every token there is. */
export function planSwap(
  tokens: TokenBalance[],
  { from, to }: SwapDraft,
): { from?: TokenBalance; to?: TokenBalance } {
  const find = (chainId?: ChainId, symbol?: string) =>
    tokens.find((one) => one.chainId === chainId && one.symbol === symbol);
  const given = find(from?.chainId, from?.symbol);
  const wanted = find(from?.chainId, to);
  return {
    from: given,
    to: given && wanted && canSwap(given, wanted) ? wanted : undefined,
  };
}

/** What a pool can pay of each token, as far as its price goes. A V3 pool's are worked out from its price. */
export type Reserves = readonly [bigint, bigint];
const Q96 = 2n ** 96n;
export const virtualReserves = (
  sqrtPriceX96: bigint,
  liquidity: bigint,
): Reserves =>
  sqrtPriceX96 === 0n
    ? [0n, 0n]
    : [(liquidity * Q96) / sqrtPriceX96, (liquidity * sqrtPriceX96) / Q96];

/** What a V2 pool pays, to the last digit. For a V3 pool, close to it while the swap is small. */
export function outOf(
  amount: bigint,
  [reserveIn, reserveOut]: Reserves,
  fee: number,
): bigint {
  if (reserveIn === 0n || reserveOut === 0n) return 0n;
  const afterFee = amount * (MILLION - BigInt(fee));
  return (afterFee * reserveOut) / (reserveIn * MILLION + afterFee);
}

export interface SwapRoute {
  exchange: Exchange;
  hops: SwapHop[];
  amountOut: bigint;
}

/** How much less a route may pay for every pool it saves, which is about what a pool costs in gas. */
const PER_HOP = 1_000n;
const worth = ({ amountOut, hops }: SwapRoute) =>
  (amountOut * (PER_HOP - BigInt(hops.length - 1))) / PER_HOP;
const bestFirst = (a: SwapRoute, b: SwapRoute) => {
  const more = worth(b) - worth(a);
  return more > 0n ? 1 : more < 0n ? -1 : 0;
};

const facing = ({ pool, from }: SwapHop, [reserve0, reserve1]: Reserves) =>
  from.toLowerCase() === pool.tokens[0].toLowerCase()
    ? ([reserve0, reserve1] as const)
    : ([reserve1, reserve0] as const);

/** The ways an exchange has between two tokens, best first, going by what its pools hold. */
export function routesOn(
  exchange: Exchange,
  pools: SwapPool[],
  reserves: ReadonlyMap<Address, Reserves>,
  { from, to, amount }: { from: Address; to: Address; amount: bigint },
): SwapRoute[] {
  const fromLower = from.toLowerCase();
  const toLower = to.toLowerCase();
  interface ActiveEdge {
    pool: SwapPool;
    next: Address;
    nextLower: string;
    reserves: Reserves;
  }
  const adj = new Map<string, ActiveEdge[]>();
  const toTarget = new Map<string, ActiveEdge[]>();
  const addEdge = (
    map: Map<string, ActiveEdge[]>,
    key: string,
    edge: ActiveEdge,
  ) => {
    let edges = map.get(key);
    if (!edges) {
      edges = [];
      map.set(key, edges);
    }
    edges.push(edge);
  };
  for (const pool of pools) {
    const known = reserves.get(pool.address);
    if (!known || known[0] === 0n || known[1] === 0n) continue;
    const [token0, token1] = pool.tokens;
    const lower0 = token0.toLowerCase();
    const lower1 = token1.toLowerCase();
    const forward: ActiveEdge = {
      pool,
      next: token1,
      nextLower: lower1,
      reserves: known,
    };
    const reverse: ActiveEdge = {
      pool,
      next: token0,
      nextLower: lower0,
      reserves: [known[1], known[0]],
    };
    addEdge(adj, lower0, forward);
    addEdge(adj, lower1, reverse);
    if (lower1 === toLower) addEdge(toTarget, lower0, forward);
    if (lower0 === toLower) addEdge(toTarget, lower1, reverse);
  }
  if (!adj.has(fromLower) || toTarget.size === 0) return [];

  const scored: { route: SwapRoute; score: bigint }[] = [];
  const visited = new Set<string>([fromLower]);
  const stack: SwapHop[] = [];
  const walk = (token: Address, tokenLower: string, held: bigint) => {
    const isLast = stack.length === MAX_HOPS - 1;
    const edges = isLast ? toTarget.get(tokenLower) : adj.get(tokenLower);
    if (!edges) return;
    for (const { pool, next, nextLower, reserves: pair } of edges) {
      if (visited.has(nextLower)) continue;
      const out = outOf(held, pair, pool.fee);
      if (out === 0n) continue;
      const hop: SwapHop = { pool, from: token, to: next };
      if (nextLower === toLower) {
        const hops = [...stack, hop];
        const score = (out * (PER_HOP - BigInt(hops.length - 1))) / PER_HOP;
        scored.push({ route: { exchange, hops, amountOut: out }, score });
      } else {
        visited.add(nextLower);
        stack.push(hop);
        walk(next, nextLower, out);
        stack.pop();
        visited.delete(nextLower);
      }
    }
  };
  walk(from, fromLower, amount);
  scored.sort((a, b) => {
    const more = b.score - a.score;
    return more > 0n ? 1 : more < 0n ? -1 : 0;
  });
  return scored.map(({ route }) => route);
}

/** Finds fallback candidate routes through initialized V3 pools whose active tick has `liquidity === 0n`. */
function fallbackRoutesOn(
  exchange: Exchange,
  pools: SwapPool[],
  eligible: ReadonlySet<Address>,
  { from, to }: { from: Address; to: Address },
): SwapRoute[] {
  const routes: SwapRoute[] = [];
  const fromLower = from.toLowerCase();
  const toLower = to.toLowerCase();
  const walk = (token: Address, hops: SwapHop[]) => {
    for (const pool of pools) {
      if (!eligible.has(pool.address)) continue;
      if (!exchange.mixedQuoter && pool.version !== "V3") continue;
      const next = across(pool, token);
      const nextLower = next?.toLowerCase();
      const isLast = hops.length === MAX_HOPS - 1;
      if (!next || !nextLower || (isLast && nextLower !== toLower)) continue;
      if (
        nextLower === fromLower ||
        hops.some((hop) => hop.to.toLowerCase() === nextLower)
      )
        continue;
      const path = [...hops, { pool, from: token, to: next }];
      if (nextLower === toLower) {
        if (path.some((hop) => hop.pool.version === "V3")) {
          routes.push({ exchange, hops: path, amountOut: 0n });
        }
      } else {
        walk(next, path);
      }
    }
  };
  walk(from, []);
  return routes.sort((a, b) => a.hops.length - b.hops.length);
}

const routeKey = ({ exchange, hops }: Pick<SwapRoute, "exchange" | "hops">) =>
  `${exchange.name}:${hops.map(({ pool, from, to }) => `${pool.address}:${from}:${to}`).join(">")}`;

/** Selects up to `limit` V3 routes while preventing a single narrow V3 pool from taking every slot. */
function selectDiverseV3Routes(
  routes: SwapRoute[],
  limit: number,
): SwapRoute[] {
  const chosen: SwapRoute[] = [];
  const poolUses = new Map<Address, number>();
  const deferred: SwapRoute[] = [];

  for (const route of routes) {
    if (chosen.length >= limit) break;
    const v3Pools = route.hops
      .filter(({ pool }) => pool.version === "V3")
      .map(({ pool }) => pool.address);
    const crowded = v3Pools.some((addr) => (poolUses.get(addr) ?? 0) >= 2);
    if (crowded) {
      deferred.push(route);
      continue;
    }
    chosen.push(route);
    for (const addr of v3Pools)
      poolUses.set(addr, (poolUses.get(addr) ?? 0) + 1);
  }
  for (const route of deferred) {
    if (chosen.length >= limit) break;
    chosen.push(route);
  }
  return chosen;
}

/** A V2 pool's place in a path for a quoter that knows both kinds. */
const V2_FEE_HEX = "800000";
/** Tokens with the fee of the pool between them, as V3's contracts read a path. */
export function encodePath(hops: SwapHop[]): Hex {
  const [first] = hops;
  if (!first) throw new Error("No pools");
  let encoded = first.from.toLowerCase();
  for (const { pool, to } of hops) {
    const fee =
      pool.version === "V3"
        ? pool.fee.toString(16).padStart(6, "0")
        : V2_FEE_HEX;
    encoded += fee + to.slice(2).toLowerCase();
  }
  return encoded as Hex;
}

/** Where a V3 pool's price ends up once nothing is left in it, in each direction. */
const EMPTY = [
  4_295_128_740n,
  1_461_446_703_485_210_103_287_273_052_203_988_822_378_723_970_341n,
];
/** Whether a pool ran out, by its price after a swap. It would have taken only a part of the amount. */
export const isExhausted = (sqrtPriceX96: bigint) =>
  EMPTY.includes(sqrtPriceX96);

/** What a swap would pay now. */
export interface SwapQuote extends SwapRoute {
  chainId: ChainId;
  from: TokenBalance;
  to: TokenBalance;
  amountIn: bigint;
  /** What the pools' owners keep, as a part of the amount. */
  fee: number;
  /** How much worse than the pools' prices it is because of its size, apart from the fee. */
  impact: number;
}

/** Only the best few by estimate are worked out exactly. */
const QUOTED = 4;

/** What is wanted for what. */
export interface SwapWish {
  from: TokenBalance;
  to: TokenBalance;
  amount: bigint;
}

/** Whether a contract refused, and not that it couldn't be asked. */
export const isRevert = (error: unknown) =>
  error instanceof BaseError &&
  !!error.walk((cause) => cause instanceof ContractFunctionRevertedError);

const PRICE_MOVED_REASONS =
  /too little received|insufficient[_ ]output[_ ]amount|insufficient w(?:eth9|pls)|transaction too old|expired|price slippage|too much requested/i;

/** Whether a revert came from slippage or deadline checks rather than balance/allowance/token restrictions. */
export function isPriceMovedRevert(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false;
  const reverted = error.walk(
    (cause) => cause instanceof ContractFunctionRevertedError,
  );
  if (!(reverted instanceof ContractFunctionRevertedError)) return false;
  const text = [
    reverted.reason,
    reverted.shortMessage,
    reverted.data?.errorName,
    error.shortMessage,
  ]
    .filter(Boolean)
    .join(" ");
  return PRICE_MOVED_REASONS.test(text);
}

/** Finds the best price. Nothing, when the pools can't take that much. */
export async function readSwapQuote(
  config: Config,
  { from, to, amount }: SwapWish,
  options?: { exchange?: Exchange },
): Promise<SwapQuote | undefined> {
  const { chainId } = from;
  if (amount <= 0n || !canSwap(from, to)) return undefined;

  const exchanges = options?.exchange
    ? exchangesOn(chainId).filter((one) => one.name === options.exchange?.name)
    : exchangesOn(chainId);
  const pools = exchanges.flatMap((exchange) => POOLS.get(exchange) ?? []);
  if (pools.length === 0) return undefined;
  const fromToken = tradedAs(from);
  const toToken = tradedAs(to);
  const relevant = relevantFor(chainId, fromToken, toToken, options?.exchange);
  if (relevant.length === 0) return undefined;

  // Pin pool state reads and all isolated V3 quoter calls to the exact same live block.
  const blockNumber = await getBlockNumber(config, { chainId, cacheTime: 0 });
  const states: unknown[] = await multicall(config, {
    chainId,
    blockNumber,
    allowFailure: false,
    batchSize: 0,
    contracts: pools.flatMap(
      ({ address, version }): ContractFunctionParameters[] =>
        version === "V3"
          ? [
              { address, abi: v3Abi, functionName: "slot0" },
              { address, abi: swapAbis.v3Pool, functionName: "liquidity" },
            ]
          : [{ address, abi: pairAbi, functionName: "getReserves" }],
    ),
  });

  const reserves = new Map<Address, Reserves>();
  const sqrtPrices = new Map<Address, bigint>();
  const initializedPools = new Set<Address>();
  let next = 0;
  for (const { address, version } of pools) {
    const state = states[next] as readonly bigint[] | undefined;
    next += 1;
    if (version === "V3") {
      const liquidity = states[next] as bigint | undefined;
      next += 1;
      const sqrtPriceX96 = state?.[0];
      if (sqrtPriceX96 !== undefined && sqrtPriceX96 > 0n) {
        sqrtPrices.set(address, sqrtPriceX96);
        initializedPools.add(address);
        if (liquidity !== undefined && liquidity > 0n) {
          reserves.set(address, virtualReserves(sqrtPriceX96, liquidity));
        }
      }
    } else if (state && state[0] !== undefined && state[1] !== undefined) {
      reserves.set(address, [state[0], state[1]]);
      if (state[0] > 0n && state[1] > 0n) initializedPools.add(address);
    }
  }

  const wish = { from: fromToken, to: toToken, amount };
  const exactV2: SwapRoute[] = [];
  const primaryV3: SwapRoute[] = [];
  const fallbackV3: SwapRoute[] = [];
  const selectedKeys = new Set<string>();

  for (const { exchange, pools: exchangePools } of relevant) {
    const active = routesOn(exchange, exchangePools, reserves, wish);
    // Pure V1/V2 routes have exact `outOf` outputs; keep the best one directly so narrow V3 LPs never starve V2.
    const bestPureV2 = active.find(({ hops }) =>
      hops.every(({ pool }) => pool.version !== "V3"),
    );
    if (bestPureV2) exactV2.push(bestPureV2);

    if (!exchange.quoter) continue;

    const v3Candidates = active.filter(({ hops }) => {
      const hasV3 = hops.some(({ pool }) => pool.version === "V3");
      if (!hasV3) return false;
      return (
        exchange.mixedQuoter || hops.every(({ pool }) => pool.version === "V3")
      );
    });
    const picked = selectDiverseV3Routes(v3Candidates, QUOTED);
    for (const route of picked) {
      selectedKeys.add(routeKey(route));
      primaryV3.push(route);
    }

    // Keep initialized `liquidity === 0n` V3 pools as fallback candidates for the quoter.
    const hasZeroLiquidityV3 = exchangePools.some(
      ({ address, version }) =>
        version === "V3" &&
        initializedPools.has(address) &&
        !reserves.has(address),
    );
    if (hasZeroLiquidityV3) {
      const candidates = fallbackRoutesOn(
        exchange,
        exchangePools,
        initializedPools,
        wish,
      ).filter((route) => !selectedKeys.has(routeKey(route)));
      const freeSlots = Math.max(0, QUOTED - picked.length);
      for (const route of candidates.slice(0, freeSlots)) {
        selectedKeys.add(routeKey(route));
        primaryV3.push(route);
      }
      for (const route of candidates.slice(freeSlots, freeSlots + QUOTED)) {
        fallbackV3.push(route);
      }
    }
  }

  /** Quotes each V3 route in an isolated `eth_call` at the pinned block (never gas-sharing Multicall3). */
  const quoteIsolated = async (
    candidates: SwapRoute[],
  ): Promise<SwapRoute[]> => {
    if (candidates.length === 0) return [];
    const settled = await Promise.all(
      candidates.map(async (route) => {
        try {
          const { result } = await simulateContract(config, {
            chainId,
            blockNumber,
            account: zeroAddress,
            address: route.exchange.quoter as Address,
            abi: swapAbis.quoter,
            functionName: "quoteExactInput",
            args: [encodePath(route.hops), amount],
          });
          return { route, result };
        } catch (error) {
          if (isRevert(error)) return { route, result: undefined };
          throw error;
        }
      }),
    );
    return settled.flatMap(({ route, result }): SwapRoute[] => {
      if (!result) return [];
      const [amountOut, prices] = result;
      return prices.some(isExhausted) || amountOut === 0n
        ? []
        : [{ ...route, amountOut }];
    });
  };

  let quotedV3 = await quoteIsolated(primaryV3);
  if (quotedV3.length === 0 && fallbackV3.length > 0) {
    quotedV3 = await quoteIsolated(fallbackV3);
  }

  const [best] = [...exactV2, ...quotedV3].sort(bestFirst);
  if (!best) return undefined;

  let kept = 1;
  let atPrice = Number(amount);
  for (const hop of best.hops) {
    kept *= 1 - hop.pool.fee / 1e6;
    if (hop.pool.version === "V3") {
      const sqrtPriceX96 = sqrtPrices.get(hop.pool.address);
      if (!sqrtPriceX96 || sqrtPriceX96 === 0n) {
        atPrice = 0;
        break;
      }
      const rawPrice = (Number(sqrtPriceX96) / 2 ** 96) ** 2;
      atPrice *=
        hop.from.toLowerCase() === hop.pool.tokens[0].toLowerCase()
          ? rawPrice
          : 1 / rawPrice;
    } else {
      const [reserveIn, reserveOut] = facing(
        hop,
        reserves.get(hop.pool.address) ?? [0n, 0n],
      );
      atPrice *= Number(reserveOut) / Number(reserveIn);
    }
  }
  const denominator = atPrice * kept;
  const impact =
    Number.isFinite(denominator) && denominator > 0
      ? Math.max(0, 1 - Number(best.amountOut) / denominator)
      : 1;
  return {
    ...best,
    chainId,
    from,
    to,
    amountIn: amount,
    fee: 1 - kept,
    impact,
  };
}

/** The least a swap may pay with a slippage setting, which is a percentage with up to four decimals. */
export function minimumOf(amountOut: bigint, slippage: string): bigint {
  if (!isSlippage(slippage)) throw new Error(`Invalid slippage: ${slippage}`);
  if (amountOut < 0n) throw new Error("Amount must be non-negative");
  const parts = BigInt(Math.round(Number(slippage) * 10_000));
  return (amountOut * (MILLION - parts)) / MILLION;
}

/** What the wallet is asked for. An exchange has to be let in before it can take a token. */
export type SwapStep = AllowStep | "send";

/** The price got worse than the slippage setting allows. */
export class PriceMoved extends Error {}

/** Routers read an amount of zero as all they have. */
const ALL_OF_IT = 0n;
const DEADLINE_SECONDS = 20n * 60n;

/** What the router does, one call for each run of pools of the same version. */
export function swapCalls(
  { exchange, hops, amountIn, from, to }: SwapQuote,
  account: Address,
  minimum: bigint,
): Hex[] {
  const runs: SwapHop[][] = [];
  for (const hop of hops) {
    const run = runs.at(-1);
    if (run?.[0]?.pool.version === hop.pool.version) run.push(hop);
    else runs.push([hop]);
  }
  const { router, v3Router, uniswapRouter, pulseXRouter } = swapAbis;
  const swept = new Set<string>();
  const sweepTokens: Address[] = [];
  const collectSweep = (token: Address) => {
    const lower = token.toLowerCase();
    if (swept.has(lower)) return;
    swept.add(lower);
    sweepTokens.push(token);
  };

  const calls = runs.map((run, index): Hex => {
    const amount = index === 0 ? amountIn : ALL_OF_IT;
    const isLast = index === runs.length - 1;
    const least = isLast ? minimum : 0n;
    // WETH and WPLS stay with the router until it has unwrapped them. It has a short code for itself, which a
    // wallet would show as an address nobody knows.
    const recipient = isLast && to.token ? account : exchange.router;
    const [first] = run;
    if (!first) throw new Error("No pools");
    if (first.pool.version === "V3") {
      // Any intermediate ERC-20 custodied by the router entering a V3 hop could remain unspent on a partial fill.
      if (index > 0) collectSweep(first.from);
      for (let hopIndex = 1; hopIndex < run.length; hopIndex += 1) {
        const hop = run[hopIndex];
        if (hop) collectSweep(hop.from);
      }
      return encodeFunctionData({
        abi: v3Router,
        functionName: "exactInput",
        args: [
          {
            path: encodePath(run),
            recipient,
            amountIn: amount,
            amountOutMinimum: least,
          },
        ],
      });
    }
    const path = [first.from, ...run.map((hop) => hop.to)];
    const args = [amount, least, path, recipient] as const;
    if (exchange.v2Style === "uniswap")
      return encodeFunctionData({
        abi: uniswapRouter,
        functionName: "swapExactTokensForTokens",
        args,
      });
    return encodeFunctionData({
      abi: pulseXRouter,
      functionName:
        first.pool.version === "V1"
          ? "swapExactTokensForTokensV1"
          : "swapExactTokensForTokensV2",
      args,
    });
  });
  if (!to.token)
    calls.push(
      encodeFunctionData({
        abi: router,
        functionName: "unwrapWETH9",
        args: [minimum, account],
      }),
    );
  // Whatever a pool didn't take would stay behind.
  if (!from.token)
    calls.push(encodeFunctionData({ abi: router, functionName: "refundETH" }));
  for (const token of sweepTokens) {
    calls.push(
      encodeFunctionData({
        abi: router,
        functionName: "sweepToken",
        args: [token, 0n, account],
      }),
    );
  }
  return calls;
}

/** Asks the connected wallet to swap, and returns once it has. */
export async function sendSwap(
  config: Config,
  account: Address,
  {
    quote,
    minimum,
    slippage,
    maxImpact,
  }: {
    quote: SwapQuote;
    minimum: bigint;
    slippage?: string;
    maxImpact?: number;
  },
  onStep: (step: SwapStep) => void = () => {},
  signal?: AbortSignal,
): Promise<Hash> {
  if (quote.amountIn <= 0n) throw new Error("Amount must be greater than zero");
  if (minimum <= 0n || minimum > quote.amountOut) {
    throw new Error("Invalid minimum output amount");
  }
  const impactLimit =
    maxImpact ?? (slippage !== undefined ? TOO_MUCH : undefined);
  if (impactLimit !== undefined && quote.impact > impactLimit) {
    throw new Error("Price impact too high");
  }
  signal?.throwIfAborted();

  let activeQuote = quote;
  let activeMinimum = minimum;
  const { chainId, exchange, from, amountIn } = quote;
  const { router } = exchange;
  const approved = from.token
    ? await allow(
        config,
        account,
        { chainId, token: from.token, spender: router, amount: amountIn },
        onStep,
        signal,
      )
    : false;
  signal?.throwIfAborted();

  // After waiting for an approval tx, verify the connected account and re-quote freshness on the same router.
  if (approved) {
    checkActiveAccount(config, account);
    const fresh = await readSwapQuote(
      config,
      { from: quote.from, to: quote.to, amount: quote.amountIn },
      { exchange },
    );
    signal?.throwIfAborted();
    if (!fresh || fresh.amountOut < minimum || fresh.impact > TOO_MUCH) {
      throw new PriceMoved("The price moved");
    }
    if (slippage !== undefined && isSlippage(slippage)) {
      const freshMin = minimumOf(fresh.amountOut, slippage);
      if (freshMin > activeMinimum) activeMinimum = freshMin;
    } else if (fresh.amountOut > quote.amountOut) {
      const tightened = (fresh.amountOut * minimum) / quote.amountOut;
      if (tightened > activeMinimum) activeMinimum = tightened;
    }
    if (activeMinimum > fresh.amountOut) activeMinimum = fresh.amountOut;
    activeQuote = fresh;
  }

  onStep("send");
  // The router goes by the chain's time, and a computer's clock can be wrong.
  const { timestamp } = await getBlock(config, { chainId });
  signal?.throwIfAborted();
  // Run without sending first, so a swap that would fail never reaches the wallet.
  const { request } = await simulateContract(config, {
    account,
    chainId,
    address: router,
    abi: swapAbis.router,
    functionName: "multicall",
    args: [
      timestamp + DEADLINE_SECONDS,
      swapCalls(activeQuote, account, activeMinimum),
    ],
    value: from.token ? 0n : amountIn,
  }).catch((error: unknown) => {
    throw isPriceMovedRevert(error)
      ? new PriceMoved("The price moved", { cause: error })
      : error;
  });
  signal?.throwIfAborted();
  await switchTo(config, chainId, account);
  signal?.throwIfAborted();
  return writeContract(config, request);
}
