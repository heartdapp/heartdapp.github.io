import { useId, useRef, useState } from "react";
import { type Address, formatUnits } from "viem";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { formatAmount, formatUsd } from "../lib/format";
import {
  type EndQuote,
  endQuote,
  isHexStake,
  MAX_STAKE_DAYS,
  newTShares,
  takerOf,
} from "../lib/stake-actions";
import {
  type OwnStake,
  useCommunisMints,
  useHexToday,
  useLoan,
  useMintable,
  useSupply,
  useWalletStaking,
} from "../lib/stake-query";
import {
  type ChainStaking,
  hexDate,
  type IcosaStake,
  icosaTerm,
  lockOf,
  nextPeriod,
  type Stake,
  type StakeAmount,
  stakeValue,
  unlockDay,
} from "../lib/stakes";
import { parseAmount, type TokenBalance, toWhole } from "../lib/transfer";
import type { ChainSnapshot, PriceOf } from "../lib/valuation";
import { AmountField } from "./amount-field";
import { chainName } from "./asset";
import { GasNote } from "./gas-note";
import { SegmentedControl } from "./segmented-control";
import { ActionError, useDate, useStakeAction } from "./stake-action";
import { inTokens, StakeRow } from "./stakes";
import { TransactionStatus } from "./transaction-status";

const ICOSA_KINDS: Record<string, IcosaStake["kind"]> = {
  HDRN: "hdrn",
  ICSA: "icsa",
};

/** When a new stake can end, and what ending it sooner costs. */
function StakeTerms({
  end,
  children,
}: {
  end: string | undefined;
  children: string;
}) {
  return (
    <p className="stake-summary">
      {end && <strong>{end}</strong>}
      {children}
    </p>
  );
}

function HexTerms({
  amount,
  days,
  shareRate,
  today,
}: {
  amount: bigint;
  days: number;
  shareRate: bigint;
  today: number;
}) {
  const t = useTranslate();
  const dateOf = useDate();
  const tShares = formatAmount(newTShares(amount, days, shareRate));
  // It locks at the start of the next day.
  const date = dateOf(hexDate(today + 1 + days));
  return (
    <StakeTerms
      end={`${t("tShares", { amount: tShares })} · ${t("stakeEnds", { date })}`}
    >
      {t("stakeWarning")}
    </StakeTerms>
  );
}

/** Icosa keeps one stake of each token, so staking again adds to it and starts its term over. */
function IcosaTerms({
  symbol,
  amount,
  existing,
  supply,
  hexDay,
}: {
  symbol: string;
  amount: bigint;
  existing: IcosaStake | undefined;
  supply: bigint;
  hexDay: number;
}) {
  const t = useTranslate();
  const dateOf = useDate();
  const days = icosaTerm(amount + (existing?.amount ?? 0n), supply);
  return (
    <StakeTerms
      end={t("stakeUnlocks", { date: dateOf(hexDate(hexDay + days)) })}
    >
      {existing
        ? t("icosaAdds", {
            amount: inTokens({ symbol, amount: toWhole(existing.amount, 9) }),
            days: String(days),
          })
        : t("icosaTerm", { days: String(days) })}
    </StakeTerms>
  );
}

function LockTerms({
  symbol,
  chain: { pools },
}: {
  symbol: string;
  chain: ChainStaking;
}) {
  const t = useTranslate();
  const dateOf = useDate();
  const lock = lockOf(symbol);
  const pool = lock && pools[lock.pool];
  if (!pool) return null;
  const day = unlockDay(
    { symbol, expiryPeriod: nextPeriod(pool.period) },
    pool,
  );
  return (
    <StakeTerms
      end={
        day === undefined
          ? undefined
          : t("stakeUnlocksFrom", { date: dateOf(hexDate(day)) })
      }
    >
      {t("lockTerm", {
        pool: lock.pool,
        share: `${Number(lock.penalty) / 100}%`,
      })}
    </StakeTerms>
  );
}

/** Starts a stake: HEX for a number of days, HDRN or ICSA with Icosa, or a pool's tokens for its next stake. */
export function StakePanel({
  account,
  symbol,
  held: balances,
  own,
  priceOf,
  onDone,
}: {
  account: Address;
  symbol: string;
  /** Where the connected wallet holds it. */
  held: TokenBalance[];
  own: ChainSnapshot[];
  priceOf: PriceOf;
  onDone: () => void;
}) {
  const t = useTranslate();
  const id = useId();
  const amountField = useRef<HTMLInputElement>(null);
  const daysField = useRef<HTMLInputElement>(null);
  const [chosenChain, setChosenChain] = useState(balances[0]?.chainId);
  const [amount, setAmount] = useState("");
  const [days, setDays] = useState("");
  const [asHsi, setAsHsi] = useState(false);
  const [refused, setRefused] = useState<{
    amount?: MessageKey;
    days?: MessageKey;
  }>({});
  const { mutate, isPending, isSuccess, error, sent, reset, waitingFor } =
    useStakeAction(account);

  const isHex = symbol === "HEX";
  const icosaKind = ICOSA_KINDS[symbol];
  const held =
    balances.find(({ chainId }) => chainId === chosenChain) ?? balances[0];
  const readFrom = held?.chainId ?? 1;
  const { shareRate, today } = useHexToday(account, readFrom, isHex && !!held);
  const staking = useWalletStaking(account, readFrom, !isHex && !!held);
  const supply = useSupply(account, readFrom, symbol);

  if (sent?.request.type === "stake") {
    const { chainId, amount: staked, days: term } = sent.request;
    const text = inTokens({
      symbol,
      amount: toWhole(staked, held?.decimals ?? 8),
    });
    return (
      <TransactionStatus
        chainId={chainId}
        hash={sent.hash}
        isSuccess={isSuccess}
        error={error}
        done={t("stakeStarted")}
        onDone={onDone}
      >
        <span className="sent-detail">
          {term
            ? t("stakedFor", {
                amount: text,
                days: term.toLocaleString("en-US"),
              })
            : text}
        </span>
      </TransactionStatus>
    );
  }

  if (!held) return <p className="drawer-note">{t("sendNone")}</p>;

  const { balance, decimals, chainId } = held;
  const { wallet, chain } = staking;
  const existing =
    icosaKind && wallet?.icosa.find(({ kind }) => kind === icosaKind);
  const value = parseAmount(amount, decimals);
  const term = /^\d+$/.test(days) ? Number(days) : 0;
  const validTerm = !isHex || (term >= 1 && term <= MAX_STAKE_DAYS);
  // Without its terms, nobody could tell what they agree to.
  const known = isHex || (wallet && chain && (!icosaKind || supply));
  const change = () => {
    setRefused({});
    reset();
  };
  const request = (staked: bigint) => ({
    type: "stake" as const,
    chainId,
    symbol,
    amount: staked,
    ...(isHex && { days: term, hsi: asHsi }),
    ...(icosaKind && { adding: !!existing }),
  });
  const taker = takerOf(request(0n));

  return (
    <form
      className="wallet-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (isPending || !known) return;
        const amountError =
          value === undefined
            ? "amountInvalid"
            : value > balance
              ? "amountTooMuch"
              : undefined;
        const daysError = validTerm ? undefined : "daysInvalid";
        setRefused({ amount: amountError, days: daysError });
        if (amountError) amountField.current?.focus();
        else if (daysError) daysField.current?.focus();
        else if (value) mutate(request(value));
      }}
    >
      {balances.length > 1 && (
        <SegmentedControl
          label={t("network")}
          options={balances.map((one) => ({
            value: one.chainId,
            label: chainName(one.chainId) ?? "",
          }))}
          value={chainId}
          disabled={isPending}
          onChange={(next) => {
            setChosenChain(next);
            change();
          }}
        />
      )}
      <fieldset className="send-fields" disabled={isPending}>
        <AmountField
          id={id}
          field={amountField}
          symbol={symbol}
          decimals={decimals}
          balance={balance}
          max={balance}
          text={amount}
          value={value}
          price={priceOf(chainId, symbol)}
          invalid={!!refused.amount}
          onText={(text) => {
            setAmount(text);
            change();
          }}
        />
        {refused.amount && (
          <p id={`${id}-error`} className="wallet-error" role="alert">
            {t(refused.amount)}
          </p>
        )}
        {isHex && (
          <label className="field">
            <span className="field-label">{t("days")}</span>
            <input
              ref={daysField}
              data-vaul-no-drag
              inputMode="numeric"
              autoComplete="off"
              enterKeyHint="done"
              placeholder={`1–${MAX_STAKE_DAYS.toLocaleString("en-US")}`}
              value={days}
              aria-invalid={!!refused.days}
              aria-describedby={refused.days && `${id}-days-error`}
              onChange={({ target }) => {
                setDays(target.value.replace(/[\s,.]/g, ""));
                change();
              }}
            />
          </label>
        )}
        {refused.days && (
          <p id={`${id}-days-error`} className="wallet-error" role="alert">
            {t(refused.days)}
          </p>
        )}
      </fieldset>
      {isHex && (
        <SegmentedControl
          label={t("stakeKind")}
          options={[
            { value: "hex", label: "HEX" },
            { value: "hsi", label: "HSI" },
          ]}
          value={asHsi ? "hsi" : "hex"}
          disabled={isPending}
          onChange={(kind) => {
            setAsHsi(kind === "hsi");
            change();
          }}
        />
      )}
      {asHsi && <p className="stake-summary">{t("hsiNote")}</p>}
      {isHex && value && validTerm && shareRate && today !== undefined && (
        <HexTerms
          amount={value}
          days={term}
          shareRate={shareRate}
          today={today}
        />
      )}
      {icosaKind && value && supply && wallet && chain && (
        <IcosaTerms
          symbol={symbol}
          amount={value}
          existing={existing}
          supply={supply}
          hexDay={chain.hexDay}
        />
      )}
      {!isHex && !icosaKind && chain && (
        <LockTerms symbol={symbol} chain={chain} />
      )}
      {isPending && taker && (
        <p className="pairing-hint">{t("stakeTwice", { name: taker })}</p>
      )}
      <ActionError error={error} />
      {staking.isError && (
        <p className="wallet-error" role="alert">
          {t("termsFailed")}{" "}
          <button
            type="button"
            className="portfolio-retry"
            onClick={staking.refetch}
          >
            {t("tryAgain")}
          </button>
        </p>
      )}
      <GasNote chainId={chainId} own={own} />
      <button
        type="submit"
        className="wallet-action"
        disabled={isPending || !known}
      >
        {isPending ? waitingFor() : t("stake")}
      </button>
    </form>
  );
}

/** Chooses a stake to end. */
export function EndListPanel({
  stakes,
  priceOf,
  onChoose,
}: {
  stakes: OwnStake[];
  priceOf: PriceOf;
  onChoose: (stake: OwnStake) => void;
}) {
  const t = useTranslate();
  if (stakes.length === 0)
    return <p className="drawer-note">{t("noStakes")}</p>;
  return (
    <ul className="stakes">
      {stakes.map((one) => (
        <StakeRow
          key={one.stake.key}
          stake={one.stake}
          usd={stakeValue(one.stake, priceOf)}
          onClick={() => onChoose(one)}
        />
      ))}
    </ul>
  );
}

/** What ending a stake pays and costs. */
function EndResult({
  chainId,
  quote: { staked, earned, penalty, returned, early },
  priceOf,
}: {
  chainId: number;
  quote: EndQuote;
  priceOf: PriceOf;
}) {
  const t = useTranslate();
  const rows = (amounts: StakeAmount[], sign: string, className?: string) =>
    amounts.map((one) => (
      <dd key={one.symbol} className={className}>
        {sign}
        {inTokens(one)}
      </dd>
    ));
  return (
    <dl className="stake-result">
      {staked && (
        <>
          <dt>{t("staked")}</dt>
          <dd>{inTokens(staked)}</dd>
        </>
      )}
      {earned.length > 0 && (
        <>
          <dt>{t("earned")}</dt>
          {rows(earned, "+")}
        </>
      )}
      {penalty.length > 0 && (
        <>
          <dt>{t(early ? "penaltyEarly" : "penaltyLate")}</dt>
          {rows(penalty, "−", "stake-late")}
        </>
      )}
      <dt className="stake-total">{t("youGetBack")}</dt>
      {returned.map((one, index) => {
        const price = priceOf(chainId, one.symbol);
        return (
          <dd
            key={one.symbol}
            className={index === 0 ? "stake-total" : "stake-total-more"}
          >
            {inTokens(one)}
            {price !== undefined && (
              <small>{formatUsd(one.amount * price)}</small>
            )}
          </dd>
        );
      })}
    </dl>
  );
}

/** What stands in the way of ending an HSI: Hedron holds it as an NFT, or for a loan. */
function HsiStep({
  account,
  stake,
  own,
}: {
  account: Address;
  stake: Extract<Stake, { kind: "hsi" }>;
  own: ChainSnapshot[];
}) {
  const t = useTranslate();
  const { mutate, isPending, isSuccess, error, sent, reset, waitingFor } =
    useStakeAction(account);
  const loan = useLoan(account, stake);
  const { chainId, isLoaned, tokenId } = stake;

  if (sent) {
    return (
      <TransactionStatus
        chainId={chainId}
        hash={sent.hash}
        isSuccess={isSuccess}
        error={error}
        done={t(sent.request.type === "repay" ? "loanRepaid" : "unwrapped")}
        // Back to ending it, which is possible now.
        onDone={reset}
      >
        <span className="sent-detail">
          {stake.staked && inTokens(stake.staked)}
        </span>
      </TransactionStatus>
    );
  }

  return (
    <>
      <p className="stake-summary">
        {!isLoaned
          ? t("unwrapFirst", { id: String(tokenId) })
          : loan.data !== undefined
            ? t("repayFirst", {
                amount: inTokens({ symbol: "HDRN", amount: loan.data }),
              })
            : t(loan.isError ? "loanUnknown" : "loading")}
      </p>
      <ActionError error={error} />
      <GasNote chainId={chainId} own={own} />
      <button
        type="button"
        className="wallet-action"
        disabled={isPending || (isLoaned && loan.data === undefined)}
        onClick={() =>
          mutate({ type: isLoaned ? "repay" : "unwrap", chainId, stake })
        }
      >
        {isPending ? waitingFor() : t(isLoaned ? "repay" : "unwrap")}
      </button>
    </>
  );
}

/** What someone should know before they end a stake. */
function EndWarnings({
  chosen: { stake },
  quote,
  unminted,
}: {
  chosen: OwnStake;
  quote: EndQuote;
  /** What it can still mint. Missing when that couldn't be read. */
  unminted: StakeAmount[] | undefined;
}) {
  const t = useTranslate();
  const dateOf = useDate();
  const warnings: string[] = [];
  if (quote.early && stake.status === "active" && stake.end !== undefined)
    warnings.push(t("endEarly", { date: dateOf(stake.end) }));
  if (stake.kind === "nft") warnings.push(t("endNft"));
  if (stake.kind === "communis") {
    warnings.push(t("endCommunis"));
    const left = toWhole(stake.raw.staked, 12) - (quote.staked?.amount ?? 0);
    const needed = toWhole(stake.raw.needed, 12);
    if (stake.earned[0])
      warnings.push(
        t("communisClaimFirst", { amount: inTokens(stake.earned[0]) }),
      );
    else if (left > 0 && left < needed)
      warnings.push(
        t("communisBelow", {
          amount: inTokens({ symbol: "COM", amount: needed }),
        }),
      );
  }
  if (!unminted) warnings.push(t("endUnmintedUnknown"));
  for (const one of unminted ?? [])
    warnings.push(t("endUnminted", { amount: inTokens(one) }));
  return warnings.map((text) => (
    <p key={text} className="stake-warning">
      {text}
    </p>
  ));
}

/** The ones that can be ended in part, in their token's smallest unit. */
const partOf = (stake: Stake) =>
  stake.kind === "locked"
    ? { whole: stake.raw.amount, decimals: 8 }
    : stake.kind === "communis"
      ? { whole: stake.raw.staked, decimals: 12 }
      : undefined;

/** Shows what ending a stake pays and costs before asking the wallet to end it. */
export function EndPanel({
  account,
  chosen,
  own,
  priceOf,
  onDone,
}: {
  account: Address;
  chosen: OwnStake;
  own: ChainSnapshot[];
  priceOf: PriceOf;
  onDone: () => void;
}) {
  const t = useTranslate();
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const { stake, chain } = chosen;
  const { chainId } = stake;
  const part = partOf(stake);
  const [amount, setAmount] = useState(
    part ? formatUnits(part.whole, part.decimals) : "",
  );
  const [refused, setRefused] = useState<MessageKey>();
  const { mutate, isPending, isSuccess, error, sent, reset, waitingFor } =
    useStakeAction(account);
  const hexOnly = isHexStake(stake) ? [chosen] : [];
  const mintable = useMintable(account, hexOnly);
  const communis = useCommunisMints(account, hexOnly);

  if (sent?.request.type === "end") {
    const { stake: ended, amount: taken } = sent.request;
    const { returned } = endQuote(
      ended,
      chain,
      taken === undefined ? undefined : toWhole(taken, part?.decimals ?? 0),
    );
    return (
      <TransactionStatus
        chainId={chainId}
        hash={sent.hash}
        isSuccess={isSuccess}
        error={error}
        done={t("stakeFinished")}
        onDone={onDone}
      >
        <span className="sent-detail">
          {returned.map(inTokens).join(" + ")}
        </span>
      </TransactionStatus>
    );
  }

  if (stake.kind === "hsi" && (stake.isLoaned || stake.tokenId !== undefined))
    return <HsiStep account={account} stake={stake} own={own} />;

  const value = part && parseAmount(amount, part.decimals);
  const problem =
    part &&
    (value === undefined
      ? "amountInvalid"
      : value > part.whole
        ? "amountTooMuch"
        : undefined);
  const quote = endQuote(
    stake,
    chain,
    part && (problem ? 0 : toWhole(value ?? 0n, part.decimals)),
  );
  const checked = !mintable.isPending && !communis.isPending;
  const hdrn = mintable.data?.get(stake.key);
  const com = communis.data?.get(stake.key);
  const unminted =
    mintable.data && communis.data
      ? [
          ...(hdrn ? [{ symbol: "HDRN", amount: hdrn }] : []),
          ...(com ? [{ symbol: "COM", amount: toWhole(com.amount, 12) }] : []),
        ]
      : undefined;

  return (
    <form
      className="wallet-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (isPending || !checked) return;
        setRefused(problem);
        if (problem) field.current?.focus();
        else mutate({ type: "end", chainId, stake, amount: value });
      }}
    >
      {part && (
        <fieldset className="send-fields" disabled={isPending}>
          <AmountField
            id={id}
            field={field}
            symbol={stake.asset}
            decimals={part.decimals}
            balance={part.whole}
            max={part.whole}
            text={amount}
            value={value}
            price={priceOf(chainId, stake.asset)}
            invalid={!!refused}
            onText={(text) => {
              setAmount(text);
              setRefused(undefined);
              reset();
            }}
          />
          {refused && (
            <p id={`${id}-error`} className="wallet-error" role="alert">
              {t(refused)}
            </p>
          )}
        </fieldset>
      )}
      <EndResult chainId={chainId} quote={quote} priceOf={priceOf} />
      {checked && (
        <EndWarnings chosen={chosen} quote={quote} unminted={unminted} />
      )}
      <ActionError error={error} />
      <GasNote chainId={chainId} own={own} />
      <button
        type="submit"
        className="wallet-action"
        // Not before it is known what else ending it gives up.
        disabled={isPending || !checked}
      >
        {isPending ? waitingFor() : t("endStake")}
      </button>
    </form>
  );
}
