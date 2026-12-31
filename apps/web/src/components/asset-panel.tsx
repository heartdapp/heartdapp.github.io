import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { formatAmount, formatShare, formatUsd } from "../lib/format";
import { denomination } from "../lib/settings";
import { portfolioChains } from "../lib/snapshot";
import type { AssetStakes } from "../lib/stake-query";
import { tokenColor } from "../lib/token-colors";
import type { Holding, PriceOf } from "../lib/valuation";
import { AssetSummary, chainName } from "./asset";
import { StakesCard } from "./stakes";

/** A chain has the color of its own coin. */
const chainColor = (chainId: number) =>
  tokenColor(portfolioChains.find(({ id }) => id === chainId)?.symbol ?? "");

export function AssetPanel({
  asset,
  stakes,
  priceOf,
  canSend,
  whyNot,
  onStakes,
  onSend,
  onReceive,
}: {
  asset: Holding;
  /** Missing when the asset can't be staked. */
  stakes: AssetStakes | undefined;
  priceOf: PriceOf;
  canSend: boolean;
  /** Said when it cannot be sent. */
  whyNot: MessageKey | undefined;
  onStakes: () => void;
  onSend: () => void;
  onReceive: () => void;
}) {
  const t = useTranslate();
  const inUnits = denomination.use() === "units";
  const { usd: totalUsd, amount: total } = asset;
  // By value, or by amount when a chain has no price.
  const byValue =
    totalUsd && asset.chains.every(({ usd }) => usd !== undefined);
  const chains = asset.chains
    .map(({ chainId, amount, usd }) => ({
      chainId,
      share: byValue ? (usd ?? 0) / totalUsd : total && amount / total,
      text:
        usd === undefined || inUnits ? formatAmount(amount) : formatUsd(usd),
    }))
    .sort((a, b) => b.share - a.share);

  return (
    <>
      <div className="asset asset-card">
        <AssetSummary asset={asset} />
      </div>
      {chains.length > 0 && (
        <section className="asset-chains">
          <h3>
            {t("chains")}
            <span>{chains.length}</span>
          </h3>
          <div className="asset-bar" aria-hidden="true">
            {chains.map(({ chainId, share }) => (
              <span
                key={chainId}
                style={{ flexGrow: share, background: chainColor(chainId) }}
              />
            ))}
          </div>
          <ul>
            {chains.map(({ chainId, share, text }) => (
              <li key={chainId}>
                <span
                  className="asset-dot"
                  style={{ background: chainColor(chainId) }}
                />
                {chainName(chainId)}
                <span className="asset-share">{formatShare(share)}</span>
                <span className="asset-chain-value">{text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {stakes && (
        <StakesCard
          symbol={asset.symbol}
          stakes={stakes}
          priceOf={priceOf}
          onOpen={onStakes}
        />
      )}
      <div className="asset-actions">
        <button
          type="button"
          className="wallet-action"
          disabled={!canSend}
          aria-describedby={!canSend && whyNot ? "send-why-not" : undefined}
          onClick={onSend}
        >
          {t("send")}
        </button>
        <button type="button" className="wallet-action" onClick={onReceive}>
          {t("receive")}
        </button>
      </div>
      {!canSend && whyNot && (
        <p id="send-why-not" className="pairing-hint">
          {t(whyNot)}
        </p>
      )}
    </>
  );
}
