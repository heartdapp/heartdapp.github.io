import { contracts, tokenList } from "@heartdapp/contracts";
import { multicall } from "@wagmi/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_ACCOUNT } from "../src/lib/demo";
import { portfolioChains, readSnapshot } from "../src/lib/snapshot";
import { TOKEN_COLORS } from "../src/lib/token-colors";
import { tokenInfo } from "../src/lib/token-info";
import {
  assetOf,
  type ChainSnapshot,
  isBridged,
  type PoolState,
  poolsOn,
  priceBySymbol,
  priceTokens,
  toSlices,
  valuePortfolio,
} from "../src/lib/valuation";
import { createMockConfig } from "../src/mock/config";

vi.mock("@wagmi/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@wagmi/core")>();
  return {
    ...actual,
    multicall: vi.fn(),
  };
});

beforeEach(() => {
  vi.resetAllMocks();
});

const token = (chainId: number, symbol: string) => {
  const found = tokenList.tokens.find(
    (t) => t.chainId === chainId && t.symbol === symbol,
  );
  if (!found) throw new Error(`no ${symbol}`);
  return found.address;
};
const pool = (name: string) => {
  const found = contracts.find((c) => c.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found.address;
};

const WPLS = token(369, "WPLS");
const WETH = token(1, "WETH");
// 1 WPLS = $0.00001, 1 HEX = 200 WPLS, 1 HDRN = 0.01 HEX.
const pulsechainPools = new Map<string, PoolState>([
  [
    pool("PulseX V1 WPLS/DAI"),
    { reserves: [100_000n * 10n ** 18n, 10n ** 18n] },
  ],
  [
    pool("PulseX V1 HEX/WPLS"),
    { reserves: [10n * 10n ** 8n, 2_000n * 10n ** 18n] },
  ],
  [pool("PulseX V2 HEX/HDRN"), { reserves: [10n ** 8n, 100n * 10n ** 9n] }],
]);
// 1 WETH = $2,500, so the raw USDC/WETH price is 1e18 / 2500e6 = 4e8, whose root is 2e4.
const ethereumPools = new Map<string, PoolState>([
  [pool("Uniswap V3 USDC/WETH"), { sqrtPriceX96: 20_000n * 2n ** 96n }],
]);

const snapshot = (
  chainId: 1 | 369,
  native: bigint,
  balances: Record<string, bigint> = {},
): ChainSnapshot => ({
  chainId,
  native:
    chainId === 1
      ? { symbol: "ETH", wrapped: WETH, balance: native }
      : { symbol: "PLS", wrapped: WPLS, balance: native },
  balances: new Map(
    Object.entries(balances).map(([s, value]) => [token(chainId, s), value]),
  ),
  pools: chainId === 1 ? ethereumPools : pulsechainPools,
});

describe("priceTokens", () => {
  it("follows pools across tokens with different decimals", () => {
    const prices = priceTokens({ chainId: 369, pools: pulsechainPools });
    expect(prices.get(WPLS)).toBeCloseTo(0.00001, 12);
    expect(prices.get(token(369, "HEX"))).toBeCloseTo(0.002, 12);
    expect(prices.get(token(369, "HDRN"))).toBeCloseTo(0.00002, 12);
    expect(prices.has(token(369, "PLSX"))).toBe(false);
  });

  it("reads Uniswap V3 prices and skips zero-liquidity V3 and dust V2 pools", () => {
    const prices = priceTokens({ chainId: 1, pools: ethereumPools });
    expect(prices.get(WETH)).toBeCloseTo(2500, 6);

    // Zero-liquidity V3 pool must be skipped.
    const emptyV3 = new Map<string, PoolState>([
      [
        pool("Uniswap V3 USDC/WETH"),
        { sqrtPriceX96: 20_000n * 2n ** 96n, liquidity: 0n },
      ],
    ]);
    expect(priceTokens({ chainId: 1, pools: emptyV3 }).has(WETH)).toBe(false);

    // Dust V2 pool (reserve < 1000n) must be skipped.
    const dustV2 = new Map<string, PoolState>([
      [pool("PulseX V1 WPLS/DAI"), { reserves: [1n, 10n ** 18n] }],
    ]);
    expect(priceTokens({ chainId: 369, pools: dustV2 }).has(WPLS)).toBe(false);
  });
});

describe("priceBySymbol", () => {
  it("prices each chain's tokens and its own coin", () => {
    const priceOf = priceBySymbol([
      snapshot(369, 0n),
      snapshot(369, 1n),
      snapshot(1, 0n),
    ]);
    expect(priceOf(369, "HEX")).toBeCloseTo(0.002, 12);
    expect(priceOf(369, "PLS")).toBeCloseTo(0.00001, 12);
    expect(priceOf(1, "ETH")).toBeCloseTo(2500, 6);
    expect(priceOf(1, "HEX")).toBeUndefined();
  });

  it("prefers the freshest snapshot by updatedAt so a stale saved wallet cannot overwrite fresh connected prices", () => {
    const freshEth: ChainSnapshot = {
      ...snapshot(1, 0n),
      pools: new Map([
        [
          pool("Uniswap V3 USDC/WETH"),
          { sqrtPriceX96: 20_000n * 2n ** 96n, liquidity: 1_000n },
        ],
      ]),
      updatedAt: 2_000,
    };
    // Stale saved wallet with half the ETH price ($1,000 -> sqrtPrice = 31622 * 2^96)
    const staleEth: ChainSnapshot = {
      ...snapshot(1, 0n),
      pools: new Map([
        [
          pool("Uniswap V3 USDC/WETH"),
          { sqrtPriceX96: 40_000n * 2n ** 96n, liquidity: 1_000n },
        ],
      ]),
      updatedAt: 1_000,
    };
    expect(priceBySymbol([freshEth, staleEth])(1, "ETH")).toBeCloseTo(2500, 4);
    expect(priceBySymbol([staleEth, freshEth])(1, "ETH")).toBeCloseTo(2500, 4);
  });
});

describe("readSnapshot resilience", () => {
  it("tolerates individual contract failures with allowFailure: true, reads V3 liquidity, and throws only when all fail", async () => {
    const config = createMockConfig(DEMO_ACCOUNT, {
      1: async () => null,
      369: async () => null,
    });
    const eth = portfolioChains[0];

    // Individual failing token/pool does not wipe the rest of the snapshot.
    vi.mocked(multicall).mockImplementationOnce(async (_cfg, params) => {
      expect(params.allowFailure).toBe(true);
      expect(params.batchSize).toBeGreaterThan(0);
      return params.contracts.map((c, index) => {
        if (index === 0) return { status: "success", result: 5n * 10n ** 18n };
        if (index === 1)
          return { status: "failure", error: new Error("paused") };
        if (c.functionName === "slot0") {
          return { status: "success", result: [20_000n * 2n ** 96n] };
        }
        if (c.functionName === "liquidity") {
          return { status: "success", result: 500_000n };
        }
        if (c.functionName === "getReserves") {
          return { status: "success", result: [10_000n, 10_000n] };
        }
        return { status: "success", result: 0n };
      }) as never;
    });
    const snap = await readSnapshot(config, eth, DEMO_ACCOUNT);
    expect(snap.native.balance).toBe(5n * 10n ** 18n);
    expect(typeof snap.updatedAt).toBe("number");
    const usdcWeth = snap.pools.get(pool("Uniswap V3 USDC/WETH"));
    expect(usdcWeth && "liquidity" in usdcWeth ? usdcWeth.liquidity : 0n).toBe(
      500_000n,
    );

    // Throws when every single call fails.
    vi.mocked(multicall).mockImplementationOnce(
      async (_cfg, params) =>
        params.contracts.map(() => ({
          status: "failure",
          error: new Error("rpc down"),
        })) as never,
    );
    await expect(readSnapshot(config, eth, DEMO_ACCOUNT)).rejects.toThrow(
      "Could not read chain snapshot",
    );
  });
});

describe("bridged classification and chain-specific tokenInfo", () => {
  it("classifies both prefixed and unprefixed bridged tokens via isBridged", () => {
    for (const symbol of ["WPLS", "PLSX", "INC"]) {
      expect(isBridged(1, symbol)).toBe(true);
      expect(isBridged(369, symbol)).toBe(false);
    }
    for (const symbol of ["DAI", "USDC", "WETH"]) {
      expect(isBridged(369, symbol)).toBe(true);
      expect(isBridged(1, symbol)).toBe(false);
    }
    expect(isBridged(369, "eHEX")).toBe(true);
    expect(isBridged(1, "pHEX")).toBe(true);
    expect(isBridged(1, "HEX")).toBe(false);
    expect(isBridged(369, "HEX")).toBe(false);
  });

  it("returns chain-specific bridged names when chainId is given while staying 1-arg backward-compatible", () => {
    expect(tokenInfo("PLSX").name).toBe("PulseX");
    expect(tokenInfo("PLSX", 369).name).toBe("PulseX");
    expect(tokenInfo("PLSX", 1).name).toBe("PulseX from PulseChain");
    expect(tokenInfo("DAI").name).toBe("Dai Stablecoin");
    expect(tokenInfo("DAI", 1).name).toBe("Dai Stablecoin");
    expect(tokenInfo("DAI", 369).name).toBe("Dai Stablecoin from Ethereum");
  });
});

describe("valuePortfolio", () => {
  it("counts stakes toward an asset, its chain and the total", () => {
    const { holdings, total } = valuePortfolio(
      [
        snapshot(369, 0n, { HEX: 1_000n * 10n ** 8n }),
        snapshot(1, 0n, { DAI: 10n ** 18n }),
      ],
      [
        { symbol: "HEX", chainId: 369, amount: 4_000 },
        { symbol: "DAI", chainId: 1, amount: 2 },
        { symbol: "COM", chainId: 1, amount: 7 },
      ],
    );
    expect(total).toBeCloseTo(5_000 * 0.002 + 3);
    expect(holdings).toMatchObject([
      { symbol: "HEX", chains: [{ chainId: 369, amount: 5_000 }] },
      { symbol: "DAI", chains: [{ chainId: 1, amount: 3, usd: 3 }] },
      { symbol: "COM", amount: 7 },
    ]);
  });

  it("always values an amount at its own price", () => {
    const snapshots = [
      snapshot(369, 10n ** 18n, { HEX: 10n ** 8n, HDRN: 10n ** 9n }),
      snapshot(1, 10n ** 18n),
    ];
    const priceOf = priceBySymbol(snapshots);
    const { holdings } = valuePortfolio(snapshots, [
      { symbol: "HDRN", chainId: 369, amount: 1_000_000 },
      { symbol: "HEX", chainId: 369, amount: 50 },
    ]);
    expect(holdings).toHaveLength(4);
    for (const { symbol, usd, chains } of holdings) {
      for (const one of chains)
        expect(one.usd).toBeCloseTo(
          one.amount * (priceOf(one.chainId, symbol) ?? Number.NaN),
        );
      expect(usd).toBeCloseTo(
        chains.reduce((sum, one) => sum + (one.usd ?? 0), 0),
      );
    }
  });

  it("adds up both chains, largest first", () => {
    const { holdings, total } = valuePortfolio([
      snapshot(1, 10n ** 18n, { DAI: 5n * 10n ** 18n }),
      snapshot(369, 0n, { DAI: 10n * 10n ** 18n }),
    ]);
    expect(holdings.map(({ symbol }) => symbol)).toEqual(["ETH", "DAI"]);
    expect(holdings[1]?.usd).toBeCloseTo(15, 9);
    expect(holdings[1]?.amount).toBeCloseTo(15, 9);
    expect(total).toBeCloseTo(2515, 6);
  });

  it("names tokens it cannot price instead of counting them as zero", () => {
    const { holdings, total } = valuePortfolio([
      snapshot(369, 0n, { MAXI: 10n ** 8n }),
    ]);
    expect(total).toBe(0);
    expect(holdings).toEqual([
      {
        symbol: "MAXI",
        amount: 1,
        chains: [{ chainId: 369, symbol: "MAXI", amount: 1 }],
      },
    ]);
  });

  it("counts a bridge's copy as the same asset, at its own price", () => {
    // Four eHEX for each of PulseChain's own HEX.
    const address = pool("PulseX V2 HEX/eHEX");
    const { tokens } = contracts.find((c) => c.address === address) ?? {};
    const reserves: [bigint, bigint] =
      tokens?.[0] === token(369, "HEX") ? [1_000n, 4_000n] : [4_000n, 1_000n];
    const pools = new Map(pulsechainPools).set(address, { reserves });
    const { holdings, total } = valuePortfolio([
      {
        ...snapshot(369, 0n, {
          HEX: 100n * 10n ** 8n,
          eHEX: 40n * 10n ** 8n,
          eHDRN: 10n ** 9n,
        }),
        pools,
      },
    ]);
    expect(holdings.map(({ symbol }) => symbol)).toEqual(["HEX", "HDRN"]);
    const [hex, hedron] = holdings;
    expect(hex?.amount).toBeCloseTo(140);
    expect(hex?.chains.map(({ symbol }) => symbol)).toEqual(["HEX", "eHEX"]);
    expect(hex?.chains[0]?.usd).toBeCloseTo(100 * 0.002);
    expect(hex?.chains[1]?.usd).toBeCloseTo(40 * 0.0005);
    // It never borrows the price of what it stands for.
    expect(hedron?.usd).toBeUndefined();
    expect(total).toBeCloseTo(0.22);
  });

  it("clamps negative/zero late-penalized stake residuals and prunes zero holdings", () => {
    const { holdings, total } = valuePortfolio(
      [snapshot(369, 0n)],
      [
        { symbol: "HEX", chainId: 369, amount: -1e-16 },
        { symbol: "HDRN", chainId: 369, amount: 0 },
        { symbol: "COM", chainId: 369, amount: Number.NaN },
      ],
    );
    expect(holdings).toEqual([]);
    expect(total).toBe(0);
  });
});

it("keeps a token in one holding when only one chain has a price", () => {
  const snapshots = [
    snapshot(369, 10n ** 18n, { HEX: 10n ** 8n }),
    snapshot(369, 0n, { HEX: 2n * 10n ** 8n }),
    snapshot(1, 0n, { HEX: 5n * 10n ** 8n, COM: 10n ** 12n }),
  ];
  const { holdings, total } = valuePortfolio(snapshots);
  expect(holdings.map(({ symbol }) => symbol)).toEqual(["HEX", "PLS", "COM"]);
  const [hex] = holdings;
  expect(hex?.amount).toBeCloseTo(8);
  expect(hex?.usd).toBeCloseTo(3 * 0.002);
  expect(hex?.chains.map(({ usd }) => usd === undefined)).toEqual([
    false,
    true,
  ]);
  expect(total).toBeCloseTo(3 * 0.002 + 0.00001);
  const slices = toSlices({ holdings, total });
  expect(slices.map(({ symbol }) => symbol)).toEqual(["HEX", "PLS", "Other"]);
});

it("splits a holding by chain, across wallets", () => {
  const { holdings } = valuePortfolio([
    snapshot(1, 0n, { DAI: 5n * 10n ** 18n }),
    snapshot(369, 0n, { DAI: 10n * 10n ** 18n }),
    snapshot(1, 0n, { DAI: 2n * 10n ** 18n }),
  ]);
  expect(holdings).toHaveLength(1);
  const chains = new Map(holdings[0]?.chains.map((c) => [c.chainId, c]));
  expect(chains.size).toBe(2);
  expect(chains.get(1)).toMatchObject({ amount: 7, usd: 7 });
  expect(chains.get(369)).toMatchObject({ amount: 10, usd: 10 });
});

it("knows what every copy stands for", () => {
  const copies = tokenList.tokens.filter(
    ({ symbol }) => assetOf(symbol) !== symbol,
  );
  expect(copies).toHaveLength(22);
  for (const { chainId, symbol } of copies) {
    expect(symbol[0], symbol).toBe(chainId === 369 ? "e" : "p");
    // The other chain has the token it is a copy of.
    expect(token(chainId === 369 ? 1 : 369, assetOf(symbol))).toBeDefined();
  }
  for (const symbol of ["WETH", "WPLS", "USDC", "DAI", "PLSX", "HEX"])
    expect(assetOf(symbol)).toBe(symbol);
});

describe("toSlices", () => {
  const value = (...usd: number[]) => {
    const holdings = usd.map((amount, i) => ({
      symbol: `T${i}`,
      usd: amount,
      amount,
      chains: [],
    }));
    const total = usd.reduce((sum, amount) => sum + amount, 0);
    return { holdings, total };
  };

  it("keeps five assets and groups the rest", () => {
    const slices = toSlices(value(30, 20, 15, 10, 10, 5, 6, 4));
    expect(slices).toHaveLength(6);
    expect(slices[5]).toMatchObject({ symbol: "Other", usd: 15, share: 0.15 });
    expect(slices[5]?.includes).toHaveLength(3);
    expect(slices.reduce((sum, { share }) => sum + share, 0)).toBeCloseTo(1);
  });

  it("lists an empty Other when nothing is left over", () => {
    expect(toSlices(value(3, 2, 1)).map(({ symbol }) => symbol)).toEqual([
      "T0",
      "T1",
      "T2",
      "Other",
    ]);
    expect(toSlices(value(3, 2, 1))[3]).toMatchObject({ usd: 0, share: 0 });
    expect(toSlices(value())).toEqual([]);
  });
});

describe("TOKEN_COLORS", () => {
  it("gives every asset that can have a price its own color", () => {
    const inPools = new Set(
      [1, 369].flatMap((id) =>
        poolsOn(id).flatMap(({ tokens = [] }) =>
          tokens.map((address) => `${id}_${address}`),
        ),
      ),
    );
    const priced = tokenList.tokens
      .filter(
        ({ chainId, address, tags }) =>
          tags.includes("stablecoin") || inPools.has(`${chainId}_${address}`),
      )
      .map(({ symbol }) => assetOf(symbol));
    expect(Object.keys(TOKEN_COLORS).sort()).toEqual(
      [...new Set(["ETH", "PLS", ...priced])].sort(),
    );
    const colors = Object.values(TOKEN_COLORS);
    expect(new Set(colors).size).toBe(colors.length);
  });
});
