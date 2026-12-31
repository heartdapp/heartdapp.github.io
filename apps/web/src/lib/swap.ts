import { contracts } from "@heartdapp/contracts";
import {
  type Config,
  getBlock,
  multicall,
  simulateContract,
} from "@wagmi/core";
import {
  type Address,
  BaseError,
  type ContractFunctionParameters,
  ContractFunctionRevertedError,
  encodeFunctionData,
  encodePacked,
  type Hash,
  type Hex,
  parseAbi,
} from "viem";
import { type AllowStep, allow } from "./allowance";
import { pairAbi, portfolioChains, v3Abi } from "./snapshot";
import type { ChainId, TokenBalance } from "./transfer";
import { switchTo, writeContract } from "./wallet";

/*
 * Swaps on one chain, made directly on its exchanges: Uniswap on Ethereum, PulseX and 9mm on PulseChain. The
 * price comes from the pools in packages/contracts, so no other server is asked for one. A swap is one call to
 * the exchange's own router, however many pools it goes through.
 */

/** Only the functions used here. tests/abis.test.ts compares them with the contracts. */
export const swapAbis = {
  router: parseAbi([
    "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[])",
    "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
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

interface Exchange {
  /** Its pools' names in packages/contracts start with this. */
  name: "Uniswap" | "PulseX" | "9mm";
  chainId: ChainId;
  router: Address;
  /** Works out what V3 pools pay, which takes more than their price. */
  quoter?: Address;
  /** What its V2 pools keep of each swap, in millionths. V3 pools each have a fee of their own. */
  pairFee: number;
}

export const EXCHANGES: Exchange[] = [
  {
    name: "Uniswap",
    chainId: 1,
    router: "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45",
    quoter: "0x84e44095eebfec7793cd7d5b57b7e401d7f1ca2e",
    pairFee: 3_000,
  },
  {
    name: "PulseX",
    chainId: 369,
    router: "0xda9aba4eacf54e0273f56dffee6b8f1e20b23bba",
    pairFee: 2_900,
  },
  {
    name: "9mm",
    chainId: 369,
    router: "0xa9444246d80d6e3496c9242395213b4f22226a59",
    quoter: "0x500260dd7c27ece20b89ea0808d05a13cf867279",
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

/** The pools of an exchange. */
export const poolsOf = ({ name, chainId, pairFee }: Exchange): SwapPool[] =>
  contracts.flatMap((contract) => {
    const { address, tokens, fee = pairFee } = contract;
    if (contract.chainId !== chainId || contract.type !== "pool" || !tokens)
      return [];
    const [exchange, version] = contract.name.split(" ");
    return exchange === name
      ? [{ address, tokens, fee, version: version as SwapPool["version"] }]
      : [];
  });

const POOLS = new Map(EXCHANGES.map((one) => [one, poolsOf(one)]));
const exchangesOn = (chainId: ChainId) =>
  EXCHANGES.filter((exchange) => exchange.chainId === chainId);

/** One pool on the way from a token to another. */
export interface SwapHop {
  pool: SwapPool;
  from: Address;
  to: Address;
}

/** Enough to reach the dollar from any token. Every pool more is more gas, and another fee. */
const MAX_HOPS = 4;
const MILLION = 1_000_000n;

const across = ({ tokens: [token0, token1] }: SwapPool, from: Address) =>
  from === token0 ? token1 : from === token1 ? token0 : undefined;

/** The token that pools know something by. ETH and PLS trade as WETH and WPLS. */
const tradedAs = ({
  chainId,
  token,
}: Pick<TokenBalance, "chainId" | "token">) =>
  token ??
  (portfolioChains.find(({ id }) => id === chainId)?.wrapped as Address);

const reached = new Map<string, Set<Address>>();
/** Every token that one can be swapped for, without the token itself. */
function reachableFrom(chainId: ChainId, from: Address): Set<Address> {
  const key = `${chainId} ${from}`;
  const known = reached.get(key);
  if (known) return known;
  const all = new Set<Address>();
  for (const exchange of exchangesOn(chainId)) {
    const seen = new Set([from]);
    let edge = [from];
    for (let hop = 0; hop < MAX_HOPS; hop += 1) {
      edge = edge.flatMap((token) =>
        (POOLS.get(exchange) ?? []).flatMap((pool) => {
          const next = across(pool, token);
          if (!next || seen.has(next)) return [];
          seen.add(next);
          all.add(next);
          return [next];
        }),
      );
    }
  }
  reached.set(key, all);
  return all;
}

/** Whether there are pools between two tokens. ETH and WETH are the same to them, so those only wrap. */
export const canSwap = (from: TokenBalance, to: TokenBalance) =>
  from.chainId === to.chainId &&
  reachableFrom(from.chainId, tradedAs(from)).has(tradedAs(to));

/** Whether a token can be swapped for anything at all. */
export const isTraded = (held: TokenBalance) =>
  reachableFrom(held.chainId, tradedAs(held)).size > 0;

/** What has been chosen in Swap so far. A swap stays on one chain, so what it is for needs no chain. */
export interface SwapDraft {
  from?: Pick<TokenBalance, "chainId" | "symbol">;
  /** A token's symbol. Missing until it is chosen. */
  to?: string;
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
  from === pool.tokens[0]
    ? ([reserve0, reserve1] as const)
    : ([reserve1, reserve0] as const);

/** The ways an exchange has between two tokens, best first, going by what its pools hold. */
export function routesOn(
  exchange: Exchange,
  pools: SwapPool[],
  reserves: ReadonlyMap<Address, Reserves>,
  { from, to, amount }: { from: Address; to: Address; amount: bigint },
): SwapRoute[] {
  const routes: SwapRoute[] = [];
  const walk = (token: Address, held: bigint, hops: SwapHop[]) => {
    for (const pool of pools) {
      const next = across(pool, token);
      const known = reserves.get(pool.address);
      const isLast = hops.length === MAX_HOPS - 1;
      if (!next || !known || (isLast && next !== to)) continue;
      if (next === from || hops.some((hop) => hop.to === next)) continue;
      const hop = { pool, from: token, to: next };
      const out = outOf(held, facing(hop, known), pool.fee);
      if (out === 0n) continue;
      const path = [...hops, hop];
      if (next === to) routes.push({ exchange, hops: path, amountOut: out });
      else walk(next, out, path);
    }
  };
  walk(from, amount, []);
  return routes.sort(bestFirst);
}

/** A V2 pool's place in a path for a quoter that knows both kinds. */
const V2_IN_PATH = 0x800000;
/** Tokens with the fee of the pool between them, as V3's contracts read a path. */
export function encodePath(hops: SwapHop[]): Hex {
  const [first] = hops;
  if (!first) throw new Error("No pools");
  return encodePacked(
    ["address", ...hops.flatMap(() => ["uint24", "address"])],
    [
      first.from,
      ...hops.flatMap(({ pool, to }) => [
        pool.version === "V3" ? pool.fee : V2_IN_PATH,
        to,
      ]),
    ],
  );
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

/** Finds the best price. Nothing, when the pools can't take that much. */
export async function readSwapQuote(
  config: Config,
  { from, to, amount }: SwapWish,
): Promise<SwapQuote | undefined> {
  const { chainId } = from;
  if (!canSwap(from, to)) return undefined;
  const ask = (contracts: ContractFunctionParameters[]) =>
    multicall(config, { chainId, contracts, batchSize: 0 });

  const exchanges = exchangesOn(chainId);
  const pools = exchanges.flatMap((exchange) => POOLS.get(exchange) ?? []);
  const states = await ask(
    pools.flatMap(({ address, version }): ContractFunctionParameters[] =>
      version === "V3"
        ? [
            { address, abi: v3Abi, functionName: "slot0" },
            { address, abi: swapAbis.v3Pool, functionName: "liquidity" },
          ]
        : [{ address, abi: pairAbi, functionName: "getReserves" }],
    ),
  );
  if (states.every(({ status }) => status === "failure"))
    throw new Error("No pool answered");
  const reserves = new Map<Address, Reserves>();
  let next = 0;
  for (const { address, version } of pools) {
    const state = states[next]?.result as [bigint, bigint] | undefined;
    next += 1;
    if (version === "V3") {
      const liquidity = states[next]?.result as bigint | undefined;
      next += 1;
      if (state && liquidity !== undefined)
        reserves.set(address, virtualReserves(state[0], liquidity));
    } else if (state) reserves.set(address, [state[0], state[1]]);
  }

  const wish = { from: tradedAs(from), to: tradedAs(to), amount };
  const routes = exchanges.flatMap((exchange) =>
    routesOn(exchange, POOLS.get(exchange) ?? [], reserves, wish).slice(
      0,
      // Without V3 pools, the estimate is exact.
      exchange.quoter ? QUOTED : 1,
    ),
  );
  const unsure = routes.filter(({ exchange }) => exchange.quoter);
  const quoted = unsure.length
    ? await ask(
        unsure.map(({ exchange, hops }) => ({
          address: exchange.quoter as Address,
          abi: swapAbis.quoter,
          functionName: "quoteExactInput",
          args: [encodePath(hops), amount],
        })),
      )
    : [];
  // A quoter refuses what can't be swapped. Anything else means that it wasn't reached.
  const unanswered = quoted.find(({ error }) => error && !isRevert(error));
  if (unanswered) throw unanswered.error;
  const exact = routes.flatMap((route): SwapRoute[] => {
    if (!route.exchange.quoter) return [route];
    const answer = quoted[unsure.indexOf(route)]?.result as
      | [bigint, bigint[]]
      | undefined;
    if (!answer) return [];
    const [amountOut, prices] = answer;
    return prices.some(isExhausted) || amountOut === 0n
      ? []
      : [{ ...route, amountOut }];
  });

  const [best] = exact.sort(bestFirst);
  if (!best) return undefined;
  let kept = 1;
  let atPrice = Number(amount);
  for (const hop of best.hops) {
    const [reserveIn, reserveOut] = facing(
      hop,
      reserves.get(hop.pool.address) ?? [0n, 0n],
    );
    kept *= 1 - hop.pool.fee / 1e6;
    atPrice *= Number(reserveOut) / Number(reserveIn);
  }
  const impact = 1 - Number(best.amountOut) / (atPrice * kept);
  return {
    ...best,
    chainId,
    from,
    to,
    amountIn: amount,
    fee: 1 - kept,
    impact: Math.max(0, impact),
  };
}

/** The least a swap may pay with a slippage setting, which is a percentage with up to four decimals. */
export function minimumOf(amountOut: bigint, slippage: string): bigint {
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
  const calls = runs.map((run, index): Hex => {
    const amount = index === 0 ? amountIn : ALL_OF_IT;
    const isLast = index === runs.length - 1;
    const least = isLast ? minimum : 0n;
    // WETH and WPLS stay with the router until it has unwrapped them. It has a short code for itself, which a
    // wallet would show as an address nobody knows.
    const recipient = isLast && to.token ? account : exchange.router;
    const [first] = run;
    if (!first) throw new Error("No pools");
    if (first.pool.version === "V3")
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
    const path = [first.from, ...run.map((hop) => hop.to)];
    const args = [amount, least, path, recipient] as const;
    if (from.chainId === 1)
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
  return calls;
}

/** Asks the connected wallet to swap, and returns once it has. */
export async function sendSwap(
  config: Config,
  account: Address,
  { quote, minimum }: { quote: SwapQuote; minimum: bigint },
  onStep: (step: SwapStep) => void = () => {},
): Promise<Hash> {
  const { chainId, exchange, from, amountIn } = quote;
  const { router } = exchange;
  if (from.token)
    await allow(
      config,
      account,
      { chainId, token: from.token, spender: router, amount: amountIn },
      onStep,
    );
  onStep("send");
  // The router goes by the chain's time, and a computer's clock can be wrong.
  const { timestamp } = await getBlock(config, { chainId });
  // Run without sending first, so a swap that would fail never reaches the wallet.
  const { request } = await simulateContract(config, {
    account,
    chainId,
    address: router,
    abi: swapAbis.router,
    functionName: "multicall",
    args: [timestamp + DEADLINE_SECONDS, swapCalls(quote, account, minimum)],
    value: from.token ? 0n : amountIn,
  }).catch((error: unknown) => {
    throw isRevert(error)
      ? new PriceMoved("The price moved", { cause: error })
      : error;
  });
  await switchTo(config, chainId);
  return writeContract(config, request);
}
