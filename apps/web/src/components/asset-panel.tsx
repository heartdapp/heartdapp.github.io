import type { ReactNode } from "react";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { formatAmount, formatShare, formatUsd } from "../lib/format";
import { denomination } from "../lib/settings";
import { portfolioChains } from "../lib/snapshot";
import { type Stake, stakeValue } from "../lib/stakes";
import { tokenColor } from "../lib/token-colors";
import { assetOf, type Holding, type PriceOf } from "../lib/valuation";
import { AssetSummary, useTokenPlace } from "./asset";
import { StakeRow } from "./stakes";

/** A chain has the color of its own coin. A copy from the other chain has a paler one. */
function placeColor(chainId: number, symbol: string) {
  const color = tokenColor(
    portfolioChains.find(({ id }) => id === chainId)?.symbol ?? "",
  );
  return assetOf(symbol) === symbol
    ? color
    : `color-mix(in oklab, ${color} 45%, var(--card))`;
}

/** An asset, and how it is split between the chains. */
export function AssetOverview({ asset }: { asset: Holding }) {
  const t = useTranslate();
  const placeOf = useTokenPlace();
  const inUnits = denomination.use() === "units";
  const { usd: totalUsd, amount: total } = asset;
  // By value, or by amount when some of it has no price.
  const byValue =
    totalUsd && asset.chains.every(({ usd }) => usd !== undefined);
  const parts = asset.chains
    .map((part) => ({
      key: `${part.chainId} ${part.symbol}`,
      place: placeOf(part),
      color: placeColor(part.chainId, part.symbol),
      share: byValue
        ? (part.usd ?? 0) / totalUsd
        : total && part.amount / total,
      text:
        part.usd === undefined || inUnits
          ? formatAmount(part.amount)
          : formatUsd(part.usd),
    }))
    .sort((a, b) => b.share - a.share);

  return (
    <>
      <div className="asset asset-card">
        <AssetSummary asset={asset} />
      </div>
      {parts.length > 0 && (
        <section className="asset-chains">
          <h3>
            {t("chains")}
            <span>{new Set(asset.chains.map((one) => one.chainId)).size}</span>
          </h3>
          <div className="asset-bar" aria-hidden="true">
            {parts.map(({ key, share, color }) => (
              <span key={key} style={{ flexGrow: share, background: color }} />
            ))}
          </div>
          <ul>
            {parts.map(({ key, place, color, share, text }) => (
              <li key={key}>
                <span className="asset-dot" style={{ background: color }} />
                {place}
                <span className="asset-share">{formatShare(share)}</span>
                <span className="asset-chain-value">{text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export interface AssetAction {
  label: MessageKey;
  /** Missing when it isn't possible now. */
  onClick: (() => void) | undefined;
}

/** What can be done with an asset, side by side. */
export function AssetActions({
  actions,
  whyNot,
}: {
  actions: AssetAction[];
  /** Said when one of them isn't possible. */
  whyNot: MessageKey | undefined;
}) {
  const t = useTranslate();
  const said = whyNot && actions.some(({ onClick }) => !onClick);
  return (
    <>
      <div className="asset-actions">
        {actions.map(({ label, onClick }) => (
          <button
            key={label}
            type="button"
            className="wallet-action"
            disabled={!onClick}
            aria-describedby={said && !onClick ? "asset-why-not" : undefined}
            onClick={onClick}
          >
            {t(label)}
          </button>
        ))}
      </div>
      {said && (
        <p id="asset-why-not" className="pairing-hint">
          {t(whyNot)}
        </p>
      )}
    </>
  );
}

/** A token's balance, and what can be done with it. */
export function AssetPanel({
  asset,
  pools,
  priceOf,
  children,
}: {
  asset: Holding;
  /** The part of its pool's stake that a Maximus token stands for, on each chain. */
  pools: Stake[];
  priceOf: PriceOf;
  /** Its actions. */
  children: ReactNode;
}) {
  return (
    <>
      <AssetOverview asset={asset} />
      {pools.length > 0 && (
        <ul className="stakes">
          {pools.map((stake) => (
            <StakeRow
              key={stake.key}
              stake={stake}
              usd={stakeValue(stake, priceOf)}
            />
          ))}
        </ul>
      )}
      {children}
    </>
  );
}
