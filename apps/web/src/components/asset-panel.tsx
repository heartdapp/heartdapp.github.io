import type { ReactNode } from "react";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { useFormat } from "../lib/format";
import { denomination } from "../lib/settings";
import { portfolioChains } from "../lib/snapshot";
import type { Stake } from "../lib/stakes";
import { tokenColor } from "../lib/token-colors";
import {
  type ChainAmount,
  type Holding,
  isBridged,
  type PriceOf,
  type WalletPart,
} from "../lib/valuation";
import { AssetSummary, useTokenPlace } from "./asset";
import { WalletStakes } from "./stakes";
import { WalletTag } from "./wallet-tag";

/** A chain has the color of its own coin. A copy from the other chain has a paler one. */
export function placeColor(chainId: number, symbol: string) {
  const color = tokenColor(
    portfolioChains.find(({ id }) => id === chainId)?.symbol ?? "",
  );
  return isBridged(chainId, symbol)
    ? `color-mix(in oklab, ${color} 45%, var(--card))`
    : color;
}

/** An asset, how it is split between the chains, and what each wallet has of it on them. */
export function AssetOverview({
  asset,
  parts,
}: {
  asset: Holding;
  parts: WalletPart[];
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const placeOf = useTokenPlace();
  const inUnits = denomination.use() === "units";
  const { usd: totalUsd, amount: total, chains } = asset;
  // By value, or by amount when some of it has no price.
  const byValue =
    totalUsd !== undefined &&
    totalUsd > 0 &&
    chains.every(({ usd }) => usd !== undefined);
  const shareOf = ({ usd = 0, amount }: ChainAmount) => {
    const raw = byValue ? usd / totalUsd : total > 0 ? amount / total : 0;
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  };
  const largestFirst = (amounts: ChainAmount[]) =>
    amounts
      .map((one) => ({
        ...one,
        key: `${one.chainId} ${one.symbol}`,
        color: placeColor(one.chainId, one.symbol),
        share: shareOf(one),
      }))
      .sort((a, b) => b.share - a.share);
  const textOf = ({ usd, amount }: { usd?: number; amount: number }) =>
    usd === undefined || inUnits ? fmt.amount(amount) : fmt.usd(usd);
  const barChains = largestFirst(chains);
  const hasShare = barChains.some(({ share }) => share > 0);

  return (
    <>
      <div className="asset asset-card">
        <AssetSummary asset={asset} />
      </div>
      {chains.length > 0 && (
        <section className="asset-chains">
          <h3>
            {t("chains")}
            <span>
              {fmt.integer(new Set(chains.map((one) => one.chainId)).size)}
            </span>
          </h3>
          <div className="asset-bar" aria-hidden="true">
            {barChains.map(({ key, share, color }) => (
              <span
                key={key}
                style={{
                  flexGrow: hasShare ? share * 1000 : 1,
                  background: color,
                }}
              />
            ))}
          </div>
          {parts.map(({ account, held }) => (
            <div key={account} className="wallet-group">
              <WalletTag address={account}>
                {parts.length > 1 && textOf(held)}
              </WalletTag>
              <ul>
                {largestFirst(held.chains).map(({ key, share, ...one }) => (
                  <li key={key}>
                    <span
                      className="asset-dot"
                      style={{ background: one.color }}
                    />
                    {placeOf(one)}
                    <span className="asset-share">{fmt.share(share)}</span>
                    <span className="asset-chain-value">{textOf(one)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

export interface AssetAction {
  label: MessageKey;
  /** Missing when it isn't possible now. */
  onClick: (() => void) | undefined;
  /** Said when it isn't possible. */
  whyNot?: MessageKey;
}

/** What can be done with an asset. */
export function AssetActions({ actions }: { actions: AssetAction[] }) {
  const t = useTranslate();
  const reasons = new Set(
    actions.flatMap(({ onClick, whyNot }) =>
      onClick || !whyNot ? [] : [whyNot],
    ),
  );
  return (
    <>
      <div className="asset-actions">
        {actions.map(({ label, onClick, whyNot }) => (
          <button
            key={label}
            type="button"
            className="wallet-action"
            disabled={!onClick}
            aria-describedby={onClick || !whyNot ? undefined : `not-${whyNot}`}
            onClick={onClick}
          >
            {t(label)}
          </button>
        ))}
      </div>
      {[...reasons].map((reason) => (
        <p key={reason} id={`not-${reason}`} className="pairing-hint">
          {t(reason)}
        </p>
      ))}
    </>
  );
}

/** A token's balance, and what can be done with it. */
export function AssetPanel({
  asset,
  parts,
  pools,
  priceOf,
  children,
}: {
  asset: Holding;
  parts: WalletPart[];
  /** The part of its pool's stake that each wallet's Maximus tokens stand for, on each chain. */
  pools: Stake[];
  priceOf?: PriceOf;
  /** Its actions. */
  children?: ReactNode;
}) {
  const t = useTranslate();
  return (
    <>
      <AssetOverview asset={asset} parts={parts} />
      {pools.length > 0 && (
        <section className="stakes-section">
          <h3 className="stakes-title">{t("pool")}</h3>
          <WalletStakes parts={parts} stakes={pools} priceOf={priceOf} />
        </section>
      )}
      {children}
    </>
  );
}
