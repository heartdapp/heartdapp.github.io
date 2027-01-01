import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  type Address,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
} from "viem";
import { describe, expect, it } from "vitest";
import { WagmiContext } from "wagmi";
import { bridgedOrigin, useTokenPlace } from "../src/components/asset";
import {
  AssetOverview,
  AssetPanel,
  placeColor,
} from "../src/components/asset-panel";
import {
  createBlockStabilizer,
  formatBigBlock,
} from "../src/components/block-number";
import { BreakdownRow } from "../src/components/breakdown";
import { HsiPanel, LoanDeadline } from "../src/components/hsi-panel";
import {
  ClaimBonusPanel,
  ClaimRewardsPanel,
  MintCommunisPanel,
  MintHedronPanel,
} from "../src/components/mint-panels";
import {
  PortfolioErrorBoundary,
  selectPriceSnapshots,
} from "../src/components/portfolio";
import {
  RollingDate,
  RollingNumber,
  RollingText,
  splitPlaceholder,
} from "../src/components/rolling-text";
import { StakeDetail } from "../src/components/stake-detail";
import {
  communisFallsBelow,
  EndPanel,
  parseStakeDays,
  StakePanel,
  stakeTokenDecimals,
} from "../src/components/stake-panels";
import { mergeEarned, StakeRow, StakesList } from "../src/components/stakes";
import { dayFormat } from "../src/lib/format";
import { attachedAmountsFor, isContractRevert } from "../src/lib/stake-query";
import {
  type ChainStaking,
  type HsiStake,
  hexDate,
  poolFairValue,
  type Stake,
} from "../src/lib/stakes";
import { isWalletSending } from "../src/lib/use-transaction";
import {
  type ChainSnapshot,
  type PriceOf,
  priceBySymbol,
  tokensOn,
} from "../src/lib/valuation";
import { config as liveConfig } from "../src/lib/wagmi";

const ACCOUNT = "0x1111111111111111111111111111111111111111" as Address;
const HSI_ADDRESS = "0x2222222222222222222222222222222222222222" as Address;
const noPrice = () => undefined;

function PlaceProbe({ chainId, symbol }: { chainId: number; symbol: string }) {
  const placeOf = useTokenPlace();
  return createElement("span", null, placeOf({ chainId, symbol }));
}

function renderWithProviders(element: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderToStaticMarkup(
    createElement(
      WagmiContext,
      { value: liveConfig },
      createElement(QueryClientProvider, { client }, element),
    ),
  );
}

const chainStaking = (hexDay = 2_000): ChainStaking => ({
  chainId: 1,
  hexDay,
  paidPerShare: Array.from({ length: hexDay + 1 }, () => 0),
  pools: {},
});

describe("StakePanel helpers (M39, M40, M44)", () => {
  it("resolves canonical ERC-20 decimals for HDRN/ICSA independent of remaining balance (M39)", () => {
    expect(stakeTokenDecimals(1, "HDRN")).toBe(9);
    expect(stakeTokenDecimals(369, "HDRN")).toBe(9);
    expect(stakeTokenDecimals(1, "ICSA")).toBe(9);
    expect(stakeTokenDecimals(369, "ICSA")).toBe(9);
    expect(stakeTokenDecimals(1, "HEX")).toBe(8);
    expect(stakeTokenDecimals(369, "DECI")).toBe(8);
    expect(stakeTokenDecimals(369, "COM")).toBe(12);
  });

  it("rejects decimal inputs like 36.5 and 1,5 while accepting whole numbers and valid thousands grouping (M40)", () => {
    expect(parseStakeDays("36.5")).toBeUndefined();
    expect(parseStakeDays("1.5")).toBeUndefined();
    expect(parseStakeDays("1,5")).toBeUndefined();
    expect(parseStakeDays("55.5")).toBeUndefined();
    expect(parseStakeDays("1.000")).toBeUndefined();
    expect(parseStakeDays("1,0000")).toBeUndefined();
    expect(parseStakeDays("-5")).toBeUndefined();
    expect(parseStakeDays("1e3")).toBeUndefined();
    expect(parseStakeDays("")).toBeUndefined();

    expect(parseStakeDays("365")).toBe(365);
    expect(parseStakeDays(" 365 ")).toBe(365);
    expect(parseStakeDays("5,555", ".")).toBe(5_555);
    expect(parseStakeDays("5 555", ".")).toBe(5_555);
    expect(parseStakeDays("5\u202f555", ",")).toBe(5_555);
    // In comma-decimal locales, never strip commas as thousands separators.
    expect(parseStakeDays("1,000", ",")).toBeUndefined();
  });

  it("computes Communis needed threshold with exact 12-decimal bigint arithmetic (M44)", () => {
    const E12 = 10n ** 12n;
    const ethCom = {
      staked: 40_000_000_000_000n * E12,
      needed: 20_000_000_000_000n * E12,
    };
    // 20,000,000,000,000.001 COM — rounds to exact 20T in float64, but leaves 19,999,999,999,999.999 < 20T on-chain.
    const pastThreshold = 20_000_000_000_000n * E12 + 1_000_000_000n;
    expect(communisFallsBelow(ethCom, pastThreshold)).toBe(true);
    expect(communisFallsBelow(ethCom, 20_000_000_000_000n * E12)).toBe(false);
    // Full withdrawal leaves 0n, so communisBelow doesn't apply.
    expect(communisFallsBelow(ethCom, ethCom.staked)).toBe(false);
    // PulseChain partial withdrawal dropping 55T -> 25T (< 27.5T needed).
    const plsCom = {
      staked: 55_000_000_000_000n * E12,
      needed: 27_500_000_000_000n * E12,
    };
    expect(communisFallsBelow(plsCom, 30_000_000_000_000n * E12)).toBe(true);
  });
});

describe("Bridged copy classification and origin labels (M56, M58b)", () => {
  it("classifies all unprefixed bridged copies and derives origin from BRIDGE_ROUTES", () => {
    for (const symbol of ["WPLS", "PLSX", "INC"]) {
      expect(bridgedOrigin(1, symbol)).toBe(369);
      expect(placeColor(1, symbol)).toContain("color-mix(");
    }
    for (const symbol of ["DAI", "USDC", "WETH"]) {
      expect(bridgedOrigin(369, symbol)).toBe(1);
      expect(placeColor(369, symbol)).toContain("color-mix(");
    }
    // Prefixed copies
    expect(bridgedOrigin(369, "eHEX")).toBe(1);
    expect(bridgedOrigin(1, "pHEX")).toBe(369);
    // Native tokens
    for (const [chainId, symbol] of [
      [1, "DAI"],
      [1, "HEX"],
      [369, "PLSX"],
      [369, "HEX"],
    ] as const) {
      expect(bridgedOrigin(chainId, symbol)).toBeUndefined();
      expect(placeColor(chainId, symbol)).not.toContain("color-mix(");
    }
  });

  it("renders bridged origin labels via useTokenPlace for unprefixed bridged tokens", () => {
    expect(
      renderToStaticMarkup(
        createElement(PlaceProbe, { chainId: 1, symbol: "PLSX" }),
      ),
    ).toBe("<span>Ethereum, from PulseChain</span>");
    expect(
      renderToStaticMarkup(
        createElement(PlaceProbe, { chainId: 369, symbol: "DAI" }),
      ),
    ).toBe("<span>PulseChain, from Ethereum</span>");
    expect(
      renderToStaticMarkup(
        createElement(PlaceProbe, { chainId: 369, symbol: "PLSX" }),
      ),
    ).toBe("<span>PulseChain</span>");
  });
});

describe("BlockNumber stabilizer & formatting (M50a-1)", () => {
  it("suppresses shallow jitter <= 8 blocks, unlatches after 3 lower reads, and rejects poisoned high blocks immediately", () => {
    const stabilize = createBlockStabilizer();
    expect(stabilize(undefined, 20_000_005n)).toBe(20_000_005n);
    // Shallow lag (2 blocks behind) suppressed twice, accepted on 3rd consecutive lower read
    expect(stabilize(20_000_005n, 20_000_003n)).toBe(20_000_005n);
    expect(stabilize(20_000_005n, 20_000_003n)).toBe(20_000_005n);
    expect(stabilize(20_000_005n, 20_000_003n)).toBe(20_000_003n);
    // Poisoned high block followed by honest read (> 8 block drop) unlatches immediately
    expect(stabilize(20_000_003n, 0xffffffffn)).toBe(0xffffffffn);
    expect(stabilize(0xffffffffn, 20_000_006n)).toBe(20_000_006n);
  });

  it("formats bigints exceeding MAX_SAFE_INTEGER without Number overflow", () => {
    const huge = 9_007_199_254_740_993n;
    expect(formatBigBlock(huge, "en-US")).toBe("9,007,199,254,740,993");
    expect(formatBigBlock(0n, "en-US")).toBe("0");
  });
});

describe("RollingText, RollingNumber, RollingDate, and ErrorBoundary (M50a-2/3, M50b-1)", () => {
  it("splits placeholders by regex without truncating on NUL or duplicate placeholders (M50a-3)", () => {
    expect(
      splitPlaceholder(
        "Before {name} middle {other} after {name} end",
        "name",
        {
          other: "a\0b",
        },
      ),
    ).toEqual(["Before ", " middle a\0b after ", " end"]);
    expect(
      splitPlaceholder("Value: {amount} for {days} days", "days", {
        amount: "{days}\0HEX",
      }),
    ).toEqual(["Value: {days}\0HEX for ", " days"]);
  });

  it("handles out-of-range and NaN dates in RollingDate without throwing RangeError (M50a-2)", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 1e20, -1e20]) {
      const html = renderToStaticMarkup(
        createElement(RollingDate, { message: "stakeEnds", day: bad }),
      );
      expect(html).toBe("Ends —");
    }
  });

  it("includes RTL closing isolate suffix in RollingNumber for dust values (M50b-1)", () => {
    const html = renderToStaticMarkup(
      createElement(RollingNumber, {
        value: 0.00001,
        as: "amount",
        before: "+",
        after: " HEX",
      }),
    );
    expect(html).toContain('data-number-flow=""');
    expect(html).toContain("+\u2066&lt;0.0001\u2069 HEX");
  });

  it("renders RollingText cleanly when values contain NUL characters", () => {
    const html = renderToStaticMarkup(
      createElement(RollingText, {
        message: "icosaAdds",
        name: "days",
        value: 90,
        values: { amount: "100\0HDRN" },
        wraps: true,
      }),
    );
    expect(html).toContain("100\0HDRN");
    expect(html).toContain("90");
    expect(html).toContain("days from today");
  });

  it("sets failed state on render exception in PortfolioErrorBoundary (M50a-2)", () => {
    expect(PortfolioErrorBoundary.getDerivedStateFromError()).toEqual({
      failed: true,
    });
  });
});

describe("Portfolio pricing selection, BreakdownRow, and AssetOverview (M53, M54, M73b)", () => {
  it("prefers freshest non-errored snapshots per chain in selectPriceSnapshots (M54)", () => {
    const dai = tokensOn(1).find((t) => t.symbol === "DAI");
    const weth = tokensOn(1).find((t) => t.symbol === "WETH");
    expect(dai).toBeDefined();
    expect(weth).toBeDefined();
    if (!dai || !weth) return;
    const poolAddress = "0x60594a405d53811d3bc4766596efd80fd545a270"; // Uniswap V3 DAI/WETH
    const snap = (sqrtPriceX96: bigint, updatedAt: number): ChainSnapshot => ({
      chainId: 1,
      native: { symbol: "ETH", wrapped: weth.address, balance: 0n },
      balances: new Map([[dai.address, 0n]]),
      pools: new Map([[poolAddress, { sqrtPriceX96, liquidity: 10n ** 18n }]]),
      updatedAt,
    });
    const fresh = snap(1n << 94n, 2_000);
    const stale = snap(1n << 96n, 1_000);
    const erroredNewer = snap(1n << 97n, 3_000);

    const selected = selectPriceSnapshots([
      { query: { data: stale, isError: false, dataUpdatedAt: 1_000 } },
      { query: { data: fresh, isError: false, dataUpdatedAt: 2_000 } },
      { query: { data: erroredNewer, isError: true, dataUpdatedAt: 3_000 } },
    ]);
    expect(selected).toHaveLength(2);
    expect(priceBySymbol(selected)(1, "ETH")).toBe(
      priceBySymbol([fresh])(1, "ETH"),
    );
  });

  it("omits meter bar for zero/negative share in BreakdownRow (M53-A)", () => {
    const negHtml = renderToStaticMarkup(
      createElement(BreakdownRow, {
        asset: { symbol: "HEX", amount: 0, usd: -1e-16, chains: [] },
        total: 100,
      }),
    );
    expect(negHtml).toContain(
      '<span class="breakdown-meter" aria-hidden="true"></span>',
    );
    const zeroHtml = renderToStaticMarkup(
      createElement(BreakdownRow, {
        asset: { symbol: "HEX", amount: 0, usd: 0, chains: [] },
        total: 100,
      }),
    );
    expect(zeroHtml).toContain(
      '<span class="breakdown-meter" aria-hidden="true"></span>',
    );
    const posHtml = renderToStaticMarkup(
      createElement(BreakdownRow, {
        asset: { symbol: "ETH", amount: 1, usd: 100, chains: [] },
        total: 100,
      }),
    );
    expect(posHtml).toContain("width:100%");
  });

  it("gives 0-share AssetOverview chains flexGrow: 1 so .asset-bar does not collapse to 4px (M73b)", () => {
    const html = renderToStaticMarkup(
      createElement(AssetOverview, {
        asset: {
          symbol: "HEX",
          staked: true,
          amount: 0,
          chains: [
            { chainId: 1, symbol: "HEX", amount: 0 },
            { chainId: 369, symbol: "HEX", amount: 0 },
          ],
        },
        parts: [],
      }),
    );
    expect(html).toContain("flex-grow:1");
    expect(html).not.toContain("flex-grow:0");
  });
});

describe("StakeDetail, LoanDeadline, HsiPanel, EndPanel, and MintPanels (M35b, M38, M44, M45, M46a, M46b, G1-4)", () => {
  it("guards whole === 0 in StakeDetail pool share (M35b)", () => {
    const poolStake: Stake = {
      key: "1 pool MAXI",
      owner: ACCOUNT,
      kind: "pool",
      asset: "MAXI",
      chainId: 1,
      status: "active",
      staked: { symbol: "HEX", amount: 10 },
      earned: [],
      raw: {
        id: 1,
        index: 0,
        hearts: 0n,
        shares: 0n,
        lockedDay: 10,
        stakedDays: 100,
        unlockedDay: 0,
      },
    };
    const html = renderWithProviders(
      createElement(StakeDetail, { stake: poolStake, priceOf: noPrice }),
    );
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("Infinity");
    expect(html).toContain("0%");
  });

  it("disables HEX StakePanel submit until useHexToday loads and always displays single-chain network name (M41, M46a)", () => {
    const html = renderWithProviders(
      createElement(StakePanel, {
        account: ACCOUNT,
        symbol: "HEX",
        held: [
          {
            chainId: 369,
            symbol: "HEX",
            decimals: 8,
            balance: 1_000n * 10n ** 8n,
          },
        ],
        own: [],
        priceOf: noPrice,
        onDone: () => {},
      }),
    );
    expect(html).toContain("PulseChain");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);

    const emptyHtml = renderWithProviders(
      createElement(StakePanel, {
        account: ACCOUNT,
        symbol: "HEX",
        held: [],
        own: [],
        priceOf: noPrice,
        onDone: () => {},
      }),
    );
    expect(emptyHtml).toContain("The connected wallet holds none of this.");
  });

  it("caps displayed LoanDeadline at loanTermEnd and warns when loan outlasts stake maturity (M38)", () => {
    const loaned: HsiStake = {
      id: 1,
      index: 0,
      address: HSI_ADDRESS,
      hearts: 1_000n * 10n ** 8n,
      shares: 10n ** 12n,
      lockedDay: 1_800,
      stakedDays: 100,
      unlockedDay: 0,
      mintedDays: 0,
      launchBonus: 0,
      isLoaned: true,
      loan: { startDay: 1_000, loanedDays: 40, payments: 1 },
    };
    // termEnd = 816 + 1000 + 40 = 1856; deadline = 1936; stakeEnd = 1900.
    const html = renderToStaticMarkup(
      createElement(LoanDeadline, { stake: loaned, hexDay: 1_840 }),
    );
    const fmtDate = (day: number) => dayFormat("en").format(hexDate(day));
    expect(html).toContain(fmtDate(1_856));
    expect(html).not.toContain(fmtDate(1_936));
    expect(html).toContain(fmtDate(1_900));
  });

  it("warns about unminted HDRN on HsiPanel borrow, never renders NFT #undefined on unwrap, and exposes Try again on loan errors (G1-4, M46a, M46b-1)", async () => {
    const activeHsi: Extract<Stake, { kind: "hsi" }> = {
      key: "1 hsi 1",
      owner: ACCOUNT,
      kind: "hsi",
      asset: "HEX",
      chainId: 1,
      id: 1,
      status: "active",
      staked: { symbol: "HEX", amount: 1_000 },
      earned: [
        { symbol: "HEX", amount: 50 },
        { symbol: "HDRN", amount: 260_000 },
      ],
      raw: {
        id: 1,
        index: 0,
        address: HSI_ADDRESS,
        hearts: 1_000n * 10n ** 8n,
        shares: 10n ** 12n,
        lockedDay: 1_000,
        stakedDays: 1_000,
        unlockedDay: 0,
        mintedDays: 640,
        launchBonus: 0,
        isLoaned: false,
      },
    };
    const borrowHtml = renderWithProviders(
      createElement(HsiPanel, {
        account: ACCOUNT,
        readOnly: true,
        chosen: { stake: activeHsi, chain: chainStaking(1_900) },
        how: "borrow",
        own: [],
        priceOf: noPrice,
        onDone: () => {},
      }),
    );
    expect(borrowHtml).toContain("260,000 HDRN");
    expect(borrowHtml).toContain("Mint it first to keep it");
    expect(borrowHtml).toContain("disabled");

    // Unwrap with tokenId === undefined must NOT display "NFT #undefined"
    const unwrapHtml = renderWithProviders(
      createElement(HsiPanel, {
        account: ACCOUNT,
        chosen: { stake: activeHsi, chain: chainStaking(1_900) },
        how: "unwrap",
        own: [],
        priceOf: noPrice,
        onDone: () => {},
      }),
    );
    expect(unwrapHtml).not.toContain("NFT #undefined");
    expect(unwrapHtml).toContain("disabled");

    // M46a + M46b-1: HsiPanel surfaces error + interactive "Try again" when useLoan fails (even in readOnly mode).
    const loanedHsi: Extract<Stake, { kind: "hsi" }> = {
      ...activeHsi,
      isLoaned: true,
      raw: {
        ...activeHsi.raw,
        isLoaned: true,
        loan: { startDay: 1_000, loanedDays: 200, payments: 1 },
      },
    };
    const loanClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    await loanClient
      .fetchQuery({
        queryKey: [
          "mintable",
          "loan",
          ACCOUNT,
          loanedHsi.key,
          "repay",
          true,
          0,
          1,
          1_900,
          undefined,
        ],
        queryFn: async (): Promise<unknown> => {
          throw new Error("insufficient hdrn");
        },
      })
      .catch(() => {});
    const loanErrHtml = renderToStaticMarkup(
      createElement(
        WagmiContext,
        { value: liveConfig },
        createElement(
          QueryClientProvider,
          { client: loanClient },
          createElement(HsiPanel, {
            account: ACCOUNT,
            readOnly: true,
            chosen: { stake: loanedHsi, chain: chainStaking(1_900) },
            how: "repay",
            own: [],
            priceOf: noPrice,
            onDone: () => {},
          }),
        ),
      ),
    );
    expect(loanErrHtml).toContain("Could not work out the loan.");
    expect(loanErrHtml).toContain("Try again");
    expect(loanErrHtml).not.toMatch(
      /<button[^>]*class="portfolio-retry"[^>]*disabled/,
    );
    expect(loanErrHtml).toMatch(
      /<button[^>]*class="wallet-action"[^>]*disabled/,
    );
  });

  it("keeps EndPanel AmountField interactive in readOnly mode while disabling only submit, doesn't block Icosa on Communis, and shows known HDRN alongside communis retry (M45a/b, M46b-1/2)", async () => {
    const icosaStake: Stake = {
      key: "1 icosa HDRN",
      owner: ACCOUNT,
      kind: "icosa",
      asset: "HDRN",
      chainId: 1,
      status: "ended",
      staked: { symbol: "HDRN", amount: 1_000 },
      earned: [{ symbol: "ICSA", amount: 5 }],
      raw: {
        kind: "hdrn",
        amount: 1_000n * 10n ** 9n,
        startDay: 100,
        termDay: 100,
        minDays: 30,
        earnedIcsa: 5n * 10n ** 9n,
        earnedHdrn: 0n,
      },
    };
    const activeHtml = renderWithProviders(
      createElement(EndPanel, {
        account: ACCOUNT,
        readOnly: false,
        chosen: { stake: icosaStake, chain: chainStaking(2_000) },
        own: [],
        priceOf: noPrice,
        onDone: () => {},
      }),
    );
    // Icosa does not wait on useMintable/useCommunisMints, so submit is enabled immediately.
    expect(activeHtml).not.toMatch(/<button[^>]*type="submit"[^>]*disabled/);

    const comStake: Extract<Stake, { kind: "communis" }> = {
      key: "369 com",
      owner: ACCOUNT,
      kind: "communis",
      asset: "COM",
      chainId: 369,
      status: "free",
      staked: { symbol: "COM", amount: 55_000_000_000_000 },
      earned: [{ symbol: "COM", amount: 1_000_000_000_000 }],
      raw: {
        staked: 55_000_000_000_000n * 10n ** 12n,
        needed: 27_500_000_000_000n * 10n ** 12n,
        bonusDay: 1_900,
      },
    };
    const readOnlyHtml = renderWithProviders(
      createElement(EndPanel, {
        account: ACCOUNT,
        readOnly: true,
        chosen: { stake: comStake, chain: chainStaking(2_000) },
        own: [],
        priceOf: noPrice,
        onDone: () => {},
      }),
    );
    // Amount fieldset is NOT disabled in readOnly mode, only the submit button is disabled.
    expect(readOnlyHtml).not.toMatch(/<fieldset[^>]*disabled/);
    expect(readOnlyHtml).toMatch(/<button[^>]*type="submit"[^>]*disabled/);

    // M45a: when mintable succeeds with HDRN and communis errors, BOTH known HDRN AND unknown+Try again render.
    const hexStake: Extract<Stake, { kind: "hex" }> = {
      key: "1 hex 42",
      owner: ACCOUNT,
      kind: "hex",
      asset: "HEX",
      chainId: 1,
      id: 42,
      status: "ended",
      staked: { symbol: "HEX", amount: 1_000 },
      earned: [{ symbol: "HEX", amount: 100 }],
      raw: {
        id: 42,
        index: 0,
        hearts: 1_000n * 10n ** 8n,
        shares: 10n ** 12n,
        lockedDay: 100,
        stakedDays: 500,
        unlockedDay: 0,
      },
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    client.setQueryData(
      ["mintable", "hedron", ACCOUNT, ["1 hex 42 0 2000"]],
      new Map([["1 hex 42", 12_345]]),
    );
    await client
      .fetchQuery({
        queryKey: ["stakes", 1, ACCOUNT],
        queryFn: async (): Promise<unknown> => {
          throw new Error("rpc down");
        },
      })
      .catch(() => {});
    await client
      .fetchQuery({
        queryKey: [
          "mintable",
          "communis",
          ACCOUNT,
          ["1 hex 42 2000"],
          ["1:error"],
        ],
        queryFn: async (): Promise<unknown> => {
          throw new Error("rpc down");
        },
      })
      .catch(() => {});
    const partialHtml = renderToStaticMarkup(
      createElement(
        WagmiContext,
        { value: liveConfig },
        createElement(
          QueryClientProvider,
          { client },
          createElement(EndPanel, {
            account: ACCOUNT,
            readOnly: true,
            chosen: { stake: hexStake, chain: chainStaking(2_000) },
            own: [],
            priceOf: noPrice,
            onDone: () => {},
          }),
        ),
      ),
    );
    expect(partialHtml).toContain("12,345 HDRN");
    expect(partialHtml).toContain(
      "We couldn&#x27;t check what this stake can still mint.",
    );
    expect(partialHtml).toContain("Try again");
    // Try again button must NOT be disabled in readOnly mode!
    expect(partialHtml).not.toMatch(
      /<button[^>]*class="portfolio-retry"[^>]*disabled/,
    );

    // M46b-1/2: MintCommunisPanel keeps Keep/Stake SegmentedControl interactive in readOnly mode while disabling mint row buttons.
    const comClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    comClient.setQueryData(["stakes", 1, ACCOUNT], {
      account: ACCOUNT,
      chainId: 1,
      hedronDay: 1_000,
      hex: [],
      hsis: [],
      icosa: [],
      locked: [],
      rewards: [],
      communis: { staked: 0n, needed: 0n, bonusDay: 0 },
    });
    comClient.setQueryData(
      ["mintable", "communis", ACCOUNT, ["1 hex 42 2000"], ["1:0:0:0"]],
      new Map([
        [
          "1 hex 42",
          {
            bonus: "end" as const,
            restake: false,
            amount: 5_000n * 10n ** 12n,
            staking: 1_000n * 10n ** 12n,
          },
        ],
      ]),
    );
    const communisHtml = renderToStaticMarkup(
      createElement(
        WagmiContext,
        { value: liveConfig },
        createElement(
          QueryClientProvider,
          { client: comClient },
          createElement(MintCommunisPanel, {
            account: ACCOUNT,
            readOnly: true,
            stakes: [{ stake: hexStake, chain: chainStaking(2_000) }],
            own: [],
          }),
        ),
      ),
    );
    expect(communisHtml).not.toMatch(/<fieldset class="segments"[^>]*disabled/);
    expect(communisHtml).toMatch(
      /<button[^>]*class="stake stake-choice"[^>]*disabled/,
    );
  });

  it("filters ClaimBonusPanel to communis stakes and distinguishes BASE/TEAM rewards by symbol (M46b-3)", () => {
    const chain = chainStaking(2_000);
    const hexStake: Stake = {
      key: "1 hex 1",
      owner: ACCOUNT,
      kind: "hex",
      asset: "HEX",
      chainId: 1,
      status: "active",
      staked: { symbol: "HEX", amount: 1_000 },
      earned: [{ symbol: "HEX", amount: 10 }],
      raw: {
        id: 1,
        index: 0,
        hearts: 1_000n * 10n ** 8n,
        shares: 10n ** 12n,
        lockedDay: 10,
        stakedDays: 100,
        unlockedDay: 0,
      },
    };
    const bonusHtml = renderWithProviders(
      createElement(ClaimBonusPanel, {
        account: ACCOUNT,
        stakes: [{ stake: hexStake, chain }],
        own: [],
      }),
    );
    expect(bonusHtml).toContain("There is nothing to claim right now.");

    const baseLock: Stake = {
      key: "369 locked BASE 7",
      owner: ACCOUNT,
      kind: "locked",
      asset: "BASE",
      chainId: 369,
      status: "active",
      staked: { symbol: "BASE", amount: 111 },
      earned: [],
      raw: {
        id: 7,
        symbol: "BASE",
        pool: "BASE",
        amount: 111n * 10n ** 8n,
        expiryPeriod: 9,
      },
    };
    const teamLock: Stake = {
      key: "369 locked TEAM 7",
      owner: ACCOUNT,
      kind: "locked",
      asset: "TEAM",
      chainId: 369,
      status: "active",
      staked: { symbol: "TEAM", amount: 222 },
      earned: [],
      raw: {
        id: 7,
        symbol: "TEAM",
        pool: "BASE",
        amount: 222n * 10n ** 8n,
        expiryPeriod: 9,
      },
    };
    const rewardsHtml = renderWithProviders(
      createElement(ClaimRewardsPanel, {
        account: ACCOUNT,
        stakes: [
          { stake: baseLock, chain },
          { stake: teamLock, chain },
        ],
        rewards: [
          {
            chainId: 369,
            symbol: "BASE",
            stakeId: 7,
            period: 7,
            ticker: "HEX",
            amount: 50,
          },
          {
            chainId: 369,
            symbol: "TEAM",
            stakeId: 7,
            period: 7,
            ticker: "HEX",
            amount: 25,
          },
        ],
        own: [],
      }),
    );
    expect(rewardsHtml).toContain("111 BASE");
    expect(rewardsHtml).toContain("222 TEAM");
  });

  it("styles read-only stake previews with data-readonly instead of broken :disabled on div, and skips retrying contract reverts", () => {
    const stakesCss = readFileSync(
      new URL("../src/components/stakes.css", import.meta.url),
      "utf8",
    );
    const stakedScreensTsx = readFileSync(
      new URL("../src/components/staked-screens.tsx", import.meta.url),
      "utf8",
    );
    expect(stakesCss).not.toContain(".stake-preview:disabled");
    expect(stakesCss).toContain(
      ".stake-preview[data-readonly] button:disabled",
    );
    expect(stakesCss).toContain(
      ".stake-preview[data-readonly] .stake-choice:disabled",
    );
    expect(stakedScreensTsx).toContain("data-readonly={readOnly || undefined}");

    const revertCause = new ContractFunctionRevertedError({
      abi: [],
      data: "0x",
      functionName: "mintNative",
    });
    const execErr = new ContractFunctionExecutionError(revertCause, {
      abi: [],
      functionName: "mintNative",
    });
    expect(isContractRevert(revertCause)).toBe(true);
    expect(isContractRevert(execErr)).toBe(true);
    expect(isContractRevert(new Error("RPC timeout"))).toBe(false);
  });

  it("displays attached mintable HDRN and COM on native HEX stakes in list and detail without duplicating HSI HDRN", () => {
    expect(
      mergeEarned(
        [
          { symbol: "HEX", amount: 100 },
          { symbol: "HDRN", amount: 500 },
        ],
        [
          { symbol: "HDRN", amount: 999 },
          { symbol: "COM", amount: 25 },
          { symbol: "ZERO", amount: 0 },
        ],
      ),
    ).toEqual([
      { symbol: "HEX", amount: 100 },
      { symbol: "HDRN", amount: 500 },
      { symbol: "COM", amount: 25 },
    ]);

    const hexStake: Stake = {
      key: `1 ${ACCOUNT} hex HEX 42`,
      owner: ACCOUNT,
      kind: "hex",
      asset: "HEX",
      chainId: 1,
      id: 42,
      staked: { symbol: "HEX", amount: 10_000 },
      earned: [{ symbol: "HEX", amount: 2_500 }],
      tShares: 1.5,
      status: "active",
      start: hexDate(1_000),
      end: hexDate(2_000),
      progress: 0.5,
      raw: {
        id: 42,
        index: 0,
        hearts: 1_000_000_000_000n,
        shares: 1_500_000_000_000n,
        lockedDay: 1_000,
        stakedDays: 1_000,
        unlockedDay: 0,
      },
    };
    const dayOneHexStake: Stake = {
      ...hexStake,
      key: `1 ${ACCOUNT} hex HEX 43`,
      id: 43,
      earned: [],
    };
    const attached = attachedAmountsFor(
      hexStake.key,
      new Map([[hexStake.key, 125_000]]),
      new Map([
        [
          hexStake.key,
          {
            bonus: "start",
            restake: false,
            amount: 320_500_000_000_000n,
            staking: 0n,
          },
        ],
      ]),
    );
    expect(attached).toEqual([
      { symbol: "HDRN", amount: 125_000 },
      { symbol: "COM", amount: 320.5 },
    ]);

    const listHtml = renderWithProviders(
      createElement(StakesList, {
        parts: [
          {
            account: ACCOUNT,
            held: { symbol: "HEX", staked: true, amount: 12_500, chains: [] },
          },
        ],
        stakes: [hexStake, dayOneHexStake],
        attachedByKey: new Map([
          [hexStake.key, attached],
          [dayOneHexStake.key, [{ symbol: "COM", amount: 45 }]],
        ]),
        priceOf: noPrice,
        onChoose: () => {},
      }),
    );
    expect(listHtml).toContain("+2,500 HEX");
    expect(listHtml).toContain("+125,000 HDRN");
    expect(listHtml).toContain("+320.5 COM");
    expect(listHtml).toContain("+45 COM");

    const detailHtml = renderWithProviders(
      createElement(StakeDetail, {
        stake: hexStake,
        chain: chainStaking(1_500),
        attached,
        priceOf: noPrice,
      }),
    );
    expect(detailHtml).toContain("+125,000 HDRN");
    expect(detailHtml).toContain("+320.5 COM");

    // Zero-earned stake without attached tokens omits the Earned row cleanly.
    const emptyRowHtml = renderWithProviders(
      createElement(StakeRow, {
        stake: dayOneHexStake,
        usd: undefined,
      }),
    );
    expect(emptyRowHtml).not.toContain("Earned");
  });

  it("disables MintHedronPanel and shows spinner when a wallet operation is in flight", () => {
    expect(isWalletSending(liveConfig)).toBe(false);

    const stakesCss = readFileSync(
      new URL("../src/components/stakes.css", import.meta.url),
      "utf8",
    );
    const stylesCss = readFileSync(
      new URL("../src/styles.css", import.meta.url),
      "utf8",
    );
    expect(stakesCss).toContain('.stake-choice[aria-busy="true"]:disabled');
    expect(stylesCss).toContain('.wallet-action[aria-busy="true"]:disabled');
    expect(stylesCss).toContain("spinner-rotate");
    expect(stylesCss).toContain("spinner-pulse");
    // Ensure anchor `.wallet-action` (e.g. "View transaction") uses border-box so padding-inline never overflows width: 100%.
    expect(stylesCss).toMatch(
      /\.wallet-action\s*\{[^}]*box-sizing:\s*border-box/,
    );

    // Pre-populate mintable cache and verify MintHedronPanel renders clean non-busy button at rest.
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const hexStake: Stake = {
      key: `1 ${ACCOUNT} hex HEX 42`,
      owner: ACCOUNT,
      kind: "hex",
      asset: "HEX",
      chainId: 1,
      id: 42,
      staked: { symbol: "HEX", amount: 10_000 },
      earned: [{ symbol: "HEX", amount: 2_500 }],
      tShares: 1.5,
      status: "active",
      start: hexDate(1_000),
      end: hexDate(2_000),
      progress: 0.5,
      raw: {
        id: 42,
        index: 0,
        hearts: 1_000_000_000_000n,
        shares: 1_500_000_000_000n,
        lockedDay: 1_000,
        stakedDays: 1_000,
        unlockedDay: 0,
      },
    };
    const chain = chainStaking(1_500);
    client.setQueryData(
      ["mintable", "hedron", ACCOUNT, [`${hexStake.key} 0 1500`]],
      new Map([[hexStake.key, 50_000]]),
    );
    const idleHtml = renderToStaticMarkup(
      createElement(
        WagmiContext,
        { value: liveConfig },
        createElement(
          QueryClientProvider,
          { client },
          createElement(MintHedronPanel, {
            account: ACCOUNT,
            stakes: [{ stake: hexStake, chain }],
            own: [],
          }),
        ),
      ),
    );
    expect(idleHtml).toContain("50,000 HDRN");
    expect(idleHtml).not.toContain('aria-busy="true"');
    expect(idleHtml).not.toContain("icon spinner");
  });

  it("shows each earned asset's dollar value in StakeDetail but not in list StakeRow", () => {
    const hexStake: Stake = {
      key: `1 ${ACCOUNT} hex HEX 838463`,
      owner: ACCOUNT,
      kind: "hex",
      asset: "HEX",
      chainId: 1,
      id: 838463,
      staked: { symbol: "HEX", amount: 120_000 },
      earned: [{ symbol: "HEX", amount: 10_000 }],
      tShares: 4.7,
      status: "ended",
      start: hexDate(1_000),
      end: hexDate(1_800),
      progress: 1,
      raw: {
        id: 838463,
        index: 0,
        hearts: 120_000n * 10n ** 8n,
        shares: 47n * 10n ** 11n,
        lockedDay: 1_000,
        stakedDays: 800,
        unlockedDay: 0,
      },
    };
    const attached = [
      { symbol: "HDRN", amount: 1_000_000 },
      { symbol: "COM", amount: 500_000_000 },
      { symbol: "UNPRICED", amount: 50 },
    ];
    const priceOf: PriceOf = (_chainId, symbol) =>
      symbol === "HEX"
        ? 0.001
        : symbol === "HDRN"
          ? 0.000002
          : symbol === "COM"
            ? 0.00000001
            : undefined;

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const detailHtml = renderToStaticMarkup(
      createElement(
        WagmiContext,
        { value: liveConfig },
        createElement(
          QueryClientProvider,
          { client },
          createElement(StakeDetail, {
            stake: hexStake,
            chain: chainStaking(1_800),
            attached,
            priceOf,
          }),
        ),
      ),
    );
    expect(detailHtml).toContain("+10,000 HEX");
    expect(detailHtml).toContain("$10.00");
    expect(detailHtml).toContain("+1,000,000 HDRN");
    expect(detailHtml).toContain("$2.00");
    expect(detailHtml).toContain("+500,000,000 COM");
    expect(detailHtml).toContain("$5.00");
    expect(detailHtml).toContain("+50 UNPRICED");
    // Unpriced asset omits a USD sub-line.
    expect(detailHtml.match(/stake-earned-usd/g)).toHaveLength(3);

    // Compact list row (without priceOf) keeps earned lines compact with no USD sub-lines.
    const rowHtml = renderToStaticMarkup(
      createElement(
        WagmiContext,
        { value: liveConfig },
        createElement(StakeRow, {
          stake: hexStake,
          usd: 130,
          attached,
          onClick: () => {},
        }),
      ),
    );
    expect(rowHtml).toContain("+10,000 HEX");
    expect(rowHtml).not.toContain("stake-earned-usd");
  });

  it("renders pool shares in AssetPanel as non-interactive rows showing the total pool and share", () => {
    const poolStake: Stake = {
      key: `1 ${ACCOUNT} pool MAXI`,
      owner: ACCOUNT,
      kind: "pool",
      asset: "MAXI",
      chainId: 1,
      status: "active",
      staked: { symbol: "HEX", amount: 500_000 },
      earned: [{ symbol: "HEX", amount: 600_000 }],
      start: hexDate(883),
      end: hexDate(6_438),
      progress: 0.307,
      raw: {
        id: 1,
        index: 0,
        hearts: 250_000_000n * 10n ** 8n,
        shares: 1_000n * 10n ** 12n,
        lockedDay: 883,
        stakedDays: 5_555,
        unlockedDay: 0,
      },
    };
    const asset = {
      symbol: "MAXI",
      amount: 500_000,
      usd: 500,
      chains: [{ chainId: 1, symbol: "MAXI", amount: 500_000, usd: 500 }],
    };
    const html = renderWithProviders(
      createElement(AssetPanel, {
        asset,
        parts: [{ account: ACCOUNT, held: asset }],
        pools: [poolStake],
      }),
    );
    expect(html).not.toContain("<button");
    expect(html).not.toContain("stake-choice");
    expect(html).toContain("500,000 HEX");
    expect(html.match(/The pool&#x27;s stake/g)).toHaveLength(1);
    expect(html).toContain("250,000,000 HEX");
    expect(html.match(/Your part/g)).toHaveLength(1);
    expect(html).toContain("0.2%");
  });

  it("computes and displays pool fair value with discount or premium in AssetPanel", () => {
    const poolStake: Stake = {
      key: `1 ${ACCOUNT} pool MAXI`,
      owner: ACCOUNT,
      kind: "pool",
      asset: "MAXI",
      chainId: 1,
      balance: 100_000,
      staked: { symbol: "HEX", amount: 100_000 },
      earned: [{ symbol: "HEX", amount: 100_000 }],
      status: "active",
      start: hexDate(1_000),
      end: hexDate(6_555),
      progress: 0.3,
      raw: {
        id: 1,
        index: 0,
        hearts: 100_000_000n * 10n ** 8n,
        shares: 10n ** 15n,
        lockedDay: 1_000,
        stakedDays: 5_555,
        unlockedDay: 0,
      },
    };
    const discountPrice: PriceOf = (_chainId, symbol) =>
      symbol === "HEX" ? 0.001 : symbol === "MAXI" ? 0.0012 : undefined;
    const discount = poolFairValue(poolStake, discountPrice);
    expect(discount?.usd).toBeCloseTo(200);
    expect(discount?.spread).toBeCloseTo(-0.4);
    const premiumPrice: PriceOf = (_chainId, symbol) =>
      symbol === "HEX" ? 0.001 : symbol === "MAXI" ? 0.0025 : undefined;
    const premium = poolFairValue(poolStake, premiumPrice);
    expect(premium?.usd).toBeCloseTo(200);
    expect(premium?.spread).toBeCloseTo(0.25);

    const asset = {
      symbol: "MAXI",
      amount: 100_000,
      usd: 120,
      chains: [{ chainId: 1, symbol: "MAXI", amount: 100_000, usd: 120 }],
    };
    const discountHtml = renderWithProviders(
      createElement(AssetPanel, {
        asset,
        parts: [{ account: ACCOUNT, held: asset }],
        pools: [poolStake],
        priceOf: discountPrice,
      }),
    );
    expect(discountHtml).toContain("Fair value");
    expect(discountHtml).toContain("$200.00");
    expect(discountHtml).toContain("40.0% discount");
    expect(discountHtml).toContain("$100.00");

    const premiumHtml = renderWithProviders(
      createElement(AssetPanel, {
        asset,
        parts: [{ account: ACCOUNT, held: asset }],
        pools: [poolStake],
        priceOf: premiumPrice,
      }),
    );
    expect(premiumHtml).toContain("$200.00");
    expect(premiumHtml).toContain("25.0% premium");
  });
});
