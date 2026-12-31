import NumberFlow from "@number-flow/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { getAddress } from "viem";
import { useConnection, WagmiContext } from "wagmi";
import { useTranslate } from "../i18n";
import { DEMO_ACCOUNT } from "../lib/demo";
import { DOLLARS_FORMAT, formatShare, formatUsd } from "../lib/format";
import { portfolioAccounts, useSnapshots } from "../lib/portfolio-query";
import { queryClient } from "../lib/query-client";
import { useSavedWallets } from "../lib/saved-wallets";
import { denomination, language, mode } from "../lib/settings";
import { portfolioChains } from "../lib/snapshot";
import { useStakes } from "../lib/stake-query";
import { stakedAmounts, stakedHoldings } from "../lib/stakes";
import { tokenColor } from "../lib/token-colors";
import { useHydrated } from "../lib/use-hydrated";
import {
  byValue,
  priceBySymbol,
  type Slice,
  toSlices,
  valuePortfolio,
} from "../lib/valuation";
import { config } from "../lib/wagmi";
import { useTokenPlace } from "./asset";
import { AssetList } from "./asset-list";
import { Transfers } from "./transfers";
import { WalletActions } from "./wallet-actions";
import "./portfolio.css";

const units = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 3,
});

const colorOf = (slice: Slice) =>
  slice.includes ? "var(--other)" : tokenColor(slice.symbol);

function Distribution({ slices }: { slices: Slice[] }) {
  const t = useTranslate();
  const inUnits = denomination.use() === "units";
  // "Other" mixes tokens, so its total is always in dollars.
  const format = ({ usd, amount }: { usd: number; amount?: number }) =>
    inUnits && amount !== undefined ? units.format(amount) : formatUsd(usd);
  const nameOf = ({ symbol, includes }: Slice) =>
    includes ? t("other") : symbol;
  const [active, setActive] = useState<number>();
  const shown = active === undefined ? undefined : slices[active];
  const before = slices
    .slice(0, active ?? 0)
    .reduce((sum, { share }) => sum + share, 0);
  const middle = shown ? (before + shown.share / 2) * 100 : 0;

  return (
    <>
      <div className="portfolio-chart">
        <div className="portfolio-bar">
          {slices.map((slice, index) => (
            <button
              key={slice.symbol}
              type="button"
              className="portfolio-segment"
              style={{
                flexGrow: slice.share,
                background: colorOf(slice),
              }}
              aria-label={`${nameOf(slice)}: ${format(slice)}, ${formatShare(slice.share)}`}
              onPointerEnter={() => setActive(index)}
              onPointerLeave={() => setActive(undefined)}
              onFocus={() => setActive(index)}
              onBlur={() => setActive(undefined)}
            />
          ))}
        </div>
        {shown && (
          <div
            className="portfolio-tooltip"
            // Shifting by the same percentage keeps the tooltip inside the card at both ends.
            style={{ left: `${middle}%`, translate: `-${middle}% 0` }}
          >
            <strong>{format(shown)}</strong>
            <span>
              {nameOf(shown)} ·{" "}
              <span className="portfolio-share">
                {formatShare(shown.share)}
              </span>
            </span>
            {shown.includes?.map((holding) => (
              <span key={holding.symbol} className="portfolio-tooltip-row">
                <span>{holding.symbol}</span>
                <span>{format(holding)}</span>
              </span>
            ))}
          </div>
        )}
      </div>
      <ul className="portfolio-legend">
        {slices.map((slice) => (
          <li key={slice.symbol}>
            <span
              className="portfolio-dot"
              style={{ background: colorOf(slice) }}
            />
            {nameOf(slice)}
            <span className="portfolio-share">
              {inUnits && slice.amount !== undefined
                ? units.format(slice.amount)
                : formatShare(slice.share)}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** The total. Its digits roll whenever it changes. */
function Balance({ usd }: { usd: number }) {
  const tiny = usd > 0 && usd < 0.01;
  return (
    <NumberFlow
      value={tiny ? 0.01 : usd}
      prefix={tiny ? "<" : undefined}
      locales="en-US"
      format={DOLLARS_FORMAT}
    />
  );
}

function PortfolioCard() {
  const t = useTranslate();
  const placeOf = useTokenPlace();
  const chosen = language.use();
  const demo = mode.use() === "demo";
  const connection = useConnection();
  const address = demo ? DEMO_ACCOUNT : connection.address;
  const hydrated = useHydrated();
  const saved = useSavedWallets();
  const accounts = hydrated
    ? portfolioAccounts(address, demo ? [] : saved)
    : [];
  const reads = useSnapshots(accounts);

  const snapshots = reads.flatMap(({ query }) => query.data ?? []);
  const staked = useStakes(accounts, snapshots);
  const priceOf = priceBySymbol(snapshots);
  const all = [
    ...reads.map(({ query, chain }) => ({ query, chainId: chain?.id })),
    ...staked.reads,
  ];
  const failed = portfolioChains.filter(({ id }) =>
    all.some(
      ({ chainId, query }) => chainId === id && query.isError && !query.data,
    ),
  );
  const loading =
    !hydrated ||
    (!demo && connection.status === "reconnecting") ||
    all.some(({ query }) => query.isPending);
  // The card counts everything held of an asset. The list below it has its stakes apart.
  const valuation = valuePortfolio(
    snapshots,
    stakedAmounts(staked.stakes),
    priceOf,
  );
  const assets = [
    ...valuePortfolio(snapshots, [], priceOf).holdings,
    ...stakedHoldings(staked.stakes, priceOf),
  ].sort(byValue);
  const connected = address && getAddress(address);
  const slices = toSlices(valuation);
  // A token can have a price on one chain and none on the other.
  const uncounted = valuation.holdings.flatMap(({ symbol, usd, chains }) => {
    const missing = chains.filter((chain) => chain.usd === undefined);
    if (missing.length === 0) return [];
    return usd === undefined
      ? symbol
      : `${symbol} (${missing.map(placeOf).join("; ")})`;
  });
  const own = reads.flatMap(({ query, account }) =>
    connected && account === connected ? (query.data ?? []) : [],
  );
  // Shows what has loaded so far, so adding a wallet rolls the balance on from the last one.
  const ready = snapshots.length > 0;

  return (
    <>
      <section
        className="portfolio"
        aria-labelledby="portfolio-title"
        aria-busy={loading}
      >
        <div className="portfolio-header">
          <h1 id="portfolio-title">
            {t("balance")}
            {demo && <span className="portfolio-demo">{t("demo")}</span>}
          </h1>
          <strong className="portfolio-balance">
            {ready ? <Balance usd={valuation.total} /> : "—"}
          </strong>
        </div>
        {slices.length > 0 ? (
          <Distribution slices={slices} />
        ) : (
          <>
            <div className="portfolio-bar portfolio-bar-empty" />
            <p className="portfolio-note">
              {loading
                ? t("loading")
                : accounts.length === 0
                  ? t("connectToSee")
                  : ready &&
                    (uncounted.length > 0 ? t("noPrices") : t("noTokens"))}
            </p>
          </>
        )}
        <WalletActions shown={!loading && accounts.length === 0} />
        {ready && uncounted.length > 0 && (
          <p className="portfolio-note">
            {t("notCounted", { symbols: uncounted.join(", ") })}
          </p>
        )}
        {!loading && failed.length > 0 && (
          <p className="portfolio-note" role="alert">
            {t(snapshots.length > 0 ? "loadFailedPartial" : "loadFailed", {
              networks: new Intl.ListFormat(chosen, {
                type: "disjunction",
              }).format(failed.map(({ name }) => name)),
            })}{" "}
            <button
              type="button"
              className="portfolio-retry"
              onClick={() => {
                for (const { query } of all) if (query.isError) query.refetch();
              }}
            >
              {t("tryAgain")}
            </button>
          </p>
        )}
      </section>
      <Transfers accounts={accounts} connected={connected} own={own} />
      <AssetList
        // Starts over, so nothing typed in one mode is left in the other.
        key={demo ? "demo" : "live"}
        assets={assets}
        stakes={staked.stakes}
        priceOf={priceOf}
        accounts={accounts}
        connected={connected}
        own={own}
      />
    </>
  );
}

/** Everything in the connected and saved wallets. It shares the header's wallet connection through the wagmi config. */
export function Portfolio() {
  return (
    // Not WagmiProvider: a second one would reset the connection the header restores.
    <WagmiContext value={config}>
      <QueryClientProvider client={queryClient}>
        <PortfolioCard />
      </QueryClientProvider>
    </WagmiContext>
  );
}
