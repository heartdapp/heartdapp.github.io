import { contracts } from "@heartdapp/contracts";
import {
  getBlock,
  getBlockNumber,
  getConnection,
  multicall,
  readContract,
  simulateContract,
  switchChain,
  waitForTransactionReceipt,
  writeContract,
} from "@wagmi/core";
import {
  type Address,
  BaseError,
  ContractFunctionRevertedError,
  decodeFunctionData,
  getAddress,
  type Hex,
  parseUnits,
  zeroAddress,
} from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_ACCOUNT } from "../src/lib/demo";
import {
  canSwap,
  EXCHANGES,
  encodePath,
  isPriceMovedRevert,
  isTraded,
  minimumOf,
  outOf,
  PriceMoved,
  planSwap,
  poolsOf,
  type Reserves,
  readSwapQuote,
  routesOn,
  type SwapHop,
  type SwapPool,
  type SwapQuote,
  sendSwap,
  swapAbis,
  swapCalls,
  virtualReserves,
} from "../src/lib/swap";
import { type ChainId, tokensIn } from "../src/lib/transfer";
import { poolsOn } from "../src/lib/valuation";
import { createMockConfig } from "../src/mock/config";

vi.mock("@wagmi/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@wagmi/core")>();
  return {
    ...actual,
    getBlock: vi.fn(),
    getBlockNumber: vi.fn(),
    getConnection: vi.fn(),
    multicall: vi.fn(),
    readContract: vi.fn(),
    simulateContract: vi.fn(),
    switchChain: vi.fn(),
    waitForTransactionReceipt: vi.fn(),
    writeContract: vi.fn(),
  };
});

const nothing = async () => null;
const mockConfig = createMockConfig(DEMO_ACCOUNT, { 1: nothing, 369: nothing });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getConnection).mockReturnValue({
    chainId: 1,
    address: DEMO_ACCOUNT,
    status: "connected",
  } as never);
  vi.mocked(getBlock).mockResolvedValue({ timestamp: 1_000n } as never);
  vi.mocked(getBlockNumber).mockResolvedValue(20_000_000n as never);
  vi.mocked(readContract).mockResolvedValue((10n ** 30n) as never);
  vi.mocked(waitForTransactionReceipt).mockResolvedValue({} as never);
  vi.mocked(writeContract).mockResolvedValue(`0x${"55".repeat(32)}`);
});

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

  it("is one for pools of the same version and sweeps intermediate tokens entering V3 hops", () => {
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
      ["sweepToken", getAddress(B), 0n, ME],
    ]);

    // Single-hop V3 pulls from account directly -> no sweepToken needed.
    expect(
      read(swapCalls(quote("Uniswap", [hop(A, B, v3)]), ME, 985n)),
    ).toEqual([
      [
        "exactInput",
        {
          path: encodePath([hop(A, B, v3)]),
          recipient: ME,
          amountIn: 1_000n,
          amountOutMinimum: 985n,
        },
      ],
    ]);

    // V2 -> V3 leaves intermediate B in the router -> sweeps B back to account.
    const v2First = hop(A, B, pool([A, B], "V2"));
    const v3Second = hop(B, C, v3Next);
    expect(
      read(swapCalls(quote("Uniswap", [v2First, v3Second]), ME, 985n)),
    ).toEqual([
      [
        "swapExactTokensForTokens",
        1_000n,
        0n,
        [A, B].map((one) => getAddress(one)),
        router("Uniswap"),
      ],
      [
        "exactInput",
        {
          path: encodePath([v3Second]),
          recipient: ME,
          amountIn: 0n,
          amountOutMinimum: 985n,
        },
      ],
      ["sweepToken", getAddress(B), 0n, ME],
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

  it("dispatches V2 router ABI by exchange capability (9mm uses uniswap style, not PulseX V1/V2)", () => {
    const hops = [hop(B, C, v2)];
    expect(read(swapCalls(quote("9mm", hops), ME, 985n))).toEqual([
      [
        "swapExactTokensForTokens",
        1_000n,
        985n,
        [B, C].map((one) => getAddress(one)),
        ME,
      ],
    ]);
  });
});

describe("swap quote & execution invariants", () => {
  it("handles checksummed addresses in routesOn without dropping pools", () => {
    const known: [SwapPool, Reserves][] = [
      [pool([A, B]), [10n ** 20n, 10n ** 20n]],
    ];
    const routes = routesOn(
      exchange("PulseX"),
      known.map(([one]) => one),
      new Map(known.map(([one, reserves]) => [one.address, reserves])),
      { from: getAddress(A), to: getAddress(B), amount: 10n ** 12n },
    );
    expect(routes).toHaveLength(1);
    expect(routes[0]?.amountOut).toBeGreaterThan(0n);
  });

  it("pins states + isolated V3 quoter calls to one block, uses exact sqrtPriceX96 for impact, and keeps liquidity=0 V3 fallback", async () => {
    const uni = exchange("Uniswap");
    const uniPools = poolsOf(uni);
    const hexUsdcV3 = uniPools.find(
      (p) =>
        p.version === "V3" &&
        p.tokens.includes(token(1, "HEX").token as Address) &&
        p.tokens.includes(token(1, "USDC").token as Address),
    );
    if (!hexUsdcV3) throw new Error("No HEX/USDC V3 pool");

    // Set every pool empty except HEX/USDC V3 with liquidity=0n (initialized sqrtPriceX96 > 0) to verify fallback!
    const sqrtPriceX96 = 2n ** 96n; // raw 1:1
    const statesResult = uniPools.flatMap((p) => {
      if (p.address === hexUsdcV3.address) return [[sqrtPriceX96], 0n];
      return p.version === "V3" ? [[0n], 0n] : [[0n, 0n]];
    });
    vi.mocked(multicall).mockResolvedValueOnce(statesResult as never);
    // Quoter returns 990_000n for 1_000_000n input (fee 0.3% => ~0.7% impact, exact sqrtPriceX96 = 1).
    vi.mocked(simulateContract).mockResolvedValueOnce({
      result: [990_000n, [sqrtPriceX96], [0], 100_000n],
      request: {},
    } as never);

    const quoted = await readSwapQuote(mockConfig, {
      from: token(1, "HEX"),
      to: token(1, "USDC"),
      amount: 1_000_000n,
    });
    expect(quoted).toBeDefined();
    expect(quoted?.amountOut).toBe(990_000n);
    // Verify states multicall pinned to blockNumber with allowFailure: false.
    expect(multicall).toHaveBeenCalledWith(
      mockConfig,
      expect.objectContaining({
        chainId: 1,
        blockNumber: 20_000_000n,
        allowFailure: false,
      }),
    );
    // Verify isolated eth_call quoter invocation pinned to the exact same blockNumber.
    expect(simulateContract).toHaveBeenCalledWith(
      mockConfig,
      expect.objectContaining({
        chainId: 1,
        blockNumber: 20_000_000n,
        account: zeroAddress,
        address: uni.quoter,
        functionName: "quoteExactInput",
      }),
    );
    expect(quoted?.impact).toBeLessThan(0.02);
  });

  it("classifies only slippage/deadline reverts as PriceMoved, not balance/allowance/blacklist reverts", () => {
    const revertWith = (reason: string) => {
      const inner = new ContractFunctionRevertedError({
        abi: swapAbis.router,
        functionName: "multicall",
        message: reason,
      });
      Object.assign(inner, { reason });
      return new BaseError("Execution reverted", { cause: inner });
    };
    expect(isPriceMovedRevert(revertWith("Too little received"))).toBe(true);
    expect(
      isPriceMovedRevert(
        revertWith("PulseXRouter: INSUFFICIENT_OUTPUT_AMOUNT"),
      ),
    ).toBe(true);
    expect(isPriceMovedRevert(revertWith("Transaction too old"))).toBe(true);
    expect(isPriceMovedRevert(revertWith("STF"))).toBe(false);
    expect(
      isPriceMovedRevert(revertWith("Blacklistable: account is blacklisted")),
    ).toBe(false);
  });

  it("enforces minimum bounds, re-quotes after allow(), tightens minimum on better price, and respects AbortSignal", async () => {
    const pulseX = exchange("PulseX");
    const pxPools = poolsOf(pulseX);
    const hexWpls = pxPools.find(
      (p) =>
        p.tokens.includes(token(369, "HEX").token as Address) &&
        p.tokens.includes(token(369, "WPLS").token as Address),
    );
    if (!hexWpls) throw new Error("No HEX/WPLS pool");
    const hex = token(369, "HEX");
    const wpls = token(369, "WPLS");
    const baseQuote: SwapQuote = {
      chainId: 369,
      exchange: pulseX,
      hops: [
        {
          pool: hexWpls,
          from: hex.token as Address,
          to: wpls.token as Address,
        },
      ],
      from: hex,
      to: wpls,
      amountIn: 1_000n,
      amountOut: 1_000n,
      fee: 0.0029,
      impact: 0.01,
    };

    // Rejects invalid minimum bounds.
    await expect(
      sendSwap(mockConfig, DEMO_ACCOUNT, { quote: baseQuote, minimum: 0n }),
    ).rejects.toThrow("Invalid minimum");
    await expect(
      sendSwap(mockConfig, DEMO_ACCOUNT, { quote: baseQuote, minimum: 1_001n }),
    ).rejects.toThrow("Invalid minimum");

    // Non-slippage revert (STF) does NOT wrap in PriceMoved.
    const stfInner = new ContractFunctionRevertedError({
      abi: swapAbis.router,
      functionName: "multicall",
      message: "STF",
    });
    Object.assign(stfInner, { reason: "STF" });
    vi.mocked(simulateContract).mockRejectedValueOnce(
      new BaseError("Execution reverted", { cause: stfInner }),
    );
    await expect(
      sendSwap(mockConfig, DEMO_ACCOUNT, { quote: baseQuote, minimum: 990n }),
    ).rejects.not.toBeInstanceOf(PriceMoved);

    // After allow() approves, sendSwap re-quotes on the same exchange and tightens minimum if price improved.
    vi.mocked(getConnection).mockReturnValue({
      chainId: 369,
      address: DEMO_ACCOUNT,
      status: "connected",
    } as never);
    vi.mocked(readContract)
      .mockResolvedValueOnce(0n as never) // needs approval
      .mockResolvedValueOnce(1_000n as never); // post-approval allowance ok
    // Re-quote states: HEX/WPLS gives ~2_000n out for 1_000n in (2x improvement!).
    const r0 = hexWpls.tokens[0] === hex.token ? 10n ** 18n : 2n * 10n ** 18n;
    const r1 = hexWpls.tokens[0] === hex.token ? 2n * 10n ** 18n : 10n ** 18n;
    const reQuoteStates = pxPools.map((p) =>
      p.address === hexWpls.address ? [r0, r1] : [0n, 0n],
    );
    vi.mocked(multicall).mockResolvedValueOnce(reQuoteStates as never);
    vi.mocked(simulateContract)
      .mockResolvedValueOnce({
        request: { approve: true },
        result: true,
      } as never) // approve sim
      .mockResolvedValueOnce({ request: { swap: true }, result: [] } as never); // swap sim

    await sendSwap(mockConfig, DEMO_ACCOUNT, {
      quote: baseQuote,
      minimum: 990n,
      slippage: "1",
    });
    expect(multicall).toHaveBeenCalledOnce();
    const [, swapSim] = vi.mocked(simulateContract).mock.calls.at(-1) ?? [];
    const calls = swapSim?.args?.[1] as Hex[];
    const decoded = decodeFunctionData({
      abi: [...swapAbis.router, ...swapAbis.pulseXRouter],
      data: calls[0] as Hex,
    });
    // Tightened minimum > original 990n (around 1_974n for 1% slippage on ~1_994n fresh output).
    expect((decoded.args?.[1] as bigint) > 990n).toBe(true);

    // AbortSignal aborts before Step 2 writeContract after allow() finishes.
    const controller = new AbortController();
    vi.mocked(readContract)
      .mockResolvedValueOnce(0n as never)
      .mockImplementationOnce(async () => {
        controller.abort(new Error("drawer closed"));
        return 1_000n as never;
      });
    vi.mocked(simulateContract).mockResolvedValueOnce({
      request: { approve: true },
      result: true,
    } as never);
    vi.mocked(writeContract).mockClear();
    await expect(
      sendSwap(
        mockConfig,
        DEMO_ACCOUNT,
        { quote: baseQuote, minimum: 990n },
        vi.fn(),
        controller.signal,
      ),
    ).rejects.toThrow("drawer closed");
    // Only Step 1 approve wrote; Step 2 swap never ran!
    expect(writeContract).toHaveBeenCalledTimes(1);
    expect(switchChain).not.toHaveBeenCalled();
  });

  it("reads the live block with cacheTime: 0 when quoting a swap", async () => {
    const pulseX = exchange("PulseX");
    const pools = poolsOf(pulseX);
    const hexWpls = pools.find((p) => {
      const pair = p.tokens.map((t) => t.toLowerCase());
      return (
        pair.includes(token(369, "HEX").token?.toLowerCase() ?? "") &&
        pair.includes(
          "0xa1077a294dde1b09bb078844df40758a5d0f9a27".toLowerCase(),
        )
      );
    });
    if (!hexWpls) throw new Error("Missing HEX/WPLS pool");
    vi.mocked(multicall).mockResolvedValueOnce(
      pools.map((p) =>
        p.address === hexWpls.address ? [10n ** 18n, 10n ** 18n] : [0n, 0n],
      ) as never,
    );
    await readSwapQuote(
      mockConfig,
      { from: token(369, "HEX"), to: token(369, "PLS"), amount: 1_000n },
      { exchange: pulseX },
    );
    expect(getBlockNumber).toHaveBeenCalledWith(mockConfig, {
      chainId: 369,
      cacheTime: 0,
    });
  });
});
