import type { ComponentProps } from "react";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { formatAmount, useFormat } from "../lib/format";
import {
  bySoonest,
  poolFairValue,
  type Stake,
  type StakeAmount,
  stakeValue,
} from "../lib/stakes";
import { toWhole } from "../lib/transfer";
import type { PriceOf, WalletPart } from "../lib/valuation";
import { chainName } from "./asset";
import { WalletTag } from "./wallet-tag";
import "./stakes.css";

export const inTokens = ({ symbol, amount }: StakeAmount, lang = "en") =>
  `${formatAmount(amount, lang)} ${symbol}`;

export function useTokens() {
  const fmt = useFormat();
  return (one: StakeAmount) => inTokens(one, fmt.language);
}

/** Icosa and Diamond Hands stakes unlock. HEX stakes end, and cost more the later they are ended. */
function statusKey({ kind, status, staked }: Stake): MessageKey {
  if (kind === "locked" && !staked) return "rewardsLeft";
  if (status === "free") return "freeToWithdraw";
  if (status === "pending") return "stakeStarts";
  if (kind === "locked") return "stakeUnlocksFrom";
  if (kind === "icosa")
    return status === "active" ? "stakeUnlocks" : "stakeUnlocked";
  return status === "active" ? "stakeEnds" : "stakeEnded";
}

/** Combines a stake's base earned amounts with attached mintable tokens (e.g. HDRN, COM) without duplicating symbols. */
export function mergeEarned(
  earned: readonly StakeAmount[],
  attached?: readonly StakeAmount[],
): StakeAmount[] {
  if (!attached?.length) return [...earned];
  const seen = new Set(earned.map(({ symbol }) => symbol));
  const extras = attached.filter(
    ({ symbol, amount }) => amount > 0 && !seen.has(symbol),
  );
  return extras.length > 0 ? [...earned, ...extras] : [...earned];
}

export function StakeRow({
  stake,
  usd,
  attached,
  priceOf,
  onClick,
}: {
  stake: Stake;
  usd: number | undefined;
  /** Additional claimable/mintable tokens attached to this stake (e.g. HDRN, COM). */
  attached?: readonly StakeAmount[];
  /** When set, shows each earned asset's dollar value underneath its token amount. */
  priceOf?: PriceOf;
  /** Makes it a button. */
  onClick?: () => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const tokens = (one: StakeAmount) => inTokens(one, fmt.language);
  const { kind, chainId, tokenId, staked, earned, tShares, status } = stake;
  const visibleEarned = mergeEarned(earned, attached);
  const poolStake =
    stake.kind === "pool" ? toWhole(stake.raw.hearts, 8) : undefined;
  const poolPart =
    poolStake !== undefined
      ? poolStake > 0
        ? (staked?.amount ?? 0) / poolStake
        : 0
      : undefined;
  const fairValue = priceOf ? poolFairValue(stake, priceOf) : undefined;
  const day = status === "pending" ? stake.start : stake.end;
  const nft = tokenId === undefined ? "" : ` #${tokenId}`;
  const name =
    kind === "hsi"
      ? `Hedron HSI${nft}`
      : kind === "icosa" || kind === "nft"
        ? "Icosa"
        : undefined;
  // One that holds only earnings of this asset goes by its name.
  const title = staked
    ? tokens(staked)
    : kind === "nft"
      ? `WAATSA${nft}`
      : (name ?? stake.asset);
  const details = [
    title !== name && name,
    kind === "pool" && t("poolShare"),
    kind === "locked" && stake.asset !== "TEAM" && "Diamond Hands",
    chainName(chainId),
    tShares && t("tShares", { amount: fmt.amount(tShares) }),
    stake.isLoaned && t("loaned"),
  ].filter(Boolean);

  const content = (
    <>
      <span className="stake-line stake-main">
        <span className="stake-amount">{title}</span>
        {usd !== undefined && <span>{fmt.usd(usd)}</span>}
      </span>
      <span className="stake-details">{details.join(" · ")}</span>
      {visibleEarned.length > 0 && (
        <span className="stake-line stake-details">
          <span>{t("earned")}</span>
          <span className="stake-earned">
            {visibleEarned.map((one) => {
              const price = priceOf?.(chainId, one.symbol);
              return (
                <span key={one.symbol} className="stake-earned-item">
                  <span className="stake-earned-amount">+{tokens(one)}</span>
                  {price !== undefined && (
                    <small className="stake-earned-usd">
                      {fmt.usd(one.amount * price)}
                    </small>
                  )}
                </span>
              );
            })}
          </span>
        </span>
      )}
      {fairValue !== undefined && (
        <span className="stake-line stake-details">
          <span>{t("fairValue")}</span>
          <span className="stake-earned">
            <span className="stake-earned-item">
              <span className="stake-fair-value">{fmt.usd(fairValue.usd)}</span>
              {fairValue.spread !== undefined &&
                Math.abs(fairValue.spread) >= 0.0005 && (
                  <small className="stake-earned-usd">
                    {t(fairValue.spread < 0 ? "poolDiscount" : "poolPremium", {
                      share: fmt.share(Math.abs(fairValue.spread)),
                    })}
                  </small>
                )}
            </span>
          </span>
        </span>
      )}
      {poolStake !== undefined && (
        <>
          <span className="stake-line stake-details">
            <span>{t("poolStake")}</span>
            <span className="stake-value">
              {tokens({ symbol: "HEX", amount: poolStake })}
            </span>
          </span>
          <span className="stake-line stake-details">
            <span>{t("poolPart")}</span>
            <span className="stake-value">{fmt.share(poolPart ?? 0)}</span>
          </span>
        </>
      )}
      {status === "active" && stake.progress !== undefined && (
        <span className="stake-bar" aria-hidden="true">
          <span style={{ width: `${stake.progress * 100}%` }} />
        </span>
      )}
      <span className="stake-line stake-details">
        <span>
          {t(statusKey(stake), {
            // Contracts count days in UTC.
            date: day ? fmt.date(day) : "—",
          })}
        </span>
        {status === "active" && stake.progress !== undefined && (
          <span className="stake-progress">{fmt.share(stake.progress)}</span>
        )}
      </span>
      {stake.latePenalty && (
        <span className="stake-late">
          {t("latePenalty", {
            amount: tokens({ symbol: "HEX", amount: stake.latePenalty }),
          })}
        </span>
      )}
    </>
  );

  return onClick ? (
    <li>
      <button type="button" className="stake stake-choice" onClick={onClick}>
        {content}
      </button>
    </li>
  ) : (
    <li className="stake">{content}</li>
  );
}

/** Each wallet's stakes under its name tag, the next to end first. */
export function WalletStakes({
  parts,
  stakes,
  attachedByKey,
  priceOf,
  onChoose,
}: {
  parts: WalletPart[];
  /** Every wallet's. */
  stakes: Stake[];
  /** Attached mintable tokens (e.g. HDRN, COM on native HEX stakes) keyed by `stake.key`. */
  attachedByKey?: ReadonlyMap<string, readonly StakeAmount[]>;
  /** Missing when they have no value of their own. */
  priceOf?: PriceOf;
  /** Missing when stakes are read-only and can't be opened. */
  onChoose?: (stake: Stake) => void;
}) {
  const fmt = useFormat();
  return parts.map(({ account, held: { usd } }) => {
    const own = stakes.filter(({ owner }) => owner === account);
    return (
      own.length > 0 && (
        <div key={account} className="wallet-group">
          <WalletTag address={account}>
            {priceOf && parts.length > 1 && usd !== undefined && fmt.usd(usd)}
          </WalletTag>
          <ul className="stakes">
            {own.sort(bySoonest).map((stake) => (
              <StakeRow
                key={stake.key}
                stake={stake}
                usd={priceOf && stakeValue(stake, priceOf)}
                attached={attachedByKey?.get(stake.key)}
                priceOf={onChoose ? undefined : priceOf}
                onClick={onChoose ? () => onChoose(stake) : undefined}
              />
            ))}
          </ul>
        </div>
      )
    );
  });
}

/** Every stake of a token, by wallet. */
export function StakesList(props: ComponentProps<typeof WalletStakes>) {
  const t = useTranslate();
  const fmt = useFormat();
  const { length } = props.stakes;
  if (length === 0) return <p className="drawer-note">{t("noStakes")}</p>;
  return (
    <section className="stakes-section">
      <h3 className="stakes-title">
        {t("stakes")}
        <span className="stakes-count">{fmt.integer(length)}</span>
      </h3>
      <WalletStakes {...props} />
    </section>
  );
}
