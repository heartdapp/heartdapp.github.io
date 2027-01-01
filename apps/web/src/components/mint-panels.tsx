import { type ReactNode, useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { renewal, type StakeAction } from "../lib/stake-actions";
import {
  type OwnStake,
  useCommunisMints,
  useMintable,
} from "../lib/stake-query";
import {
  hexDate,
  type LockReward,
  nextPeriod,
  type StakeAmount,
  unlockDay,
} from "../lib/stakes";
import { toWhole } from "../lib/transfer";
import type { ChainSnapshot } from "../lib/valuation";
import { chainName } from "./asset";
import { GasNote } from "./gas-note";
import { Spinner } from "./icons";
import { SegmentedControl } from "./segmented-control";
import { ActionError, useDate, useStakeAction } from "./stake-action";
import { useTokens } from "./stakes";
import { TransactionStatus } from "./transaction-status";

interface ActionRow {
  key: string;
  action: StakeAction;
  /** What it is about, such as what it mints. */
  amount: StakeAmount;
  /** What pressing it does. */
  label: MessageKey;
  /** Said once it is done. */
  done: MessageKey;
  details: (string | false | undefined)[];
}

/** Actions that need no more than a press, each its own transaction. */
function ActionList({
  account,
  sender,
  readOnly = false,
  own,
  rows,
  hint,
  empty,
  header,
  onDone,
}: {
  account: Address;
  sender?: Address;
  readOnly?: boolean;
  own: ChainSnapshot[];
  rows: ActionRow[];
  hint: string;
  /** Said when there are none. */
  empty: MessageKey;
  /** Rendered above the list when rows are shown, hidden on TransactionStatus. */
  header?: (isPending: boolean) => ReactNode;
  /** Leave it out to go back to the list, for what is left of it. */
  onDone?: () => void;
}) {
  const t = useTranslate();
  const tokens = useTokens();
  const { mutate, isPending, isSuccess, error, sent, reset, waitingFor } =
    useStakeAction(readOnly ? undefined : (sender ?? account));
  // Kept as it was pressed, because its row is gone once it is done.
  const [pressed, setPressed] = useState<ActionRow>();
  // Keeps just-submitted rows hidden until the stakes query refetches and drops them.
  const [submitted, setSubmitted] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const rowKeys = new Set(rows.map((row) => row.key));
  const activeSubmitted = [...submitted].filter((key) => rowKeys.has(key));
  if (activeSubmitted.length !== submitted.size) {
    setSubmitted(new Set(activeSubmitted));
  }
  const visibleRows = rows.filter((row) => !submitted.has(row.key));

  if (sent && pressed) {
    return (
      <TransactionStatus
        chainId={sent.request.chainId}
        hash={sent.hash}
        isSuccess={isSuccess}
        error={error}
        done={t(pressed.done)}
        onDone={() => {
          if (!error) {
            setSubmitted((prev) => new Set(prev).add(pressed.key));
          }
          setPressed(undefined);
          reset();
          onDone?.();
        }}
      >
        <span className="sent-detail">{tokens(pressed.amount)}</span>
      </TransactionStatus>
    );
  }
  if (visibleRows.length === 0)
    return <p className="drawer-note">{t(empty)}</p>;

  return (
    <>
      {header?.(isPending)}
      <p className="pairing-hint">{hint}</p>
      {isPending && !pressed && visibleRows.length > 1 && (
        <p className="pairing-hint pending-hint" aria-live="polite">
          <Spinner />
          {waitingFor()}
        </p>
      )}
      <ActionError error={error} />
      {[...new Set(visibleRows.map(({ action }) => action.chainId))].map(
        (chainId) => (
          <GasNote key={chainId} chainId={chainId} own={own} />
        ),
      )}
      <ul className="stakes">
        {visibleRows.map((row) => {
          const isRowPending =
            isPending &&
            (pressed?.key === row.key ||
              (!pressed && visibleRows.length === 1));
          return (
            <li key={row.key}>
              <button
                type="button"
                className="stake stake-choice"
                disabled={readOnly || isPending}
                aria-busy={isRowPending || undefined}
                onClick={() => {
                  if (readOnly || isPending) return;
                  setPressed(row);
                  mutate(row.action);
                }}
              >
                <span className="stake-line stake-main">
                  <span className="stake-amount">{tokens(row.amount)}</span>
                  <span className="stake-claim">
                    {isRowPending && <Spinner />}
                    {isRowPending ? waitingFor() : t(row.label)}
                  </span>
                </span>
                <span className="stake-details">
                  {row.details.filter(Boolean).join(" · ")}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** Shown while what can be minted is still being read, or couldn't be. */
function MintsUnread({
  isError,
  refetch,
}: {
  isError: boolean;
  refetch: () => void;
}) {
  const t = useTranslate();
  if (!isError) return <p className="drawer-note">{t("loading")}</p>;
  return (
    <p className="drawer-note">
      {t("mintsFailed")}{" "}
      <button type="button" className="portfolio-retry" onClick={refetch}>
        {t("tryAgain")}
      </button>
    </p>
  );
}

const largestFirst = (a: ActionRow, b: ActionRow) =>
  b.amount.amount - a.amount.amount;

interface PanelProps {
  account: Address;
  /** Connected wallet allowed to sign; omitted in preview/read-only mode. */
  sender?: Address;
  readOnly?: boolean;
  /** The connected wallet's own stakes. */
  stakes: OwnStake[];
  own: ChainSnapshot[];
}
type OnceProps = PanelProps & { onDone?: () => void };

/** Mints the HDRN that HEX stakes have earned. */
export function MintHedronPanel({
  account,
  sender,
  readOnly,
  stakes,
  own,
  onDone,
}: OnceProps) {
  const t = useTranslate();
  const tokens = useTokens();
  const { data, isError, refetch } = useMintable(account, stakes);
  if (!data) return <MintsUnread isError={isError} refetch={refetch} />;
  const rows = stakes.flatMap(({ stake }): ActionRow[] => {
    const amount = data.get(stake.key);
    if (!amount || (stake.kind !== "hex" && stake.kind !== "hsi")) return [];
    return [
      {
        key: stake.key,
        action: { type: "hedron", chainId: stake.chainId, stake },
        amount: { symbol: "HDRN", amount },
        label: "mint",
        done: "minted",
        details: [
          stake.staked && tokens(stake.staked),
          stake.kind === "hsi" && "HSI",
          chainName(stake.chainId),
        ],
      },
    ];
  });
  return (
    <ActionList
      account={account}
      sender={sender}
      readOnly={readOnly}
      own={own}
      rows={rows.sort(largestFirst)}
      hint={t("mintHint")}
      empty="nothingToMint"
      onDone={onDone}
    />
  );
}

/** Mints the COM that HEX stakes can, and stakes it if that is wanted. */
export function MintCommunisPanel({
  account,
  sender,
  readOnly,
  stakes,
  own,
  onDone,
}: OnceProps) {
  const t = useTranslate();
  const tokens = useTokens();
  const [staking, setStaking] = useState(false);
  const { data, isError, refetch } = useCommunisMints(account, stakes);
  if (!data) return <MintsUnread isError={isError} refetch={refetch} />;
  const com = (amount: bigint) => ({
    symbol: "COM",
    amount: toWhole(amount, 12),
  });
  const rows = stakes.flatMap(({ stake }): ActionRow[] => {
    const mint = data.get(stake.key);
    if (!mint || stake.kind !== "hex") return [];
    return [
      {
        key: stake.key,
        action: {
          type: "communis",
          chainId: stake.chainId,
          stake,
          mint,
          staking: staking ? mint.amount : mint.staking,
        },
        amount: com(mint.amount),
        label: staking ? "mintAndStake" : "mint",
        done: "minted",
        details: [
          stake.staked && tokens(stake.staked),
          chainName(stake.chainId),
          t(
            mint.bonus === "end"
              ? "endBonus"
              : mint.restake
                ? "restakeBonus"
                : "startBonus",
          ),
          !staking &&
            mint.staking > 0n &&
            t("communisMust", { amount: tokens(com(mint.staking)) }),
        ],
      },
    ];
  });
  return (
    <ActionList
      account={account}
      sender={sender}
      readOnly={readOnly}
      own={own}
      rows={rows.sort(largestFirst)}
      hint={t(staking ? "communisStake" : "mintHint")}
      empty="nothingToMint"
      header={(isPending) => (
        <SegmentedControl
          label="COM"
          options={[
            { value: "keep", label: t("keep") },
            { value: "stake", label: t("stake") },
          ]}
          value={staking ? "stake" : "keep"}
          disabled={isPending}
          onChange={(choice) => setStaking(choice === "stake")}
        />
      )}
      onDone={onDone}
    />
  );
}

/** Claims what staked COM has earned. */
export function ClaimBonusPanel({
  account,
  sender,
  readOnly,
  stakes,
  own,
  onDone,
}: OnceProps) {
  const t = useTranslate();
  const tokens = useTokens();
  const rows = stakes.flatMap(({ stake }): ActionRow[] =>
    stake.kind === "communis" && stake.earned[0]
      ? [
          {
            key: stake.key,
            action: { type: "bonus", chainId: stake.chainId },
            amount: stake.earned[0],
            label: "claim",
            done: "claimed",
            details: [
              stake.staked && tokens(stake.staked),
              chainName(stake.chainId),
            ],
          },
        ]
      : [],
  );
  return (
    <ActionList
      account={account}
      sender={sender}
      readOnly={readOnly}
      own={own}
      rows={rows}
      hint={t("bonusHint")}
      empty="nothingToClaim"
      onDone={onDone}
    />
  );
}

/** Claims what locked tokens earned in pool periods that are over. */
export function ClaimRewardsPanel({
  account,
  sender,
  readOnly,
  stakes,
  rewards,
  own,
  onDone,
}: PanelProps & {
  rewards: (LockReward & Pick<StakeAction, "chainId">)[];
  onDone?: () => void;
}) {
  const t = useTranslate();
  const tokens = useTokens();
  const rows = rewards.map(({ chainId, ...reward }): ActionRow => {
    const { symbol, stakeId, period, ticker, amount } = reward;
    const staked = stakes.find(
      ({ stake }) =>
        stake.kind === "locked" &&
        stake.asset === symbol &&
        stake.chainId === chainId &&
        stake.raw.id === stakeId,
    )?.stake.staked;
    return {
      key: [chainId, symbol, stakeId, period, ticker].join(" "),
      action: { type: "reward", chainId, reward },
      amount: { symbol: ticker, amount },
      label: "claim",
      done: "claimed",
      details: [staked && tokens(staked), chainName(chainId)],
    };
  });
  return (
    <ActionList
      account={account}
      sender={sender}
      readOnly={readOnly}
      own={own}
      rows={rows.sort(largestFirst)}
      hint={t("rewardHint")}
      empty="nothingToClaim"
      onDone={onDone}
    />
  );
}

/** Keeps locked tokens in for the pool's next stake. */
export function ExtendPanel({
  account,
  sender,
  readOnly,
  stakes,
  own,
  onDone,
}: OnceProps) {
  const t = useTranslate();
  const dateOf = useDate();
  const rows = stakes.flatMap(({ stake, chain }): ActionRow[] => {
    const how = renewal(stake, chain);
    if (!how || stake.kind !== "locked" || !stake.staked) return [];
    const pool = chain.pools[stake.raw.pool];
    const day =
      pool &&
      unlockDay(
        { symbol: stake.asset, expiryPeriod: nextPeriod(pool.period) },
        pool,
      );
    return [
      {
        key: stake.key,
        action: { type: "renew", chainId: stake.chainId, stake, how },
        amount: stake.staked,
        label: how,
        done: "extended",
        details: [
          chainName(stake.chainId),
          !!day && t("stakeUnlocksFrom", { date: dateOf(hexDate(day)) }),
        ],
      },
    ];
  });
  return (
    <ActionList
      account={account}
      sender={sender}
      readOnly={readOnly}
      own={own}
      rows={rows}
      hint={t("extendHint")}
      empty="nothingToExtend"
      onDone={onDone}
    />
  );
}
