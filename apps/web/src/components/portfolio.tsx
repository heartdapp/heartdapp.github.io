import {
  QueryClient,
  QueryClientProvider,
  useQueries,
} from "@tanstack/react-query";
import { useState, useSyncExternalStore } from "react";
import { useConfig, useConnection, WagmiContext } from "wagmi";
import { portfolioChains, readSnapshot } from "../lib/snapshot";
import { tokenColor } from "../lib/token-colors";
import { type Slice, toSlices, valuePortfolio } from "../lib/valuation";
import { config } from "../lib/wagmi";
import "./portfolio.css";

const REFRESH_MS = 60_000;

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const formatUsd = (usd: number) =>
  usd > 0 && usd < 0.01 ? "<$0.01" : dollars.format(usd);
const formatShare = (share: number) => {
  if (share === 0) return "0%";
  return share < 0.001 ? "<0.1%" : `${(share * 100).toFixed(1)}%`;
};

const colorOf = (slice: Slice) =>
  slice.includes ? "var(--other)" : tokenColor(slice.symbol);

function Distribution({ slices }: { slices: Slice[] }) {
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
              aria-label={`${slice.symbol}: ${formatUsd(slice.usd)}, ${formatShare(slice.share)}`}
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
            <strong>{formatUsd(shown.usd)}</strong>
            <span>
              {shown.symbol} · {formatShare(shown.share)}
            </span>
            {shown.includes?.map(({ symbol, usd }) => (
              <span key={symbol} className="portfolio-tooltip-row">
                <span>{symbol}</span>
                <span>{formatUsd(usd)}</span>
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
            {slice.symbol}
            <span className="portfolio-share">{formatShare(slice.share)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

const noSubscription = () => () => {};

function PortfolioCard() {
  const wagmi = useConfig();
  const { address, status } = useConnection();
  // The static page has no wallet, so the first client render must match that.
  const hydrated = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  const account = hydrated ? address : undefined;
  const queries = useQueries({
    queries: portfolioChains.map((chain) => ({
      queryKey: ["portfolio", chain.id, account],
      queryFn: () => {
        if (!account) throw new Error("No wallet is connected");
        return readSnapshot(wagmi, chain, account);
      },
      enabled: !!account,
      refetchInterval: REFRESH_MS,
    })),
  });

  const snapshots = queries.flatMap(({ data }) => (data ? [data] : []));
  const failed = portfolioChains.filter(
    (_, index) => queries[index]?.isError && !queries[index]?.data,
  );
  const loading =
    !hydrated ||
    status === "reconnecting" ||
    (!!account && queries.some(({ isPending }) => isPending));
  const valuation = valuePortfolio(snapshots);
  const slices = loading ? [] : toSlices(valuation);
  const ready = !!account && !loading && snapshots.length > 0;

  return (
    <section
      className="portfolio"
      aria-labelledby="portfolio-title"
      aria-busy={loading}
    >
      <div className="portfolio-header">
        <h1 id="portfolio-title">Portfolio</h1>
        <p className="portfolio-balance">
          <span>Balance</span>
          <strong>{ready ? formatUsd(valuation.total) : "—"}</strong>
        </p>
      </div>
      {slices.length > 0 ? (
        <Distribution slices={slices} />
      ) : (
        <>
          <div className="portfolio-bar portfolio-bar-empty" />
          <p className="portfolio-note">
            {loading
              ? "Loading…"
              : !account
                ? "Connect a wallet to see your assets."
                : ready &&
                  (valuation.unpriced.length > 0
                    ? "None of this wallet's tokens have a price."
                    : "This wallet holds none of the listed tokens.")}
          </p>
        </>
      )}
      {ready && valuation.unpriced.length > 0 && (
        <p className="portfolio-note">
          Not counted, no price available: {valuation.unpriced.join(", ")}
        </p>
      )}
      {account && !loading && failed.length > 0 && (
        <p className="portfolio-note" role="alert">
          Could not load {failed.map(({ name }) => name).join(" or ")}
          {snapshots.length > 0 && ", so the balance is incomplete"}.{" "}
          <button
            type="button"
            className="portfolio-retry"
            onClick={() => {
              for (const query of queries) if (query.isError) query.refetch();
            }}
          >
            Try again
          </button>
        </p>
      )}
    </section>
  );
}

/** The portfolio summary. It shares the header's wallet connection through the wagmi config. */
export function Portfolio() {
  const [queryClient] = useState(() => new QueryClient());
  return (
    // Not WagmiProvider: a second one would reset the connection the header restores.
    <WagmiContext value={config}>
      <QueryClientProvider client={queryClient}>
        <PortfolioCard />
      </QueryClientProvider>
    </WagmiContext>
  );
}
