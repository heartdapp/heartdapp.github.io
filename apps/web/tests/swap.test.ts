import { contracts } from "@heartican/contracts";
import {
  type Address,
  decodeFunctionData,
  getAddress,
  type Hex,
  parseUnits,
} from "viem";
import { describe, expect, it } from "vitest";
import {
  canSwap,
  EXCHANGES,
  encodePath,
  isTraded,
  minimumOf,
  outOf,
  planSwap,
  poolsOf,
  type Reserves,
  routesOn,
  type SwapHop,
  type SwapPool,
  type SwapQuote,
  swapAbis,
  swapCalls,
  virtualReserves,
} from "../src/lib/swap";
import { type ChainId, tokensIn } from "../src/lib/transfer";
import { poolsOn } from "../src/lib/valuation";

const ME = getAddress("0x00000000000000000000000000000000000000aa");
const exchange = (name: string) => {
  const found = EXCHANGES.find((one) => one.name === name);
  if (!found) throw new Error(`No ${name}`);
  return found;
};
const empty = (chainId: ChainId, symbol: string) => ({
  chainId,
  native: { symbol, wrapped: "", balance: 0n },
  balances: new Map<string, bigint>(),
  pools: new Map(),
});
const tokens = tokensIn([empty(1, "ETH"), empty(369, "PLS")]);
const token = (chainId: ChainId, symbol: string) => {
  const found = tokens.find(
    (one) => one.chainId === chainId && one.symbol === symbol,
  );
  if (!found) throw new Error(`No ${symbol} on ${chainId}`);
  return found;
};

describe("pools", () => {
  it("all belong to an exchange that can use them", () => {
    const used = new Set(
      EXCHANGES.flatMap((one) => poolsOf(one).map(({ address }) => address)),
    );
    const unused = contracts.filter(
      ({ swapOnly, address }) => swapOnly && !used.has(address),
    );
    expect(unused).toEqual([]);
    for (const one of EXCHANGES)
      for (const { version, fee, tokens: pair } of poolsOf(one)) {
        expect(["V1", "V2", "V3"]).toContain(version);
        expect(fee).toBeGreaterThan(0);
        // The order that a pool's reserves are in.
        expect(BigInt(pair[0])).toBeLessThan(BigInt(pair[1]));
        for (const address of pair)
          expect(
            tokens.some(
              (held) => held.token === address && held.chainId === one.chainId,
            ),
          ).toBe(true);
      }
  });

  it("for swaps only don't set prices", () => {
    for (const id of [1, 369])
      expect(poolsOn(id).filter(({ swapOnly }) => swapOnly)).toEqual([]);
  });
});

describe("what can be swapped", () => {
  it("is nearly every token", () => {
    const stuck = tokens
      .filter((one) => !isTraded(one))
      .map(({ symbol, chainId }) => `${symbol} ${chainId}`);
    expect(stuck.sort()).toEqual([
      "BASE 1",
      "INC 1",
      "WATER 1",
      "WATER 369",
      "eTEAM 369",
      "eWATER 369",
      "pBASE 1",
      "pCOM 1",
      "pDECI 1",
      "pLUCKY 1",
      "pMAXI 1",
      "pPOLY 1",
      "pTRIO 1",
    ]);
  });

  it("stays on one chain, and leaves ETH and WETH to Wrap", () => {
    expect(canSwap(token(1, "HEX"), token(1, "ETH"))).toBe(true);
    expect(canSwap(token(1, "ETH"), token(1, "HEX"))).toBe(true);
    expect(canSwap(token(1, "HEX"), token(369, "PLS"))).toBe(false);
    expect(canSwap(token(1, "ETH"), token(1, "WETH"))).toBe(false);
    expect(canSwap(token(369, "WPLS"), token(369, "PLS"))).toBe(false);
    expect(canSwap(token(1, "HEX"), token(1, "HEX"))).toBe(false);
  });

  it("follows what was chosen", () => {
    const from = { chainId: 1 as const, symbol: "HEX" };
    expect(planSwap(tokens, {})).toEqual({});
    expect(planSwap(tokens, { from })).toEqual({ from: token(1, "HEX") });
    expect(planSwap(tokens, { from, to: "USDC" }).to).toBe(token(1, "USDC"));
    // Not on that chain, the same token, and without a pool.
    for (const to of ["PLS", "HEX", "BASE"])
      expect(planSwap(tokens, { from, to }).to).toBeUndefined();
  });
});

describe("prices", () => {
  it("are what a V2 pool pays, rounded down", () => {
    // The example in Uniswap's own tests: 1 in, with 5 and 10 in the pool.
    const [one, five, ten] = ["1", "5", "10"].map((x) => parseUnits(x, 18));
    expect(outOf(one ?? 0n, [five ?? 0n, ten ?? 0n], 3_000)).toBe(
      1_662_497_915_624_478_906n,
    );
    expect(outOf(100n, [0n, 100n], 3_000)).toBe(0n);
    expect(outOf(1n, [1_000n, 1_000n], 3_000)).toBe(0n);
  });

  it("of a V3 pool come from its price and what is in it", () => {
    // At a price of 4, there is four times as much of the second token.
    expect(virtualReserves(2n * 2n ** 96n, 1_000n)).toEqual([500n, 2_000n]);
    expect(virtualReserves(0n, 1_000n)).toEqual([0n, 0n]);
  });

  it("allow for the slippage setting", () => {
    expect(minimumOf(1_000_000n, "0.5")).toBe(995_000n);
    expect(minimumOf(1_000_000n, "0")).toBe(1_000_000n);
    expect(minimumOf(1_000_000n, "50")).toBe(500_000n);
    expect(minimumOf(1_000_000n, "0.0001")).toBe(999_999n);
  });
});

const A = "0x000000000000000000000000000000000000000a";
const B = "0x000000000000000000000000000000000000000b";
const C = "0x000000000000000000000000000000000000000c";
const D = "0x000000000000000000000000000000000000000d";
let made = 0;
const pool = (
  pair: [Address, Address],
  version: SwapPool["version"] = "V2",
  fee = 3_000,
): SwapPool => {
  made += 1;
  const address = `0x${made.toString(16).padStart(40, "f")}` as Address;
  return { address, version, tokens: pair, fee };
};

describe("routes", () => {
  const find = (
    known: [SwapPool, Reserves][],
    wish: { from: Address; to: Address; amount: bigint },
  ) =>
    routesOn(
      exchange("PulseX"),
      known.map(([one]) => one),
      new Map(known.map(([one, reserves]) => [one.address, reserves])),
      wish,
    ).map(({ hops, amountOut }) => ({
      path: [wish.from, ...hops.map(({ to }) => to)],
      amountOut,
    }));

  it("go the way that pays the most", () => {
    const deep: Reserves = [10n ** 24n, 10n ** 24n];
    const thin: Reserves = [10n ** 18n, 10n ** 18n];
    const known: [SwapPool, Reserves][] = [
      [pool([A, C]), thin],
      [pool([A, B]), deep],
      [pool([B, C]), deep],
    ];
    const wish = { from: A, to: C, amount: 10n ** 18n } as const;
    const routes = find(known, wish);
    expect(routes.map(({ path }) => path)).toEqual([
      [A, B, C],
      [A, C],
    ]);
    // So little fits the thin pool well, and one pool costs less than two.
    expect(find(known, { ...wish, amount: 10n ** 12n })[0]?.path).toEqual([
      A,
      C,
    ]);
    // Backwards as well.
    expect(
      find(known, { from: C, to: A, amount: 10n ** 18n })[0]?.path,
    ).toEqual([C, B, A]);
  });

  it("don't take another pool for next to nothing", () => {
    const known: [SwapPool, Reserves][] = [
      [pool([A, C], "V2", 100), [10n ** 24n, 10n ** 24n]],
      [pool([A, B], "V2", 1), [10n ** 24n, 10n ** 24n]],
      [pool([B, C], "V2", 1), [10n ** 24n, 10n ** 24n]],
    ];
    const [best, second] = find(known, { from: A, to: C, amount: 10n ** 15n });
    expect(best?.path).toEqual([A, C]);
    expect(second?.amountOut).toBeGreaterThan(best?.amountOut ?? 0n);
  });

  it("never pass a token twice, or go through an empty pool", () => {
    const known: [SwapPool, Reserves][] = [
      [pool([A, B]), [10n ** 20n, 10n ** 20n]],
      [pool([A, B], "V1"), [10n ** 20n, 10n ** 20n]],
      [pool([B, C]), [0n, 0n]],
      [pool([B, D]), [10n ** 20n, 10n ** 20n]],
    ];
    expect(find(known, { from: A, to: C, amount: 10n ** 10n })).toEqual([]);
    for (const { path } of find(known, { from: A, to: D, amount: 10n ** 10n }))
      expect(path).toEqual([A, B, D]);
  });
});

describe("the call to the router", () => {
  const all = [
    ...swapAbis.router,
    ...swapAbis.v3Router,
    ...swapAbis.uniswapRouter,
    ...swapAbis.pulseXRouter,
  ];
  const read = (calls: Hex[]) =>
    calls.map((data) => {
      const { functionName, args } = decodeFunctionData({ abi: all, data });
      return [functionName, ...(args ?? [])];
    });
  const quote = (
    name: string,
    hops: SwapHop[],
    { from = A, to = C }: { from?: Address | null; to?: Address | null } = {},
  ): SwapQuote => {
    const { chainId } = exchange(name);
    const side = { chainId, symbol: "X", decimals: 18, balance: 0n };
    return {
      chainId,
      exchange: exchange(name),
      hops,
      from: { ...side, token: from ?? undefined },
      to: { ...side, token: to ?? undefined },
      amountIn: 1_000n,
      amountOut: 990n,
      fee: 0,
      impact: 0,
    };
  };
  const hop = (from: Address, to: Address, one: SwapPool): SwapHop => ({
    pool: one,
    from,
    to,
  });
  const v3 = pool([A, B], "V3", 500);
  const v3Next = pool([B, C], "V3", 10_000);
  const v2 = pool([B, C]);
  const router = (name: string) => getAddress(exchange(name).router);

  it("writes a V3 path the way its contracts read it", () => {
    expect(encodePath([hop(A, B, v3), hop(B, C, v3Next)])).toBe(
      `0x${A.slice(2)}0001f4${B.slice(2)}002710${C.slice(2)}`,
    );
    // The quoter also takes V2 pools, which it knows by this fee.
    expect(encodePath([hop(B, C, v2)])).toBe(
      `0x${B.slice(2)}800000${C.slice(2)}`,
    );
  });

  it("is one for pools of the same version", () => {
    const hops = [hop(A, B, v3), hop(B, C, v3Next)];
    expect(read(swapCalls(quote("Uniswap", hops), ME, 985n))).toEqual([
      [
        "exactInput",
        {
          path: encodePath(hops),
          recipient: ME,
          amountIn: 1_000n,
          amountOutMinimum: 985n,
        },
      ],
    ]);
  });

  it("passes everything on where the version changes", () => {
    const first = hop(A, B, v3);
    expect(
      read(swapCalls(quote("Uniswap", [first, hop(B, C, v2)]), ME, 985n)),
    ).toEqual([
      [
        "exactInput",
        {
          path: encodePath([first]),
          recipient: router("Uniswap"),
          amountIn: 1_000n,
          amountOutMinimum: 0n,
        },
      ],
      [
        "swapExactTokensForTokens",
        0n,
        985n,
        [B, C].map((one) => getAddress(one)),
        ME,
      ],
    ]);
  });

  it("tells PulseX's versions apart", () => {
    const hops = [hop(A, B, pool([A, B], "V1")), hop(B, C, v2)];
    expect(read(swapCalls(quote("PulseX", hops), ME, 985n))).toEqual([
      [
        "swapExactTokensForTokensV1",
        1_000n,
        0n,
        [A, B].map((one) => getAddress(one)),
        router("PulseX"),
      ],
      [
        "swapExactTokensForTokensV2",
        0n,
        985n,
        [B, C].map((one) => getAddress(one)),
        ME,
      ],
    ]);
  });

  it("unwraps what is paid in ETH or PLS, and gives back what is left of it", () => {
    const hops = [hop(B, C, v2)];
    expect(
      read(swapCalls(quote("Uniswap", hops, { to: null }), ME, 985n)),
    ).toEqual([
      [
        "swapExactTokensForTokens",
        1_000n,
        985n,
        [B, C].map((one) => getAddress(one)),
        router("Uniswap"),
      ],
      ["unwrapWETH9", 985n, ME],
    ]);
    expect(
      read(swapCalls(quote("Uniswap", hops, { from: null }), ME, 985n)),
    ).toEqual([
      [
        "swapExactTokensForTokens",
        1_000n,
        985n,
        [B, C].map((one) => getAddress(one)),
        ME,
      ],
      ["refundETH"],
    ]);
  });
});
