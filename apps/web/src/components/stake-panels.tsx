import { NumberFlowGroup } from "@heartdapp/number-flow";
import { type ReactNode, useId, useRef, useState } from "react";
import { type Address, formatUnits } from "viem";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { useFormat } from "../lib/format";
import {
  type EndQuote,
  endQuote,
  MAX_STAKE_DAYS,
  newTShares,
  takerOf,
} from "../lib/stake-actions";
import {
  canMint,
  type OwnStake,
  useCommunisMints,
  useHexToday,
  useMintable,
  useSupplyQuery,
  useWalletStaking,
} from "../lib/stake-query";
import {
  type ChainStaking,
  type CommunisStake,
  hexDate,
  type IcosaStake,
  icosaTerm,
  lockOf,
  nextPeriod,
  type Stake,
  type StakeAmount,
  unlockDay,
} from "../lib/stakes";
import { parseAmount, type TokenBalance, toWhole } from "../lib/transfer";
import { type ChainSnapshot, type PriceOf, tokensOn } from "../lib/valuation";
import { AmountField } from "./amount-field";
import { chainName } from "./asset";
import { GasNote } from "./gas-note";
import { HsiPanel } from "./hsi-panel";
import { Spinner } from "./icons";
import { RollingDate, RollingNumber, RollingText } from "./rolling-text";
import { SegmentedControl } from "./segmented-control";
import { ActionError, useDate, useStakeAction } from "./stake-action";
import { useTokens } from "./stakes";
import { TransactionStatus } from "./transaction-status";

const ICOSA_KINDS: Record<string, IcosaStake["kind"]> = {
  HDRN: "hdrn",
  ICSA: "icsa",
};

const THOUSANDS_SPACE = /^\d{1,3}(?:[\s\u00a0\u202f]\d{3})+$/;
const THOUSANDS_COMMA = /^\d{1,3}(?:,\d{3})+$/;

/**
 * Parses a whole number of HEX stake days, accepting only whole digits or valid thousands grouping
 * with whitespace (or `,` when `,` is not the locale's decimal separator). Rejects decimals like `36.5` or `1,5`.
 */
export function parseStakeDays(raw: string, decimal = "."): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  let digits: string;
  if (/^\d+$/.test(trimmed)) {
    digits = trimmed;
  } else if (
    THOUSANDS_SPACE.test(trimmed) ||
    (decimal !== "," && THOUSANDS_COMMA.test(trimmed))
  ) {
    digits = trimmed.replace(/[\s\u00a0\u202f,]/g, "");
  } else {
    return undefined;
  }
  const value = Number(digits);
  return Number.isSafeInteger(value) ? value : undefined;
}

/** Canonical ERC-20 decimals for a staked token on a chain, independent of current wallet balance. */
export function stakeTokenDecimals(
  chainId: number,
  symbol: string,
): number | undefined {
  return tokensOn(chainId).find((token) => token.symbol === symbol)?.decimals;
}

/** Exact 12-decimal check for whether a partial COM withdrawal drops the remaining stake below `needed`. */
export function communisFallsBelow(
  stake: Pick<CommunisStake, "staked" | "needed">,
  taken: bigint,
): boolean {
  const left = stake.staked - taken;
  return left > 0n && left < stake.needed;
}

/** When a new stake can end, and what ending it sooner costs. */
function StakeTerms({
  end,
  children,
}: {
  end: ReactNode;
  children: ReactNode;
}) {
  return (
    <p className="stake-summary">
      {/* Its numbers move together when one of them gets longer. */}
      <NumberFlowGroup>
        {end && <strong>{end}</strong>}
        {children}
      </NumberFlowGroup>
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
  return (
    <StakeTerms
      end={
        <>
          <RollingText
            message="tShares"
            name="amount"
            value={newTShares(amount, days, shareRate)}
            after=" ·"
          />{" "}
          {/* It locks at the start of the next day. */}
          <RollingDate message="stakeEnds" day={hexDate(today + 1 + days)} />
        </>
      }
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
  const tokens = useTokens();
  const days = icosaTerm(amount + (existing?.amount ?? 0n), supply);
  return (
    <StakeTerms
      end={<RollingDate message="stakeUnlocks" day={hexDate(hexDay + days)} />}
    >
      <RollingText
        message={existing ? "icosaAdds" : "icosaTerm"}
        name="days"
        value={days}
        values={
          existing && {
            amount: tokens({ symbol, amount: toWhole(existing.amount, 9) }),
          }
        }
        wraps
      />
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
  const fmt = useFormat();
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
        day !== undefined && (
          <RollingDate message="stakeUnlocksFrom" day={hexDate(day)} />
        )
      }
    >
      {t("lockTerm", {
        pool: lock.pool,
        share: fmt.percent(Number(lock.penalty) / 10_000),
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
  const fmt = useFormat();
  const tokens = useTokens();
  const id = useId();
  const amountField = useRef<HTMLInputElement>(null);
  const daysField = useRef<HTMLInputElement>(null);
  const [chosenChain, setChosenChain] = useState(balances[0]?.chainId);
  if (chosenChain === undefined && balances[0]) {
    setChosenChain(balances[0].chainId);
  }
  const submittedDecimals = useRef<number>(undefined);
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
  // Strictly match chosenChain so emptying it never silently falls back to another chain.
  const held =
    chosenChain === undefined
      ? undefined
      : balances.find(({ chainId }) => chainId === chosenChain);
  const readFrom = held?.chainId ?? 1;
  const hexToday = useHexToday(readFrom, isHex && !!held);
  const { shareRate, today } = hexToday;
  const staking = useWalletStaking(account, readFrom, !isHex && !!held);
  const supplyQuery = useSupplyQuery(readFrom, held ? symbol : "");
  const supply = supplyQuery.data;

  if (sent?.request.type === "stake") {
    const {
      chainId,
      symbol: sentSymbol,
      amount: staked,
      days: term,
    } = sent.request;
    const sentDecimals =
      stakeTokenDecimals(chainId, sentSymbol) ??
      submittedDecimals.current ??
      held?.decimals ??
      8;
    const text = tokens({
      symbol: sentSymbol,
      amount: toWhole(staked, sentDecimals),
    });
    return (
      <TransactionStatus
        chainId={chainId}
        hash={sent.hash}
        isSuccess={isSuccess}
        error={error}
        done={t("stakeStarted")}
        onDone={() => {
          reset();
          onDone();
        }}
      >
        <span className="sent-detail">
          {term
            ? t("stakedFor", {
                amount: text,
                days: fmt.integer(term),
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
  const term = parseStakeDays(days, fmt.decimal) ?? 0;
  const validTerm = !isHex || (term >= 1 && term <= MAX_STAKE_DAYS);
  // Without its terms, nobody could tell what they agree to.
  const known = isHex
    ? shareRate !== undefined && shareRate > 0n && today !== undefined
    : Boolean(wallet && chain && (!icosaKind || supply !== undefined));
  const termsError = isHex
    ? hexToday.isError && !known
    : staking.isError ||
      (Boolean(icosaKind) && supplyQuery.isError && supply === undefined);
  const retryTerms = () => {
    if (isHex) {
      hexToday.refetch();
    } else {
      if (staking.isError) staking.refetch();
      if (icosaKind && supplyQuery.isError) supplyQuery.refetch();
    }
  };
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
        else if (value) {
          submittedDecimals.current = decimals;
          mutate(request(value));
        }
      }}
    >
      {balances.length > 1 ? (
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
      ) : (
        <dl className="stake-result">
          <div className="stake-fact">
            <dt>{t("network")}</dt>
            <dd>{chainName(chainId)}</dd>
          </div>
        </dl>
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
              placeholder={`${fmt.integer(1)}–${fmt.integer(MAX_STAKE_DAYS)}`}
              value={days}
              aria-invalid={!!refused.days}
              aria-describedby={refused.days && `${id}-days-error`}
              onChange={({ target }) => {
                setDays(target.value);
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
      {isHex &&
        value &&
        validTerm &&
        shareRate !== undefined &&
        today !== undefined && (
          <HexTerms
            amount={value}
            days={term}
            shareRate={shareRate}
            today={today}
          />
        )}
      {icosaKind && value && supply !== undefined && wallet && chain && (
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
      {termsError && (
        <p className="wallet-error" role="alert">
          {t("termsFailed")}{" "}
          <button
            type="button"
            className="portfolio-retry"
            onClick={retryTerms}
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
        aria-busy={isPending || undefined}
      >
        {isPending && <Spinner />}
        {isPending ? waitingFor() : t("stake")}
      </button>
    </form>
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
        <RollingNumber
          value={one.amount}
          as="amount"
          before={sign}
          after={` ${one.symbol}`}
        />
      </dd>
    ));
  return (
    <dl className="stake-result">
      {staked && (
        <>
          <dt>{t("staked")}</dt>
          {rows([staked], "")}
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
            <RollingNumber
              value={one.amount}
              as="amount"
              after={` ${one.symbol}`}
            />
            {price !== undefined && (
              <small>
                <RollingNumber value={one.amount * price} as="usd" />
              </small>
            )}
          </dd>
        );
      })}
    </dl>
  );
}

/** What someone should know before they end a stake. */
function EndWarnings({
  chosen: { stake },
  quote,
  taken,
  unminted,
  unmintedFailed,
  onRetryUnminted,
}: {
  chosen: OwnStake;
  quote: EndQuote;
  /** Exact withdrawal amount in base units for stakes that can be ended in part. */
  taken?: bigint;
  /** Known unminted amounts (shown even if another mint query failed). */
  unminted: StakeAmount[];
  /** Whether any relevant mint check failed to load. */
  unmintedFailed: boolean;
  onRetryUnminted?: () => void;
}) {
  const t = useTranslate();
  const tokens = useTokens();
  const dateOf = useDate();
  const warnings: string[] = [];
  if (quote.early && stake.status === "active" && stake.end !== undefined)
    warnings.push(t("endEarly", { date: dateOf(stake.end) }));
  if (stake.kind === "nft") warnings.push(t("endNft"));
  if (stake.kind === "communis") {
    warnings.push(t("endCommunis"));
    if (stake.earned[0])
      warnings.push(
        t("communisClaimFirst", { amount: tokens(stake.earned[0]) }),
      );
    if (communisFallsBelow(stake.raw, taken ?? stake.raw.staked))
      warnings.push(
        t("communisBelow", {
          amount: tokens({
            symbol: "COM",
            amount: toWhole(stake.raw.needed, 12),
          }),
        }),
      );
  }
  for (const one of unminted)
    warnings.push(t("endUnminted", { amount: tokens(one) }));
  return (
    <>
      {warnings.map((text) => (
        <p key={text} className="stake-warning">
          {text}
        </p>
      ))}
      {unmintedFailed && (
        <p className="stake-warning">
          {t("endUnmintedUnknown")}
          {onRetryUnminted && (
            <>
              {" "}
              <button
                type="button"
                className="portfolio-retry"
                onClick={onRetryUnminted}
              >
                {t("tryAgain")}
              </button>
            </>
          )}
        </p>
      )}
    </>
  );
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
  sender,
  readOnly = false,
  chosen,
  own,
  priceOf,
  onDone,
}: {
  account: Address;
  /** Connected wallet allowed to sign; omitted in preview/read-only mode. */
  sender?: Address;
  readOnly?: boolean;
  chosen: OwnStake;
  own: ChainSnapshot[];
  priceOf: PriceOf;
  onDone: (ended?: boolean) => void;
}) {
  const t = useTranslate();
  const tokens = useTokens();
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const { stake, chain } = chosen;
  const { chainId } = stake;
  const part = partOf(stake);
  const [amount, setAmount] = useState(
    part ? formatUnits(part.whole, part.decimals) : "",
  );
  // Hedron has it as an NFT or for a loan, which has to be undone first. Then this is where it ends.
  const blocked = stake.isLoaned
    ? "repay"
    : stake.kind === "hsi" && stake.tokenId !== undefined
      ? "unwrap"
      : undefined;
  const [undoing, setUndoing] = useState<"repay" | "unwrap" | undefined>(
    blocked,
  );
  // Tracks a completed prerequisite action while ["stakes"] is still refetching so it isn't re-enabled.
  const [undone, setUndone] = useState<"repay" | "unwrap">();
  if (undone && blocked !== undone) {
    setUndone(undefined);
  }
  const [refused, setRefused] = useState<MessageKey>();
  const { mutate, isPending, isSuccess, error, sent, reset, waitingFor } =
    useStakeAction(readOnly ? undefined : (sender ?? account));
  const needsMintable = canMint(chosen);
  const needsCommunis = stake.kind === "hex";
  const mintable = useMintable(
    needsMintable ? account : undefined,
    needsMintable ? [chosen] : [],
  );
  const communis = useCommunisMints(
    needsCommunis ? account : undefined,
    needsCommunis ? [chosen] : [],
  );

  if (sent?.request.type === "end") {
    const { chainId: sentChainId, stake: ended, amount: taken } = sent.request;
    const endedPart = partOf(ended);
    const isFullEnd =
      !endedPart || taken === undefined || taken >= endedPart.whole;
    const { returned } = endQuote(
      ended,
      chain,
      taken === undefined
        ? undefined
        : toWhole(taken, endedPart?.decimals ?? 0),
    );
    return (
      <TransactionStatus
        chainId={sentChainId}
        hash={sent.hash}
        isSuccess={isSuccess}
        error={error}
        done={t("stakeFinished")}
        onDone={() => {
          const endedFully = isSuccess && isFullEnd;
          reset();
          onDone(endedFully);
        }}
      >
        <span className="sent-detail">{returned.map(tokens).join(" + ")}</span>
      </TransactionStatus>
    );
  }

  if (stake.kind === "hsi" && undone && blocked === undone) {
    return <p className="drawer-note">{t("loading")}</p>;
  }

  const how = undoing ?? blocked;
  if (stake.kind === "hsi" && how)
    return (
      <HsiPanel
        account={account}
        sender={sender}
        readOnly={readOnly}
        chosen={{ stake, chain }}
        how={how}
        own={own}
        priceOf={priceOf}
        onDone={(completed) => {
          if (completed) setUndone(how);
          setUndoing(undefined);
        }}
      />
    );

  const value = part && parseAmount(amount, part.decimals);
  const problem =
    part &&
    (value === undefined
      ? "amountInvalid"
      : value > part.whole
        ? "amountTooMuch"
        : undefined);
  const taken = part ? (problem ? 0n : (value ?? 0n)) : undefined;
  const quote = endQuote(
    stake,
    chain,
    part && (problem ? 0 : toWhole(value ?? 0n, part.decimals)),
  );
  const checked =
    (!needsMintable || !mintable.isPending) &&
    (!needsCommunis || !communis.isPending);
  const hdrn = needsMintable ? mintable.data?.get(stake.key) : undefined;
  const com = needsCommunis ? communis.data?.get(stake.key) : undefined;
  const unminted: StakeAmount[] = [
    ...(com ? [{ symbol: "COM", amount: toWhole(com.amount, 12) }] : []),
    ...(hdrn ? [{ symbol: "HDRN", amount: hdrn }] : []),
  ];
  const unmintedFailed =
    (needsMintable && !mintable.data) || (needsCommunis && !communis.data);
  const retryUnminted = () => {
    if (needsMintable && !mintable.data) mintable.refetch();
    if (needsCommunis && !communis.data) communis.refetch();
  };

  return (
    <form
      className="wallet-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (readOnly || isPending || !checked) return;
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
        <EndWarnings
          chosen={chosen}
          quote={quote}
          taken={taken}
          unminted={unminted}
          unmintedFailed={unmintedFailed}
          onRetryUnminted={retryUnminted}
        />
      )}
      <ActionError error={error} />
      <GasNote chainId={chainId} own={own} />
      <button
        type="submit"
        className="wallet-action"
        // Not before it is known what else ending it gives up.
        disabled={readOnly || isPending || !checked}
        aria-busy={isPending || undefined}
      >
        {isPending && <Spinner />}
        {isPending ? waitingFor() : t("endStake")}
      </button>
    </form>
  );
}
