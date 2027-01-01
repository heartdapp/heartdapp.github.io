import type { ComponentProps } from "react";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { formatAmount, useFormat } from "../lib/format";
import {
  bySoonest,
  type Stake,
  type StakeAmount,
  stakeValue,
} from "../lib/stakes";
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
  onClick,
}: {
  stake: Stake;
  usd: number | undefined;
  /** Additional claimable/mintable tokens attached to this stake (e.g. HDRN, COM). */
  attached?: readonly StakeAmount[];
  /** Makes it a button. */
  onClick?: () => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const tokens = (one: StakeAmount) => inTokens(one, fmt.language);
  const { kind, chainId, tokenId, staked, earned, tShares, status } = stake;
  const visibleEarned = mergeEarned(earned, attached);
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
            {visibleEarned.map((one) => (
              <span key={one.symbol}>+{tokens(one)}</span>
            ))}
          </span>
        </span>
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
  onChoose: (stake: Stake) => void;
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
                onClick={() => onChoose(stake)}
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
