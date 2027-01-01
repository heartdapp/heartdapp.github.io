import {
  Component,
  type CSSProperties,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { type Address, getAddress } from "viem";
import { useConnection } from "wagmi";
import { useTranslate } from "../i18n";
import { htmlLang } from "../i18n/languages";
import { DEMO_ACCOUNT } from "../lib/demo";
import { type RollingKind, useFormat } from "../lib/format";
import { NetworkProvider, useWagmiReady } from "../lib/network";
import { portfolioAccounts, useSnapshots } from "../lib/portfolio-query";
import { useSavedWallets } from "../lib/saved-wallets";
import { denomination, language, mode } from "../lib/settings";
import { portfolioChains } from "../lib/snapshot";
import { useStakes } from "../lib/stake-query";
import { type Stake, stakedAmounts, stakedHoldings } from "../lib/stakes";
import { tokenColor } from "../lib/token-colors";
import { useHydrated } from "../lib/use-hydrated";
import {
  byValue,
  type ChainAmount,
  type ChainSnapshot,
  type Holding,
  isBridged,
  priceBySymbol,
  type Slice,
  toSlices,
  valuePortfolio,
} from "../lib/valuation";
import { useTokenPlace } from "./asset";
import { AssetList } from "./asset-list";
import { BreakdownScreens } from "./breakdown";
import { DemoBadge } from "./demo-badge";
import { EdgeGlow } from "./edge-glow";
import { FloatingDrawer } from "./floating-drawer";
import { CountUp, RollingNumber } from "./rolling-text";
import { Transfers } from "./transfers";
import { TwapOrders } from "./twap-orders";
import { WalletActions } from "./wallet-actions";
import "./portfolio.css";

const colorOf = (slice: Slice) =>
  slice.includes ? "var(--other)" : tokenColor(slice.symbol);

/** Each place keeps its element whichever token is in it, so a new order slides and recolors instead of starting over. */
const rankOf = ({ includes }: Slice, index: number) =>
  includes ? "other" : index;

function Distribution({
  slices,
  onOpen,
}: {
  slices: Slice[];
  /** Shows every asset. */
  onOpen: () => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const inUnits = denomination.use() === "units";
  // "Other" mixes tokens, so its total is always in dollars.
  const format = ({ usd, amount }: { usd: number; amount?: number }) =>
    inUnits && amount !== undefined ? fmt.compact(amount) : fmt.usd(usd);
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
              key={rankOf(slice, index)}
              type="button"
              className="portfolio-segment"
              style={
                {
                  "--share": slice.share,
                  background: colorOf(slice),
                } as CSSProperties
              }
              aria-label={`${nameOf(slice)}: ${format(slice)}, ${fmt.share(slice.share)}`}
              onPointerEnter={() => setActive(index)}
              onPointerLeave={() => setActive(undefined)}
              onFocus={() => setActive(index)}
              onBlur={() => setActive(undefined)}
              onClick={onOpen}
            />
          ))}
        </div>
        {shown && (
          <div
            className="portfolio-tooltip"
            // Shifting by the same percentage keeps the tooltip inside the card at both ends.
            style={{
              insetInlineStart: `${middle}%`,
              translate: `calc(var(--dir, 1) * -${middle}%) 0`,
            }}
          >
            <strong>{format(shown)}</strong>
            <span>
              {nameOf(shown)} ·{" "}
              <span className="portfolio-share">{fmt.share(shown.share)}</span>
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
        {slices.map((slice, index) => (
          <li
            key={rankOf(slice, index)}
            style={{ "--index": index } as CSSProperties}
          >
            <span
              className="portfolio-dot"
              style={{ background: colorOf(slice) }}
            />
            {nameOf(slice)}
            {inUnits && slice.amount !== undefined ? (
              <LegendNumber
                value={slice.amount}
                as="compact"
                text={fmt.compact(slice.amount)}
              />
            ) : (
              <LegendNumber
                value={slice.share}
                as="share"
                text={fmt.share(slice.share)}
              />
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/** As wide as its final text from the start, so counting up to it moves nothing beside it. */
function LegendNumber({
  text,
  ...number
}: {
  value: number;
  as: RollingKind;
  text: string;
}) {
  return (
    <span className="portfolio-share" style={{ minWidth: `${text.length}ch` }}>
      <CountUp {...number} />
    </span>
  );
}

/** Stakes and the slower network usually follow the first tokens within this time. */
const SPLIT_WAIT_MS = 1_000;

/** Whether everything has loaded, or some of it has and the rest takes too long. The bar fills once, not for each part. */
function useSplitReady(ready: boolean, loading: boolean) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => setLate(true), SPLIT_WAIT_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [ready]);
  return ready && (late || !loading);
}

/** More of the bridge's copies than this are counted, not listed. Hardly any of them has a market. */
const MOST_COPIES = 2;

/** Names whatever has no price, and so isn't in the total. */
function useUncounted(holdings: Holding[]) {
  const t = useTranslate();
  const fmt = useFormat();
  const placeOf = useTokenPlace();
  const missing = ({ chains }: Holding) =>
    chains.filter(({ usd }) => usd === undefined);
  const isCopy = ({ symbol, chainId }: ChainAmount) =>
    isBridged(chainId, symbol);
  const copies = holdings.flatMap(missing).filter(isCopy).length;
  const listsAll = copies <= MOST_COPIES;
  const names = holdings.flatMap((holding) => {
    const { symbol, usd } = holding;
    const places = missing(holding).filter((one) => listsAll || !isCopy(one));
    if (places.length === 0) return [];
    // A token can have a price on one chain and none on the other.
    return usd === undefined
      ? symbol
      : `${symbol} (${places.map(placeOf).join("; ")})`;
  });
  return listsAll
    ? names
    : [...names, t("bridgedTokens", { count: fmt.integer(copies) })];
}

/** Selects the freshest non-errored snapshots per chain for pricing (falling back only if all errored). */
export function selectPriceSnapshots(
  reads: readonly {
    query: {
      data?: ChainSnapshot;
      isError: boolean;
      dataUpdatedAt: number;
    };
  }[],
): ChainSnapshot[] {
  const healthy = new Set<number>();
  for (const { query } of reads) {
    if (query.data && !query.isError) healthy.add(query.data.chainId);
  }
  return reads
    .flatMap(({ query }) => {
      if (!query.data) return [];
      if (query.isError && healthy.has(query.data.chainId)) return [];
      const updatedAt = Math.max(
        query.data.updatedAt ?? 0,
        query.dataUpdatedAt,
      );
      return [{ ...query.data, updatedAt }];
    })
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

function PortfolioCard() {
  const t = useTranslate();
  const chosen = language.use();
  const demo = mode.use() === "demo";
  const connection = useConnection();
  const address = demo ? DEMO_ACCOUNT : connection.address;
  const hydrated = useHydrated();
  const wagmiReady = useWagmiReady();
  const saved = useSavedWallets();
  const accounts = hydrated
    ? portfolioAccounts(address, demo ? [] : saved)
    : [];
  const reads = useSnapshots(accounts);

  const snapshots = reads.flatMap(({ query }) => query.data ?? []);
  const staked = useStakes(accounts, snapshots);
  const priceOf = priceBySymbol(selectPriceSnapshots(reads));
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
    (!demo &&
      (!wagmiReady ||
        connection.status === "reconnecting" ||
        connection.status === "connecting")) ||
    all.some(({ query }) => query.isPending);
  // The card counts everything held of an asset. The list below it has its stakes apart.
  const valuation = valuePortfolio(
    snapshots,
    stakedAmounts(staked.stakes),
    priceOf,
  );
  const assetsOf = (held: ChainSnapshot[], stakes: Stake[]) => [
    ...valuePortfolio(held, [], priceOf).holdings,
    ...stakedHoldings(stakes, priceOf),
  ];
  const assets = assetsOf(snapshots, staked.stakes).sort(byValue);
  const heldBy = (one: Address) =>
    reads.flatMap(({ query, account }) =>
      account === one ? (query.data ?? []) : [],
    );
  const wallets = accounts.map((account) => ({
    account,
    assets: assetsOf(
      heldBy(account),
      staked.stakes.filter(({ owner }) => owner === account),
    ),
  }));
  const connected = address && getAddress(address);
  const slices = toSlices(valuation);
  const uncounted = useUncounted(valuation.holdings);
  const own = connected ? heldBy(connected) : [];
  // Shows what has loaded so far, so adding a wallet rolls the balance on from the last one.
  const ready = snapshots.length > 0;
  const splitReady = useSplitReady(ready, loading);
  const title = (
    <>
      {t("balance")} <DemoBadge />
    </>
  );
  const [breakdown, setBreakdown] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);

  return (
    <>
      <section
        className="portfolio"
        aria-labelledby="portfolio-title"
        aria-busy={loading}
      >
        <div className="portfolio-header">
          <h1 id="portfolio-title">
            {valuation.holdings.length > 0 ? (
              <button
                ref={opener}
                type="button"
                className="portfolio-open"
                aria-haspopup="dialog"
                onClick={() => setBreakdown(true)}
              >
                {title}
              </button>
            ) : (
              title
            )}
          </h1>
          <strong className="portfolio-balance">
            {ready ? <RollingNumber value={valuation.total} as="usd" /> : "—"}
          </strong>
        </div>
        {splitReady && slices.length > 0 ? (
          <Distribution slices={slices} onOpen={() => setBreakdown(true)} />
        ) : (
          <>
            <div className="portfolio-bar portfolio-bar-empty" />
            {(loading ||
              accounts.length === 0 ||
              (ready &&
                (uncounted.length > 0 ||
                  (assets.length === 0 && failed.length === 0)))) && (
              <p className="portfolio-note">
                {loading
                  ? t("loading")
                  : accounts.length === 0
                    ? t("connectToSee")
                    : uncounted.length > 0
                      ? t("noPrices")
                      : t("noTokens")}
              </p>
            )}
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
              networks: new Intl.ListFormat(htmlLang(chosen), {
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
      <FloatingDrawer
        open={breakdown}
        onOpenChange={setBreakdown}
        returnFocus={() => opener.current?.focus({ preventScroll: true })}
      >
        <BreakdownScreens
          title={title}
          valuation={valuation}
          uncounted={uncounted}
        />
      </FloatingDrawer>
      <Transfers accounts={accounts} connected={connected} own={own} />
      <TwapOrders accounts={accounts} connected={connected} own={own} />
      <AssetList
        assets={assets}
        stakes={staked.stakes}
        chains={staked.chains}
        priceOf={priceOf}
        wallets={wallets}
        connected={connected}
        own={own}
      />
    </>
  );
}

function PortfolioError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslate();
  return (
    <section className="portfolio" aria-labelledby="portfolio-title">
      <div className="portfolio-header">
        <h1 id="portfolio-title">
          {t("balance")} <DemoBadge />
        </h1>
        <strong className="portfolio-balance">—</strong>
      </div>
      <div className="portfolio-bar portfolio-bar-empty" />
      <p className="portfolio-note" role="alert">
        {t("loadFailed", {
          networks: portfolioChains.map(({ name }) => name).join(", "),
        })}{" "}
        <button type="button" className="portfolio-retry" onClick={onRetry}>
          {t("tryAgain")}
        </button>
      </p>
    </section>
  );
}

/** Prevents malformed RPC data or render exceptions from unmounting the whole portfolio island. */
export class PortfolioErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (this.state.failed) {
      return (
        <PortfolioError onRetry={() => this.setState({ failed: false })} />
      );
    }
    return this.props.children;
  }
}

/** Everything in the connected and saved wallets. It shares the header's wallet connection through the wagmi config. */
export function Portfolio() {
  return (
    <NetworkProvider>
      <PortfolioErrorBoundary>
        <PortfolioCard />
      </PortfolioErrorBoundary>
      <EdgeGlow />
    </NetworkProvider>
  );
}
