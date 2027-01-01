import type { ReactNode } from "react";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { useFormat } from "../lib/format";
import {
  type ChainStaking,
  HEDRON_FIRST_DAY,
  hexDate,
  lockOf,
  nextBonusDay,
  type Stake,
  type StakeAmount,
  stakeValue,
} from "../lib/stakes";
import { toWhole } from "../lib/transfer";
import type { PriceOf } from "../lib/valuation";
import { LoanDeadline } from "./hsi-panel";
import { useDate } from "./stake-action";
import { StakeRow, useTokens } from "./stakes";
import { WalletTag } from "./wallet-tag";

type Fact = [label: MessageKey, value: string];

/** What there is to know about a stake besides what its row says. */
function useFacts(stake: Stake, chain: ChainStaking | undefined): Fact[] {
  const t = useTranslate();
  const fmt = useFormat();
  const tokens = useTokens();
  const dateOf = useDate();
  const hedronDate = (day: number) => dateOf(hexDate(HEDRON_FIRST_DAY + day));
  const { progress = 0 } = stake;
  const daysOf = (served: number, days: number) =>
    t("daysServed", {
      served: fmt.integer(Math.round(served)),
      days: fmt.integer(days),
    });
  const inCom = (amount: bigint) =>
    tokens({ symbol: "COM", amount: toWhole(amount, 12) });

  switch (stake.kind) {
    case "hex":
    case "hsi":
    case "pool": {
      const { raw, start, status, staked } = stake;
      const whole = toWhole(raw.hearts, 8);
      return [
        ...(stake.kind === "pool"
          ? ([
              ["poolStake", tokens({ symbol: "HEX", amount: whole })],
              [
                "poolPart",
                fmt.share(whole > 0 ? (staked?.amount ?? 0) / whole : 0),
              ],
            ] satisfies Fact[])
          : []),
        ...(start !== undefined && status !== "pending"
          ? ([["started", dateOf(start)]] satisfies Fact[])
          : []),
        ["term", daysOf(progress * raw.stakedDays, raw.stakedDays)],
        ...(stake.kind === "hsi"
          ? ([
              ["hedronMinted", daysOf(stake.raw.mintedDays, raw.stakedDays)],
            ] satisfies Fact[])
          : []),
        ["stakeId", String(raw.id)],
      ];
    }
    case "icosa": {
      const { startDay, termDay, minDays } = stake.raw;
      return [
        ["started", hedronDate(startDay)],
        // The term starts over each time.
        ...(termDay === startDay
          ? []
          : ([["lastAdded", hedronDate(termDay)]] satisfies Fact[])),
        ["term", daysOf(progress * minDays, minDays)],
      ];
    }
    case "nft":
      return [["started", hedronDate(stake.raw.startDay)]];
    case "locked": {
      const penalty = Number(lockOf(stake.asset)?.penalty ?? 0n) / 10_000;
      return [
        ["pool", stake.raw.pool],
        ...(stake.status === "active"
          ? ([["penaltyEarly", fmt.percent(penalty)]] satisfies Fact[])
          : []),
      ];
    }
    case "communis": {
      const { raw } = stake;
      const next = chain && nextBonusDay(raw, chain.hexDay);
      return [
        ...(raw.needed > 0n
          ? ([["bonusNeeds", inCom(raw.needed)]] satisfies Fact[])
          : []),
        ...(next
          ? ([["nextBonus", dateOf(hexDate(next))]] satisfies Fact[])
          : []),
      ];
    }
  }
}

/** One stake: whose it is, all there is to know about it, and what can be done with it. */
export function StakeDetail({
  stake,
  chain,
  attached,
  priceOf,
  children,
}: {
  stake: Stake;
  /** What its chain's stakes earn. */
  chain?: ChainStaking;
  /** Attached mintable tokens (e.g. HDRN, COM on native HEX stakes). */
  attached?: readonly StakeAmount[];
  priceOf: PriceOf;
  /** Its actions. */
  children?: ReactNode;
}) {
  const t = useTranslate();
  const facts = useFacts(stake, chain);
  return (
    <>
      <div className="wallet-group">
        <WalletTag address={stake.owner} />
        <ul className="stakes">
          <StakeRow
            stake={stake}
            usd={stakeValue(stake, priceOf)}
            attached={attached}
          />
        </ul>
      </div>
      {facts.length > 0 && (
        <dl className="stake-result">
          {facts.map(([label, value]) => (
            <div key={label} className="stake-fact">
              <dt>{t(label)}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {stake.kind === "communis" && (
        <p className="stake-summary">{t("communisStake")}</p>
      )}
      {stake.kind === "pool" && (
        <p className="stake-summary">{t("poolHolds")}</p>
      )}
      {stake.kind === "hsi" && chain && (
        <LoanDeadline stake={stake.raw} hexDay={chain.hexDay} />
      )}
      {children}
    </>
  );
}
