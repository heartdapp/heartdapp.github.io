import { contracts, tokenList } from "@heartdapp/contracts";
import { describe, expect, it } from "vitest";
import { TOKEN_COLORS } from "../src/lib/token-colors";
import {
  assetOf,
  type ChainSnapshot,
  type PoolState,
  poolsOn,
  priceBySymbol,
  priceTokens,
  toSlices,
  valuePortfolio,
} from "../src/lib/valuation";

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

  it("reads Uniswap V3 prices", () => {
    const prices = priceTokens({ chainId: 1, pools: ethereumPools });
    expect(prices.get(WETH)).toBeCloseTo(2500, 6);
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
