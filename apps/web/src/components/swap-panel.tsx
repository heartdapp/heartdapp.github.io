import { type QueryClient, QueryClientContext } from "@tanstack/react-query";
import { useContext, useState } from "react";
import { type Address, getAddress } from "viem";
import { useEstimateFeesPerGas } from "wagmi";
import { useTranslate } from "../i18n";
import { amountText } from "../lib/amount";
import { isDeclined } from "../lib/declined";
import { formatAmount, useFormat } from "../lib/format";
import { denomination, slippage } from "../lib/settings";
import {
  canSwap,
  isTraded,
  minimumOf,
  PriceMoved,
  planSwap,
  type SwapDraft,
  type SwapQuote,
  type SwapStep,
  sendSwap,
  TOO_MUCH,
} from "../lib/swap";
import { useSwapQuote } from "../lib/swap-query";
import {
  type ChainId,
  type TokenBalance,
  tokensIn,
  toWhole,
} from "../lib/transfer";
import { useAmount } from "../lib/use-amount";
import { useTransaction } from "../lib/use-transaction";
import type { ChainSnapshot, PriceOf } from "../lib/valuation";
import { GasNote } from "./gas-note";
import { FlipIcon, SlippageIcon, Spinner } from "./icons";
import { Keypad } from "./keypad";
import { RollingText } from "./rolling-text";
import { SendAmount, SendCard, SendParty } from "./send-card";
import { ChainOption } from "./send-options";
import { TransactionStatus } from "./transaction-status";
import "./send.css";

/** Twice the gas of a swap through a few pools, so the fee is still covered if it rises before approval. */
const RESERVED_GAS = 1_000_000n;
/** From here on, the page says how much worse the price gets. */
const WORSE = 0.05;

interface SwapRequest {
  chainId: ChainId;
  quote: SwapQuote;
  minimum: bigint;
  slippage: string;
}

const inTokens = (
  amount: bigint,
  { decimals, symbol }: TokenBalance,
  lang: string,
) => `${formatAmount(toWhole(amount, decimals), lang)} ${symbol}`;

/** Whether the previous swap amount still fits the remaining balance to repeat as-is. */
export function canRepeatSwapAmount({
  from,
  value,
  max,
}: {
  from: TokenBalance | undefined;
  value: bigint;
  max: bigint | undefined;
}): boolean {
  if (!from || value <= 0n || value > from.balance) return false;
  if (!from.token && max !== undefined && value > max) return false;
  return true;
}

/**
 * Resolves the freshly rescanned `from` balance and native spendable `max` from `QueryClient`
 * when repeating a swap via "Again", avoiding stale pre-refresh props in the click closure.
 */
export function resolveRepeatSwapTarget({
  queryClient,
  account,
  from,
  feePerGas,
  reservedGas,
}: {
  queryClient: QueryClient | undefined;
  account: Address;
  from: TokenBalance | undefined;
  feePerGas: bigint | undefined;
  reservedGas: bigint;
}): { from: TokenBalance | undefined; max: bigint | undefined } {
  if (!from) return { from: undefined, max: undefined };
  let freshFrom: TokenBalance | undefined = from;
  let freshFee = feePerGas;
  if (queryClient) {
    const snapshot = queryClient.getQueryData<ChainSnapshot>([
      "portfolio",
      from.chainId,
      getAddress(account),
    ]);
    if (snapshot) {
      freshFrom = tokensIn([snapshot]).find(
        (one) => one.chainId === from.chainId && one.symbol === from.symbol,
      );
    }
    if (freshFrom && !freshFrom.token) {
      const feeEntry = queryClient
        .getQueriesData<{ maxFeePerGas?: bigint }>({
          queryKey: ["estimateFeesPerGas"],
        })
        .find(([key, data]) => {
          const opts = key[1] as { chainId?: number } | undefined;
          return (
            opts?.chainId === freshFrom?.chainId &&
            typeof data?.maxFeePerGas === "bigint"
          );
        });
      if (feeEntry?.[1]?.maxFeePerGas !== undefined) {
        freshFee = feeEntry[1].maxFeePerGas;
      }
    }
  }
  const max = freshFrom
    ? !freshFrom.token
      ? freshFee !== undefined
        ? freshFrom.balance - reservedGas * freshFee
        : undefined
      : freshFrom.balance
    : undefined;
  return { from: freshFrom, max };
}

/** Swaps one token for another on the same chain, from the connected wallet. */
export function SwapPanel({
  account,
  own,
  priceOf,
  draft,
  onDraft,
  onFrom,
  onTo,
  onSlippage,
  onDone,
}: {
  account: Address;
  own: ChainSnapshot[];
  priceOf: PriceOf;
  /** Kept above, because the screens for each side fill it in. */
  draft: SwapDraft;
  onDraft: (draft: SwapDraft) => void;
  onFrom: () => void;
  onTo: () => void;
  onSlippage: () => void;
  onDone: () => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const queryClient = useContext(QueryClientContext);
  const [step, setStep] = useState<SwapStep>();
  const { mutate, isPending, isSuccess, error, sent, reset } = useTransaction(
    (config, request: SwapRequest, signal) =>
      sendSwap(
        config,
        account,
        {
          quote: request.quote,
          minimum: request.minimum,
          slippage: request.slippage,
          maxImpact: TOO_MUCH,
        },
        setStep,
        signal,
      ),
  );
  const { from, to } = planSwap(tokensIn(own), draft);
  const amount = useAmount(
    isPending,
    reset,
    from ? `${from.chainId}:${from.symbol}` : undefined,
  );
  const percent = slippage.use();

  const isNative = !!from && !from.token;
  const { data: fees } = useEstimateFeesPerGas({
    chainId: from?.chainId,
    query: { enabled: isNative },
  });
  const feePerGas = fees?.maxFeePerGas;
  const max = from
    ? isNative
      ? feePerGas !== undefined
        ? from.balance - RESERVED_GAS * feePerGas
        : undefined
      : from.balance
    : undefined;
  const price = from && priceOf(from.chainId, from.symbol);
  const { value, text, inDollars, onText, onKey, onFlip } = amount.of({
    decimals: from?.decimals ?? 18,
    price,
  });
  const quoted = useSwapQuote(
    from && to && value > 0n ? { from, to, amount: value } : undefined,
    isPending || !!sent,
  );

  if (sent) {
    const { quote } = sent.request;
    return (
      <TransactionStatus
        chainId={quote.chainId}
        hash={sent.hash}
        blockNumber={sent.blockNumber}
        isSuccess={isSuccess}
        error={error}
        done={t("swapped")}
        onAgain={() => {
          setStep(undefined);
          const fresh = resolveRepeatSwapTarget({
            queryClient,
            account,
            from,
            feePerGas,
            reservedGas: RESERVED_GAS,
          });
          if (!canRepeatSwapAmount({ ...fresh, value })) amount.clear();
          reset();
        }}
        onDone={onDone}
      >
        <span className="sent-detail">
          {t("swappedFor", {
            amount: inTokens(quote.amountIn, quote.from, fmt.language),
            received: inTokens(quote.amountOut, quote.to, fmt.language),
          })}
        </span>
      </TransactionStatus>
    );
  }

  if (!from) return <p className="drawer-note">{t("sendNone")}</p>;

  const { chainId, symbol, balance, decimals } = from;
  const tokens = toWhole(value, decimals);

  const quote = (to && value > 0n && quoted.data) || undefined;
  const minimum = quote && minimumOf(quote.amountOut, percent);
  const arriving = quote ? toWhole(quote.amountOut, quote.to.decimals) : 0;
  const priceThere = to && priceOf(chainId, to.symbol);
  const inDollarsThere = inDollars && priceThere !== undefined;
  const failed = !!to && value > 0n && quoted.isError;

  /** Why it can't be swapped yet. */
  const waitingFor = () => {
    if (!to) return undefined;
    if (value === 0n) return t("enterAmount");
    if (value > balance || (isNative && max !== undefined && value > max))
      return t("notEnough", { symbol });
    if (quoted.isFetching) return t("swapFinding");
    if (failed) return t("swapUnknown");
    if (quoted.isPlaceholderData || quoted.data === undefined)
      return t("swapFinding");
    if (!quote || !minimum) return t("swapNone");
    return quote.impact > TOO_MUCH ? t("swapTooMuch") : undefined;
  };
  const waiting = waitingFor();

  const problem =
    error &&
    (isDeclined(error)
      ? "declined"
      : error instanceof PriceMoved
        ? "swapMoved"
        : "swapFailed");
  const amountProps = {
    inDollars,
    onFlip: price !== undefined ? onFlip : undefined,
  };
  const party = (one: TokenBalance) => (
    <SendParty address={account} chainId={chainId} symbol={one.symbol} />
  );

  return (
    <form
      className="wallet-form send-form swap-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (isPending) return;
        if (!to) return onTo();
        if (waiting || failed || quoted.isFetching || !quote || !minimum)
          return;
        setStep(undefined);
        mutate({ chainId, quote, minimum, slippage: percent });
      }}
    >
      <fieldset className="send-sides" disabled={isPending}>
        <SendCard
          label={t("from")}
          heading={party(from)}
          onOpen={onFrom}
          details={
            <>
              <button
                type="button"
                className="send-pill"
                disabled={!max || max <= 0n}
                onClick={() => max && amount.setExact(max)}
              >
                {t("max")}
              </button>
              <span className="send-balance">
                {inTokens(balance, from, fmt.language)}
              </span>
            </>
          }
        >
          <SendAmount
            {...amountProps}
            field={amount.field}
            text={text}
            tokens={tokens}
            usd={price && tokens * price}
            symbol={symbol}
            onText={onText}
          />
        </SendCard>
        <button
          type="button"
          className="send-flip"
          aria-label={t("switchTokens")}
          disabled={!to || to.balance === 0n}
          onClick={() => {
            onDraft({ from: to, to: symbol });
            amount.clear();
          }}
        >
          <FlipIcon />
        </button>
        <SendCard
          label={t("to")}
          heading={
            to ? party(to) : <span className="send-empty">{t("to")}…</span>
          }
          onOpen={onTo}
          details={
            to && (
              <>
                <button
                  type="button"
                  className="send-pill"
                  aria-label={`${t("slippage")}: ${fmt.slippage(percent)}`}
                  onClick={onSlippage}
                >
                  <SlippageIcon />
                  {fmt.slippage(percent)}
                </button>
                <span>
                  {quote ? (
                    <RollingText
                      message="fee"
                      name="amount"
                      value={quote.fee * tokens * (price || 1)}
                      as={price ? "usd" : "amount"}
                      unit={price ? undefined : symbol}
                      wraps={!price}
                    />
                  ) : (
                    t("fee", { amount: "—" })
                  )}
                </span>
              </>
            )
          }
        >
          {to && (
            <SendAmount
              {...amountProps}
              inDollars={inDollarsThere}
              text={amountText(quote?.amountOut ?? 0n, {
                decimals: to.decimals,
                price: inDollarsThere ? priceThere : undefined,
              })}
              tokens={arriving}
              usd={priceThere && arriving * priceThere}
              symbol={to.symbol}
            />
          )}
        </SendCard>
      </fieldset>
      <div className="send-footer">
        {/* Here they are seen on a phone too, and the keys stay where they are when one comes up. */}
        {isPending && from.token && quote ? (
          <p className="send-note">
            {t("swapTwice", { name: quote.exchange.name })}
          </p>
        ) : (
          !failed &&
          quote &&
          minimum && (
            <p className="send-note">
              {t("swapLeast", {
                amount: inTokens(minimum, quote.to, fmt.language),
                name: quote.exchange.name,
              })}
            </p>
          )
        )}
        {!failed && quote && quote.impact >= WORSE && (
          <p className="wallet-error" role="alert">
            {t("swapWorse", { share: fmt.share(quote.impact) })}
          </p>
        )}
        {failed && (
          <p className="wallet-error" role="alert">
            {t("swapUnknown")}
          </p>
        )}
        {problem && (
          <p className="wallet-error" role="alert">
            {t(problem)}
          </p>
        )}
        <GasNote chainId={chainId} own={own} />
        <Keypad className="send-keypad" disabled={isPending} onKey={onKey} />
        {failed && (
          <button
            type="button"
            className="wallet-action"
            onClick={() => quoted.refetch()}
          >
            {t("tryAgain")}
          </button>
        )}
        <button
          type="submit"
          className="wallet-action send-submit"
          disabled={isPending || !!waiting}
          aria-busy={isPending || undefined}
        >
          {isPending && <Spinner />}
          {!isPending
            ? (waiting ?? t(to ? "swap" : "chooseToken"))
            : step === "allow"
              ? t("stakeAllow", { name: quote?.exchange.name ?? "" })
              : t(step === "allowing" ? "confirming" : "approveInWallet")}
        </button>
      </div>
    </form>
  );
}

/** Chooses a token for one side of a swap. What the wallet has the most of is first. */
export function SwapTokenPanel({
  side,
  own,
  priceOf,
  draft,
  onDraft,
  onDone,
}: {
  side: "from" | "to";
  own: ChainSnapshot[];
  priceOf: PriceOf;
  draft: SwapDraft;
  onDraft: (draft: SwapDraft) => void;
  onDone: () => void;
}) {
  const fmt = useFormat();
  const inUnits = denomination.use() === "units";
  const tokens = tokensIn(own);
  const plan = planSwap(tokens, draft);
  const { from } = plan;
  const options = tokens
    .filter((one) =>
      side === "from"
        ? one.balance > 0n && isTraded(one)
        : from && canSwap(from, one),
    )
    .map((one) => {
      const amount = toWhole(one.balance, one.decimals);
      const price = priceOf(one.chainId, one.symbol);
      return { one, amount, usd: price && amount * price };
    })
    // Those without a price come after, and then those the wallet has none of.
    .sort(
      (a, b) =>
        Number(b.amount > 0) - Number(a.amount > 0) ||
        (b.usd ?? -1) - (a.usd ?? -1),
    );

  return (
    <ul className="send-options">
      {options.map(({ one, amount, usd }) => (
        <ChainOption
          key={`${one.chainId} ${one.symbol}`}
          chainId={one.chainId}
          symbol={one.symbol}
          // A swap stays on its chain, so there the symbol says more.
          note={side === "to" ? one.symbol : undefined}
          detail={
            amount === 0
              ? undefined
              : usd === undefined || inUnits
                ? fmt.amount(amount)
                : fmt.usd(usd)
          }
          chosen={one === plan[side]}
          onChoose={() => {
            onDraft(
              side === "from"
                ? // Choosing the other side's token turns the swap around.
                  { from: one, to: one === plan.to ? from?.symbol : draft.to }
                : { ...draft, to: one.symbol },
            );
            onDone();
          }}
        />
      ))}
    </ul>
  );
}
