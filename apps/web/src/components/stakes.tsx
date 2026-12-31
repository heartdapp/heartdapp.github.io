import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { formatAmount, formatShare, formatUsd } from "../lib/format";
import { language } from "../lib/settings";
import {
  bySoonest,
  type Stake,
  type StakeAmount,
  stakeValue,
} from "../lib/stakes";
import type { PriceOf } from "../lib/valuation";
import { chainName } from "./asset";
import "./stakes.css";

export const inTokens = ({ symbol, amount }: StakeAmount) =>
  `${formatAmount(amount)} ${symbol}`;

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

export function StakeRow({
  stake,
  usd,
  onClick,
}: {
  stake: Stake;
  usd: number | undefined;
  /** Makes it a button. */
  onClick?: () => void;
}) {
  const t = useTranslate();
  const chosen = language.use();
  const { kind, chainId, tokenId, staked, earned, tShares, status } = stake;
  const day = status === "pending" ? stake.start : stake.end;
  const nft = tokenId === undefined ? "" : ` #${tokenId}`;
  const name =
    kind === "hsi"
      ? `HSI${nft}`
      : kind === "icosa" || kind === "nft"
        ? "Icosa"
        : undefined;
  // One that holds only earnings of this asset goes by its name.
  const title = staked
    ? inTokens(staked)
    : kind === "nft"
      ? `WAATSA${nft}`
      : (name ?? stake.asset);
  const details = [
    title !== name && name,
    kind === "pool" && t("poolShare"),
    kind === "locked" && stake.asset !== "TEAM" && "Diamond Hands",
    chainName(chainId),
    tShares && t("tShares", { amount: formatAmount(tShares) }),
    stake.isLoaned && t("loaned"),
  ].filter(Boolean);

  const content = (
    <>
      <span className="stake-line stake-main">
        <span className="stake-amount">{title}</span>
        {usd !== undefined && <span>{formatUsd(usd)}</span>}
      </span>
      <span className="stake-details">{details.join(" · ")}</span>
      {earned.length > 0 && (
        <span className="stake-line stake-details">
          <span>{t("earned")}</span>
          <span className="stake-earned">
            {earned.map((one) => (
              <span key={one.symbol}>+{inTokens(one)}</span>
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
            date: day
              ? new Intl.DateTimeFormat(chosen, {
                  dateStyle: "medium",
                  timeZone: "UTC",
                }).format(day)
              : "—",
          })}
        </span>
        {status === "active" && stake.progress !== undefined && (
          <span className="stake-progress">{formatShare(stake.progress)}</span>
        )}
      </span>
      {stake.latePenalty && (
        <span className="stake-late">
          {t("latePenalty", {
            amount: inTokens({ symbol: "HEX", amount: stake.latePenalty }),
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

/** Every stake, the next to end first. */
export function StakesList({
  stakes,
  priceOf,
}: {
  stakes: Stake[];
  priceOf: PriceOf;
}) {
  const t = useTranslate();
  if (stakes.length === 0)
    return <p className="drawer-note">{t("noStakes")}</p>;
  return (
    <section className="stakes-section">
      <h3 className="stakes-title">
        {t("stakes")}
        <span className="stakes-count">{stakes.length}</span>
      </h3>
      <ul className="stakes">
        {stakes.toSorted(bySoonest).map((stake) => (
          <StakeRow
            key={stake.key}
            stake={stake}
            usd={stakeValue(stake, priceOf)}
          />
        ))}
      </ul>
    </section>
  );
}
