import { useState } from "react";
import { type Address, formatUnits, type Hash } from "viem";
import { useConfig, useEstimateFeesPerGas } from "wagmi";
import { useTranslate } from "../i18n";
import { amountText, testAmount } from "../lib/amount";
import {
  arrivesByItself,
  type BridgeRoute,
  type BridgeStep,
  feeOn,
  isHardToSell,
  isRenamedCopy,
  losesStaking,
  minutesLeft,
  otherChain,
  sendBridge,
} from "../lib/bridge";
import {
  rememberSent,
  type SentTransfer,
  useBridgeTerms,
  useStranded,
} from "../lib/bridge-query";
import { isDeclined } from "../lib/declined";
import { useFormat } from "../lib/format";
import { parsePaymentTarget } from "../lib/saved-wallets";
import { planSend, receiverOf, type SendDraft } from "../lib/send";
import {
  type ChainId,
  recipientProblem,
  sendToken,
  type TokenBalance,
  type Transfer,
  toWhole,
} from "../lib/transfer";
import { useAmount } from "../lib/use-amount";
import { useTransaction } from "../lib/use-transaction";
import { type ChainSnapshot, isBridged, type PriceOf } from "../lib/valuation";
import { isMock } from "../mock/config";
import { shortAddress } from "./address";
import { useAddressText } from "./address-field";
import { chainName } from "./asset";
import { GasNote } from "./gas-note";
import { ClockIcon, FlipIcon, Spinner, TestIcon } from "./icons";
import { Keypad } from "./keypad";
import { RollingText } from "./rolling-text";
import { SendAmount, SendCard, SendParty } from "./send-card";
import { TransactionStatus } from "./transaction-status";
import { TransferPanel } from "./transfers";
import "./send.css";

/** Twice the gas each takes, so the fee is still covered if it rises before approval. */
const RESERVED_GAS = { transfer: 42_000n, bridge: 600_000n };

/**
 * Formats a bridge limit rounded directionally (`ceil` for min, `floor` for max) with no `<0.0001`
 * prefix, so any amount obeying the message satisfies `min <= value <= max`.
 */
export function formatBridgeLimit(
  amount: bigint,
  decimals: number,
  locale: string,
  mode: "ceil" | "floor",
): string {
  if (amount <= 0n) {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(
      0,
    );
  }
  const unit = 10n ** BigInt(decimals);
  const whole = amount / unit;
  const shownDecimals =
    whole >= 1_000n
      ? Math.min(2, decimals)
      : amount * 10_000n >= unit
        ? Math.min(4, decimals)
        : Math.min(8, decimals);
  const cut = decimals - shownDecimals;
  let rounded = amount;
  if (cut > 0) {
    const step = 10n ** BigInt(cut);
    rounded =
      mode === "ceil"
        ? ((amount + step - 1n) / step) * step
        : (amount / step) * step;
  }
  const decimal = formatUnits(rounded, decimals) as `${number}`;
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: shownDecimals,
    roundingMode: mode,
  }).format(decimal);
}

interface SendRequest {
  chainId: ChainId;
  transfer: Transfer;
  /** Only for the other chain. */
  bridged?: { route: BridgeRoute; amount: number; sentAt: number };
}

/** What is followed until it arrives. */
const sentTransfer = (
  { transfer: { from: account, to }, bridged }: SendRequest,
  hash: Hash,
): SentTransfer | undefined =>
  bridged && {
    key: hash,
    hash,
    account,
    to,
    from: bridged.route.from,
    symbol: bridged.route.symbol,
    arrives: bridged.route.arrives,
    amount: bridged.amount,
    sentAt: bridged.sentAt,
  };

const STEPS = {
  allow: "bridgeAllow",
  allowing: "confirming",
  send: "approveInWallet",
} as const;

/**
 * Sends an asset from the connected wallet, which asks for approval itself. To another chain, it goes over the
 * bridge.
 */
export function SendPanel({
  from,
  sendable,
  own,
  priceOf,
  draft,
  onDraft,
  onFrom,
  onTo,
  onDone,
}: {
  from: Address;
  sendable: TokenBalance[];
  own: ChainSnapshot[];
  priceOf: PriceOf;
  /** Kept above, because the screens for each side fill it in. */
  draft: SendDraft;
  onDraft: (draft: SendDraft) => void;
  onFrom: () => void;
  onTo: () => void;
  onDone: () => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const config = useConfig();
  const [step, setStep] = useState<BridgeStep>();
  const { address, lookup } = useAddressText(draft.recipient);

  const { mutate, isPending, isSuccess, error, sent, reset } = useTransaction(
    (on, { transfer, bridged }: SendRequest, signal) => {
      if (!bridged) return sendToken(on, transfer, signal);
      return sendBridge(
        on,
        { ...transfer, route: bridged.route },
        setStep,
        signal,
      );
    },
    (request, hash, replaced) => {
      const transfer = sentTransfer(request, hash);
      // The mock chains forget it when the page is reloaded.
      if (transfer && !isMock(config)) rememberSent(transfer, replaced);
    },
  );

  const plan = planSend(sendable, draft);
  const amount = useAmount(
    isPending,
    reset,
    plan ? `${plan.held.chainId}:${plan.held.symbol}` : undefined,
  );

  const route = plan?.route;
  const to = plan && receiverOf(plan, from, { text: draft.recipient, address });
  const isNative = !!plan && !plan.held.token;
  const { data: fees } = useEstimateFeesPerGas({
    chainId: plan?.held.chainId,
    query: { enabled: isNative },
  });
  const feePerGas = fees?.maxFeePerGas;
  const terms = useBridgeTerms(route);
  // Check contract stranding on bridges and on same-chain PulseChain sends (e.g. Ethereum-only Safe via ENS).
  const strandedFrom = route
    ? route.from
    : plan?.to === 369
      ? otherChain(369)
      : undefined;
  const stranded = useStranded(strandedFrom, to);

  if (sent) {
    const transfer = sentTransfer(sent.request, sent.hash);
    if (transfer && !error) {
      return (
        <TransferPanel
          transfer={transfer}
          connected={from}
          own={own}
          onDone={onDone}
        />
      );
    }
    const { value, held, to: sentTo } = sent.request.transfer;
    return (
      <TransactionStatus
        chainId={held.chainId}
        hash={sent.hash}
        blockNumber={sent.blockNumber}
        isSuccess={isSuccess}
        error={error}
        done={t("sent")}
        onAgain={() => {
          setStep(undefined);
          amount.clear();
          reset();
        }}
        onDone={onDone}
      >
        <span className="sent-detail" title={sentTo}>
          {t("sentTo", {
            amount: `${fmt.amount(toWhole(value, held.decimals))} ${held.symbol}`,
            address: shortAddress(sentTo),
          })}
        </span>
      </TransactionStatus>
    );
  }

  if (!plan) return <p className="drawer-note">{t("sendNone")}</p>;

  const { held } = plan;
  const { chainId, symbol, balance, decimals } = held;
  const price = priceOf(chainId, symbol);
  const { value, text, inDollars, onText, onKey, onFlip } = amount.of({
    decimals,
    price,
  });
  const tokens = toWhole(value, decimals);

  const reserved = RESERVED_GAS[route ? "bridge" : "transfer"];
  const max = isNative
    ? feePerGas !== undefined
      ? balance - reserved * feePerGas
      : undefined
    : balance;

  const arrives = route?.arrives ?? symbol;
  const fee = route && terms.data && feeOn(value, terms.data);
  const arriving = toWhole(value - (fee ?? 0n), decimals);
  // A bridged copy isn't worth what its original is, so without a price of its own only its amount shows.
  const priceThere =
    priceOf(plan.to, arrives) ??
    (isBridged(plan.to, arrives) ? undefined : price);
  const inDollarsThere = inDollars && priceThere !== undefined;
  const usdThere = priceThere && arriving * priceThere;
  const textThere = route
    ? amountText(value - (fee ?? 0n), {
        decimals,
        price: inDollarsThere ? priceThere : undefined,
      })
    : text.replace(/\.$/, "");
  const crossing = plan.to !== chainId;
  /** What arrives, if the wallet has some there to send the other way. */
  const flipped = sendable.find(
    (one) => crossing && one.chainId === plan.to && one.symbol === arrives,
  );

  const targetChain =
    draft.targetChain ?? parsePaymentTarget(draft.recipient)?.chainId;
  const recipientError =
    lookup.problem ??
    (targetChain !== undefined && targetChain !== plan.to
      ? route || targetChain === chainId
        ? "chooseNetwork"
        : "bridgeNone"
      : to
        ? recipientProblem(to, crossing ? undefined : from)
        : draft.recipient.trim() && !lookup.pending
          ? "addressInvalid"
          : undefined);
  const needsAddress = !to || !!recipientError;

  const checksStranded = strandedFrom !== undefined && !needsAddress;
  const termsFailed = !!route && terms.isError && !terms.data;
  const strandedFailed = checksStranded && stranded.isError;
  const isStrandedRecipient =
    checksStranded && !stranded.isError && stranded.data === true;
  const strandedBlocked =
    checksStranded && (stranded.isError || stranded.data !== false);

  const available = max !== undefined && max > 0n ? max : undefined;
  const spendableLimit =
    route && terms.data
      ? available !== undefined && terms.data.max < available
        ? terms.data.max
        : available
      : available;
  const test =
    spendableLimit !== undefined &&
    spendableLimit > 0n &&
    (!route ||
      (terms.data !== undefined &&
        terms.data.min <= spendableLimit &&
        terms.data.min <= terms.data.max))
      ? testAmount(
          spendableLimit,
          { decimals, price },
          route ? terms.data?.min : undefined,
        )
      : undefined;

  const inTokens = (amount: bigint, name = symbol) =>
    `${fmt.amount(toWhole(amount, decimals))} ${name}`;
  const bridgeLimit = (limit: bigint, mode: "ceil" | "floor") =>
    `${formatBridgeLimit(limit, decimals, fmt.locale, mode)} ${symbol}`;
  /** Why it can't be sent yet. */
  const waitingFor = () => {
    if (value === 0n) return t("enterAmount");
    if (value > balance || (isNative && max !== undefined && value > max))
      return t("notEnough", { symbol });
    if (!route) {
      if (strandedFailed)
        return t("loadFailed", {
          networks: chainName(otherChain(plan.to)) ?? "",
        });
      if (isStrandedRecipient) return t("send");
      if (strandedBlocked) return t("loading");
      return undefined;
    }
    const { data } = terms;
    if (termsFailed || strandedFailed) return t("bridgeUnknown");
    if (!data || (checksStranded && !isStrandedRecipient && strandedBlocked))
      return t("bridgeChecking");
    if (isStrandedRecipient) return t("bridge");
    if (data.max < data.min) return t("bridgeFull");
    if (value < data.min)
      return t("bridgeMin", { amount: bridgeLimit(data.min, "ceil") });
    if (value > data.max)
      return t("bridgeMax", { amount: bridgeLimit(data.max, "floor") });
    return undefined;
  };
  const waiting = waitingFor();

  const amountProps = {
    inDollars,
    onFlip: price !== undefined ? onFlip : undefined,
  };

  const notes = route
    ? [
        isRenamedCopy(route) &&
          t("bridgeCopy", {
            symbol: arrives,
            original: symbol,
            network: chainName(plan.to) ?? "",
          }),
        losesStaking(route) && t("bridgeNoStake"),
        isHardToSell(route) && t("bridgeThin"),
        !arrivesByItself(chainId) && t("bridgeClaimLater"),
      ].filter(Boolean)
    : [];

  return (
    <form
      className="wallet-form send-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (isPending || lookup.pending) return;
        if (needsAddress) return onTo();
        if (waiting || strandedBlocked || !to) return;
        setStep(undefined);
        mutate({
          chainId,
          transfer: { from, to, value, held },
          bridged: route && { route, amount: arriving, sentAt: Date.now() },
        });
      }}
    >
      <fieldset className="send-sides" disabled={isPending}>
        <SendCard
          label={t("from")}
          heading={
            <SendParty address={from} chainId={chainId} symbol={symbol} />
          }
          onOpen={sendable.length > 1 ? onFrom : undefined}
          details={
            <>
              <span className="send-pills">
                <button
                  type="button"
                  className="send-pill"
                  disabled={!test || test <= 0n}
                  onClick={() => test && amount.setExact(test)}
                >
                  <TestIcon />
                  {t("test")}
                </button>
                <button
                  type="button"
                  className="send-pill"
                  disabled={!max || max <= 0n}
                  onClick={() => max && amount.setExact(max)}
                >
                  {t("max")}
                </button>
              </span>
              <span className="send-balance">{inTokens(balance)}</span>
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
          aria-label={t("switchNetworks")}
          disabled={!flipped}
          onClick={() => {
            onDraft({ ...draft, from: flipped, to: chainId });
            amount.clear();
          }}
        >
          <FlipIcon />
        </button>
        <SendCard
          label={t("to")}
          // Only the bridge changes what arrives.
          same={!route}
          heading={
            to ? (
              <SendParty address={to} chainId={plan.to} symbol={arrives} />
            ) : (
              <span className="send-empty">{t("to")}…</span>
            )
          }
          onOpen={onTo}
          details={
            route && (
              <>
                <span className="send-pill">
                  <ClockIcon />
                  {t("shortMinutes", {
                    minutes: fmt.integer(minutesLeft(chainId)),
                  })}
                </span>
                <span>
                  {!terms.data ? (
                    t("fee", { amount: "—" })
                  ) : terms.data.fee === 0n ? (
                    t("noFee")
                  ) : (
                    <RollingText
                      message="fee"
                      name="amount"
                      value={toWhole(fee ?? 0n, decimals) * (price || 1)}
                      as={price ? "usd" : "amount"}
                      unit={price ? undefined : symbol}
                      wraps={!price}
                    />
                  )}
                </span>
              </>
            )
          }
        >
          <SendAmount
            {...amountProps}
            inDollars={inDollarsThere}
            text={textThere}
            tokens={arriving}
            usd={usdThere}
            symbol={arrives}
          />
        </SendCard>
      </fieldset>
      {isPending && route?.by === "approval" ? (
        <p className="send-note">{t("bridgeTwice")}</p>
      ) : (
        notes.length > 0 && <p className="send-note">{notes.join(" ")}</p>
      )}
      {to && recipientError && (
        <p className="wallet-error" role="alert">
          {t(recipientError)}
        </p>
      )}
      {isStrandedRecipient && (
        <p className="wallet-error" role="alert">
          {t("bridgeStranded", { network: chainName(plan.to) ?? "" })}
        </p>
      )}
      {strandedFailed && (
        <p className="wallet-error" role="alert">
          {route
            ? t("bridgeUnknown")
            : t("loadFailed", {
                networks: chainName(otherChain(plan.to)) ?? "",
              })}
        </p>
      )}
      {error && (
        <p className="wallet-error" role="alert">
          {t(isDeclined(error) ? "declined" : "sendFailed")}
        </p>
      )}
      <GasNote chainId={chainId} own={own} />
      <div className="send-footer">
        <Keypad className="send-keypad" disabled={isPending} onKey={onKey} />
        {(termsFailed || strandedFailed) && (
          <button
            type="button"
            className="wallet-action"
            onClick={() => {
              if (termsFailed) terms.refetch();
              if (strandedFailed) stranded.refetch();
            }}
          >
            {t("tryAgain")}
          </button>
        )}
        <button
          type="submit"
          className="wallet-action send-submit"
          disabled={
            isPending ||
            lookup.pending ||
            (!needsAddress && (!!waiting || strandedBlocked))
          }
          aria-busy={isPending || undefined}
        >
          {isPending && <Spinner />}
          {isPending
            ? t(STEPS[step ?? "send"])
            : lookup.pending
              ? t("ensLooking")
              : needsAddress
                ? t("enterAddress")
                : (waiting ?? t(route ? "bridge" : "send"))}
        </button>
      </div>
    </form>
  );
}
