import { type QueryClient, QueryClientContext } from "@tanstack/react-query";
import { useContext, useEffect, useState } from "react";
import { type Address, getAddress } from "viem";
import { useConfig, useEstimateFeesPerGas } from "wagmi";
import { useTranslate } from "../i18n";
import { amountText, amountValue } from "../lib/amount";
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
import {
  type CreateTwapRequest,
  DEFAULT_TWAP_DRAFT,
  estimateKeeperGas,
  estimateTwapOutput,
  formatTwapDuration,
  onChainFloorOf,
  planTwapChunks,
  sendCreateTwapOrder,
  TWAP_MAX_CHUNKS,
  twapAddressFor,
} from "../lib/twap";
import {
  clearPendingTwap,
  rememberPendingTwap,
  removeKeeperKey,
  saveKeeperKey,
} from "../lib/twap-keeper";
import { useAmount } from "../lib/use-amount";
import { useTransaction } from "../lib/use-transaction";
import type { ChainSnapshot, PriceOf } from "../lib/valuation";
import { createKeeperKey } from "../lib/wallet";
import { isMock } from "../mock/config";
import { chainName } from "./asset";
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

type SwapRequest =
  | {
      kind: "swap";
      chainId: ChainId;
      quote: SwapQuote;
      minimum: bigint;
      slippage: string;
    }
  | ({ kind: "twap"; chunks: number } & CreateTwapRequest);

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
  onMeta,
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
  /** Reports the current amount and denomination so TWAP settings can compute live estimates. */
  onMeta?: (meta: { totalAmount: bigint; inDollars: boolean }) => void;
  onFrom: () => void;
  onTo: () => void;
  onSlippage: () => void;
  onDone: () => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const config = useConfig();
  const queryClient = useContext(QueryClientContext);
  const [step, setStep] = useState<SwapStep>();
  const { mutate, isPending, isSuccess, error, sent, reset } = useTransaction(
    async (on, request: SwapRequest, signal) => {
      if (request.kind === "twap") {
        const mock = isMock(on);
        saveKeeperKey(mock, request.keeper.address, request.keeper.privateKey);
        try {
          return await sendCreateTwapOrder(
            on,
            account,
            request,
            setStep,
            signal,
          );
        } catch (err) {
          clearPendingTwap(request.keeper.address);
          removeKeeperKey(mock, request.keeper.address);
          throw err;
        }
      }
      return sendSwap(
        on,
        account,
        {
          quote: request.quote,
          minimum: request.minimum,
          slippage: request.slippage,
          maxImpact: TOO_MUCH,
        },
        setStep,
        signal,
      );
    },
    (request, hash) => {
      if (request.kind !== "twap") return;
      const contract = twapAddressFor(config, request.chainId);
      if (!contract) return;
      const nowMs = Date.now();
      rememberPendingTwap(
        {
          key: `pending:${request.chainId}:${request.keeper.address.toLowerCase()}`,
          chainId: request.chainId,
          contract,
          orderId: 0n,
          owner: account,
          keeper: request.keeper.address,
          tokenIn: request.from.token,
          tokenOut: request.to.token,
          symbolIn: request.from.symbol,
          symbolOut: request.to.symbol,
          decimalsIn: request.from.decimals,
          decimalsOut: request.to.decimals,
          totalAmount: request.totalAmount,
          remaining: request.totalAmount,
          chunkSize: request.chunkSize,
          minOutPerChunk: request.minOutPerChunk,
          totalReceived: 0n,
          createdAt: Math.floor(nowMs / 1_000),
          lastExecutedAt: 0,
          lastExecutedBlock: 0n,
          minInterval: request.intervalSeconds,
          totalChunks: request.chunks,
          filledChunks: 0,
          active: true,
          chainTime: Math.floor(nowMs / 1_000),
          chainBlock: 0n,
          fetchedAt: nowMs,
        },
        hash,
      );
    },
  );
  const { from, to } = planSwap(tokensIn(own), draft);
  const amount = useAmount(
    isPending,
    reset,
    from ? `${from.chainId}:${from.symbol}` : undefined,
  );
  const percent = slippage.use();
  const twap = draft.twap ?? DEFAULT_TWAP_DRAFT;

  const isNative = !!from && !from.token;
  const { data: fees } = useEstimateFeesPerGas({
    chainId: from?.chainId,
    query: { enabled: isNative || twap.enabled },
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

  useEffect(() => {
    onMeta?.({ totalAmount: value, inDollars });
  }, [onMeta, value, inDollars]);

  const chunkInDollars =
    price !== undefined &&
    (twap.chunkUnit ? twap.chunkUnit === "usd" : inDollars);
  const chunkSize =
    twap.enabled && twap.chunkText
      ? amountValue(
          { text: twap.chunkText },
          {
            decimals: from?.decimals ?? 18,
            price: chunkInDollars ? price : undefined,
          },
        )
      : 0n;
  const twapPlan =
    twap.enabled && value > 0n && chunkSize > 0n
      ? planTwapChunks(value, chunkSize, twap.intervalSeconds, from?.chainId)
      : undefined;
  const isTwap = Boolean(twapPlan && twapPlan.chunks > 1);
  const quoteAmount = isTwap && twapPlan ? twapPlan.firstChunk : value;
  const twapContract = from ? twapAddressFor(config, from.chainId) : undefined;
  const keeperGas =
    isTwap && twapPlan && !twapPlan.tooManyChunks
      ? estimateKeeperGas(twapPlan.chunks, feePerGas)
      : undefined;

  const quoted = useSwapQuote(
    from && to && quoteAmount > 0n
      ? { from, to, amount: quoteAmount }
      : undefined,
    isPending || !!sent,
  );

  if (sent) {
    if (sent.request.kind === "twap") {
      const {
        chainId,
        chunks,
        chunkSize: sentChunk,
        from: sentFrom,
        to: sentTo,
      } = sent.request;
      return (
        <TransactionStatus
          chainId={chainId}
          hash={sent.hash}
          isSuccess={isSuccess}
          error={error}
          done={t("twapStarted")}
          onDone={onDone}
        >
          <span className="sent-detail">
            {t("twapStartedDetail", {
              count: fmt.integer(chunks),
              amount: inTokens(sentChunk, sentFrom, fmt.language),
              symbol: sentTo.symbol,
            })}
          </span>
          <span className="sent-detail">{t("twapKeepOpen")}</span>
        </TransactionStatus>
      );
    }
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

  const quote = (to && quoteAmount > 0n && quoted.data) || undefined;
  const minimum = quote && minimumOf(quote.amountOut, percent);
  const displayedOut =
    quote && isTwap && twapPlan
      ? estimateTwapOutput(value, twapPlan.firstChunk, quote.amountOut)
      : (quote?.amountOut ?? 0n);
  const arriving = quote ? toWhole(displayedOut, quote.to.decimals) : 0;
  const priceThere = to && priceOf(chainId, to.symbol);
  const inDollarsThere = inDollars && priceThere !== undefined;
  const failed = !!to && quoteAmount > 0n && quoted.isError;
  const nativeSnapshot = own.find((snap) => snap.chainId === chainId)?.native;
  const nativeBalance = nativeSnapshot?.balance ?? 0n;
  const nativeShort =
    isTwap &&
    keeperGas !== undefined &&
    (isNative
      ? value + keeperGas + RESERVED_GAS * (feePerGas ?? 0n) > balance
      : keeperGas + RESERVED_GAS * (feePerGas ?? 0n) > nativeBalance);

  /** Why it can't be swapped yet. */
  const waitingFor = () => {
    if (!to) return undefined;
    if (value === 0n) return t("enterAmount");
    if (value > balance || (isNative && max !== undefined && value > max))
      return t("notEnough", { symbol });
    if (twap.enabled && chunkSize === 0n) return t("twapEnterChunk");
    if (twapPlan?.tooManyChunks) {
      return t("twapTooMany", { max: fmt.integer(TWAP_MAX_CHUNKS) });
    }
    if (isTwap && !twapContract) {
      return t("twapNotDeployed", { network: chainName(chainId) ?? "" });
    }
    if (nativeShort && nativeSnapshot) {
      return t("needGas", { symbol: nativeSnapshot.symbol });
    }
    if (quoted.isFetching) return t("swapFinding");
    if (failed) return t("swapUnknown");
    if (quoted.isPlaceholderData || quoted.data === undefined)
      return t("swapFinding");
    if (!quote || !minimum) return t("swapNone");
    if (quote.impact > TOO_MUCH) return t("swapTooMuch");
    if (isTwap && keeperGas === undefined) return t("loading");
    return undefined;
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

  const maxForClick = (() => {
    if (!max || max <= 0n) return undefined;
    if (
      !isNative ||
      !twap.enabled ||
      chunkSize <= 0n ||
      feePerGas === undefined
    )
      return max;
    const maxPlan = planTwapChunks(
      max,
      chunkSize,
      twap.intervalSeconds,
      chainId,
    );
    if (!maxPlan || maxPlan.chunks <= 1 || maxPlan.tooManyChunks) return max;
    const maxKeeperGas = estimateKeeperGas(maxPlan.chunks, feePerGas) ?? 0n;
    return max > maxKeeperGas ? max - maxKeeperGas : 0n;
  })();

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
        if (isTwap && twapPlan && keeperGas !== undefined) {
          const keeper = createKeeperKey();
          mutate({
            kind: "twap",
            chainId,
            from,
            to,
            totalAmount: value,
            chunkSize: twapPlan.firstChunk,
            intervalSeconds: twap.intervalSeconds,
            minOutPerChunk: onChainFloorOf(quote.amountOut),
            gasStipend: keeperGas,
            keeper,
            chunks: twapPlan.chunks,
          });
          return;
        }
        mutate({ kind: "swap", chainId, quote, minimum, slippage: percent });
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
                disabled={!maxForClick || maxForClick <= 0n}
                onClick={() => maxForClick && amount.setExact(maxForClick)}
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
            onDraft({ from: to, to: symbol, twap });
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
                  {twap.enabled ? `${t("twap")} · ` : ""}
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
              text={amountText(displayedOut, {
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
            {t("swapTwice", {
              name: isTwap ? t("twap") : quote.exchange.name,
            })}
          </p>
        ) : (
          !failed &&
          quote &&
          minimum &&
          (isTwap && twapPlan ? (
            <p className="send-note">
              {t("twapSummary", {
                count: fmt.integer(twapPlan.chunks),
                amount: inTokens(twapPlan.firstChunk, from, fmt.language),
                interval: formatTwapDuration(
                  twap.intervalSeconds,
                  t,
                  fmt.integer,
                ),
                share: fmt.share(quote.impact),
              })}{" "}
              {t("twapKeepOpen")}
            </p>
          ) : (
            <p className="send-note">
              {t("swapLeast", {
                amount: inTokens(minimum, quote.to, fmt.language),
                name: quote.exchange.name,
              })}
            </p>
          ))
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
            ? (waiting ??
              t(to ? (isTwap ? "twapStart" : "swap") : "chooseToken"))
            : step === "allow"
              ? t("stakeAllow", {
                  name: isTwap ? t("twap") : (quote?.exchange.name ?? ""),
                })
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
                  {
                    from: one,
                    to: one === plan.to ? from?.symbol : draft.to,
                    twap: draft.twap,
                  }
                : { ...draft, to: one.symbol },
            );
            onDone();
          }}
        />
      ))}
    </ul>
  );
}
