import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { formatAmount, formatShare, formatUsd } from "../lib/format";
import { language } from "../lib/settings";
import type { AssetStakes } from "../lib/stake-query";
import {
  type Stake,
  type StakeAmount,
  stakeValue,
  totalStaked,
} from "../lib/stakes";
import type { PriceOf } from "../lib/valuation";
import { chainName } from "./asset";
import { ForwardIcon } from "./icons";
import "./stakes.css";

export const inTokens = ({ symbol, amount }: StakeAmount) =>
  `${formatAmount(amount)} ${symbol}`;

/** Whether an asset has stakes, and how much of it they hold. Opens the list of them. */
export function StakesCard({
  symbol,
  stakes: { stakes, loading, failed, retry },
  priceOf,
  onOpen,
}: {
  symbol: string;
  stakes: AssetStakes;
  priceOf: PriceOf;
  onOpen: () => void;
}) {
  const t = useTranslate();
  const chosen = language.use();
  const total = totalStaked(symbol, stakes, priceOf);
  const none = stakes.length === 0;
  const content = (
    <>
      <span className="stakes-title">
        {t("stakes")}
        {!(none && (loading || failed.length > 0)) && (
          <span className="stakes-count">{stakes.length}</span>
        )}
        {!none && <ForwardIcon />}
      </span>
      {none ? (
        failed.length === 0 && (
          <span className="stakes-note">
            {t(loading ? "loading" : "noStakes")}
          </span>
        )
      ) : (
        <span className="stake-line">
          <span className="stake-amount">{inTokens(total)}</span>
          {total.usd !== undefined && <span>{formatUsd(total.usd)}</span>}
        </span>
      )}
    </>
  );

  return (
    <>
      {none ? (
        <section className="stakes-card">{content}</section>
      ) : (
        <button type="button" className="stakes-card" onClick={onOpen}>
          {content}
        </button>
      )}
      {failed.length > 0 && (
        <p className="stakes-failed" role="alert">
          {t("stakesFailed", {
            networks: new Intl.ListFormat(chosen, {
              type: "disjunction",
            }).format(failed),
          })}{" "}
          <button type="button" className="portfolio-retry" onClick={retry}>
            {t("tryAgain")}
          </button>
        </p>
      )}
    </>
  );
}

/** Icosa and Diamond Hands stakes unlock. HEX stakes end, and cost more the later they are ended. */
function statusKey({ kind, status }: Stake): MessageKey {
  if (status === "free") return "freeToWithdraw";
  if (status === "pending") return "stakeStarts";
  if (kind === "locked") return "stakeUnlocksFrom";
  if (kind === "icosa")
    return status === "active" ? "stakeUnlocks" : "stakeUnlocked";
  return status === "active" ? "stakeEnds" : "stakeEnded";
}

function StakeRow({ stake, usd }: { stake: Stake; usd: number | undefined }) {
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
      : name;
  const details = [
    title !== name && name,
    kind === "pool" && t("poolShare"),
    kind === "locked" && staked?.symbol !== "TEAM" && "Diamond Hands",
    chainName(chainId),
    tShares && t("tShares", { amount: formatAmount(tShares) }),
    stake.isLoaned && t("loaned"),
  ].filter(Boolean);

  return (
    <li className="stake">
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
    </li>
  );
}

/** Every stake, the next to end first. */
export function StakesPanel({
  stakes,
  priceOf,
}: {
  stakes: Stake[];
  priceOf: PriceOf;
}) {
  return (
    <ul className="stakes">
      {stakes.map((stake) => (
        <StakeRow
          key={stake.key}
          stake={stake}
          usd={stakeValue(stake, priceOf)}
        />
      ))}
    </ul>
  );
}
