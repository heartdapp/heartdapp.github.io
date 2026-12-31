import { useState } from "react";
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
  own,
  rows,
  hint,
  empty,
  onDone,
}: {
  account: Address;
  own: ChainSnapshot[];
  rows: ActionRow[];
  hint: string;
  /** Said when there are none. */
  empty: MessageKey;
  /** Leave it out to go back to the list, for what is left of it. */
  onDone?: () => void;
}) {
  const t = useTranslate();
  const tokens = useTokens();
  const { mutate, isPending, isSuccess, error, sent, reset, waitingFor } =
    useStakeAction(account);
  // Kept as it was pressed, because its row is gone once it is done.
  const [pressed, setPressed] = useState<ActionRow>();

  if (sent && pressed) {
    return (
      <TransactionStatus
        chainId={sent.request.chainId}
        hash={sent.hash}
        isSuccess={isSuccess}
        error={error}
        done={t(pressed.done)}
        onDone={onDone ?? reset}
      >
        <span className="sent-detail">{tokens(pressed.amount)}</span>
      </TransactionStatus>
    );
  }
  if (rows.length === 0) return <p className="drawer-note">{t(empty)}</p>;

  return (
    <>
      <p className="pairing-hint">{hint}</p>
      <ActionError error={error} />
      {[...new Set(rows.map(({ action }) => action.chainId))].map((chainId) => (
        <GasNote key={chainId} chainId={chainId} own={own} />
      ))}
      <ul className="stakes">
        {rows.map((row) => (
          <li key={row.key}>
            <button
              type="button"
              className="stake stake-choice"
              disabled={isPending}
              onClick={() => {
                setPressed(row);
                mutate(row.action);
              }}
            >
              <span className="stake-line stake-main">
                <span className="stake-amount">{tokens(row.amount)}</span>
                <span className="stake-claim">
                  {isPending && pressed?.key === row.key
                    ? waitingFor()
                    : t(row.label)}
                </span>
              </span>
              <span className="stake-details">
                {row.details.filter(Boolean).join(" · ")}
              </span>
            </button>
          </li>
        ))}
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
  /** The connected wallet's own stakes. */
  stakes: OwnStake[];
  own: ChainSnapshot[];
}
type OnceProps = PanelProps & { onDone: () => void };

/** Mints the HDRN that HEX stakes have earned. */
export function MintHedronPanel({ account, stakes, own, onDone }: OnceProps) {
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
      own={own}
      rows={rows.sort(largestFirst)}
      hint={t("mintHint")}
      empty="nothingToMint"
      onDone={onDone}
    />
  );
}

/** Mints the COM that HEX stakes can, and stakes it if that is wanted. */
export function MintCommunisPanel({ account, stakes, own, onDone }: OnceProps) {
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
    <>
      {rows.length > 0 && (
        <SegmentedControl
          label="COM"
          options={[
            { value: "keep", label: t("keep") },
            { value: "stake", label: t("stake") },
          ]}
          value={staking ? "stake" : "keep"}
          onChange={(choice) => setStaking(choice === "stake")}
        />
      )}
      <ActionList
        account={account}
        own={own}
        rows={rows.sort(largestFirst)}
        hint={t(staking ? "communisStake" : "mintHint")}
        empty="nothingToMint"
        onDone={onDone}
      />
    </>
  );
}

/** Claims what staked COM has earned. */
export function ClaimBonusPanel({ account, stakes, own, onDone }: OnceProps) {
  const t = useTranslate();
  const tokens = useTokens();
  const rows = stakes.flatMap(
    ({ stake: { key, chainId, earned, staked } }): ActionRow[] =>
      earned[0]
        ? [
            {
              key,
              action: { type: "bonus", chainId },
              amount: earned[0],
              label: "claim",
              done: "claimed",
              details: [staked && tokens(staked), chainName(chainId)],
            },
          ]
        : [],
  );
  return (
    <ActionList
      account={account}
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
  stakes,
  rewards,
  own,
}: PanelProps & { rewards: (LockReward & Pick<StakeAction, "chainId">)[] }) {
  const t = useTranslate();
  const tokens = useTokens();
  const rows = rewards.map(({ chainId, ...reward }): ActionRow => {
    const { stakeId, period, ticker, amount } = reward;
    const staked = stakes.find(
      ({ stake }) =>
        stake.kind === "locked" &&
        stake.chainId === chainId &&
        stake.raw.id === stakeId,
    )?.stake.staked;
    return {
      key: [chainId, stakeId, period, ticker].join(" "),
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
      own={own}
      rows={rows.sort(largestFirst)}
      hint={t("rewardHint")}
      empty="nothingToClaim"
    />
  );
}

/** Keeps locked tokens in for the pool's next stake. */
export function ExtendPanel({ account, stakes, own, onDone }: OnceProps) {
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
      own={own}
      rows={rows}
      hint={t("extendHint")}
      empty="nothingToExtend"
      onDone={onDone}
    />
  );
}
