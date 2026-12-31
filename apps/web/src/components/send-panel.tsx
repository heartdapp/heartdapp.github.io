import { useState } from "react";
import type { Address, Hash } from "viem";
import { useEstimateFeesPerGas } from "wagmi";
import { useTranslate } from "../i18n";
import { amountText, testAmount } from "../lib/amount";
import {
  arrivesByItself,
  type BridgeRoute,
  type BridgeStep,
  feeOn,
  isCopied,
  isHardToSell,
  losesStaking,
  minutesLeft,
  sendBridge,
} from "../lib/bridge";
import {
  rememberSent,
  type SentTransfer,
  useBridgeTerms,
  useStranded,
} from "../lib/bridge-query";
import { isDeclined } from "../lib/declined";
import { isDemo } from "../lib/demo";
import { useFormat } from "../lib/format";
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
import type { ChainSnapshot, PriceOf } from "../lib/valuation";
import { shortAddress } from "./address";
import { useAddressText } from "./address-field";
import { chainName } from "./asset";
import { GasNote } from "./gas-note";
import { ClockIcon, FlipIcon, TestIcon } from "./icons";
import { Keypad } from "./keypad";
import { RollingText } from "./rolling-text";
import { SendAmount, SendCard, SendParty } from "./send-card";
import { TransactionStatus } from "./transaction-status";
import { TransferPanel } from "./transfers";
import "./send.css";

/** Twice the gas each takes, so the fee is still covered if it rises before approval. */
const RESERVED_GAS = { transfer: 42_000n, bridge: 600_000n };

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
  const [step, setStep] = useState<BridgeStep>();
  const { address, lookup } = useAddressText(draft.recipient);

  const { mutate, isPending, isSuccess, error, sent, reset } = useTransaction(
    (config, { transfer, bridged }: SendRequest) => {
      if (!bridged) return sendToken(config, transfer);
      return sendBridge(config, { ...transfer, route: bridged.route }, setStep);
    },
    (request, hash, replaced) => {
      const transfer = sentTransfer(request, hash);
      // The mock chains forget it when the page is reloaded.
      if (transfer && !isDemo(from)) rememberSent(transfer, replaced);
    },
  );

  const amount = useAmount(isPending, reset);

  const plan = planSend(sendable, draft);
  const route = plan?.route;
  const to = plan && receiverOf(plan, from, { text: draft.recipient, address });
  const isNative = !!plan && !plan.held.token;
  const { data: fees } = useEstimateFeesPerGas({
    chainId: plan?.held.chainId,
    query: { enabled: isNative },
  });
  const feePerGas = fees?.maxFeePerGas;
  const terms = useBridgeTerms(route);
  const stranded = useStranded(route?.from, to);

  if (sent) {
    const transfer = sentTransfer(sent.request, sent.hash);
    if (transfer) {
      return (
        <TransferPanel
          transfer={transfer}
          connected={from}
          own={own}
          onDone={onDone}
        />
      );
    }
    const { value, held, to } = sent.request.transfer;
    return (
      <TransactionStatus
        chainId={held.chainId}
        hash={sent.hash}
        isSuccess={isSuccess}
        error={error}
        done={t("sent")}
        onDone={onDone}
      >
        <span className="sent-detail" title={to}>
          {t("sentTo", {
            amount: `${fmt.amount(toWhole(value, held.decimals))} ${held.symbol}`,
            address: shortAddress(to),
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
  const max = isNative ? feePerGas && balance - reserved * feePerGas : balance;

  const arrives = route?.arrives ?? symbol;
  const fee = route && terms.data && feeOn(value, terms.data);
  const arriving = toWhole(value - (fee ?? 0n), decimals);
  // A copy isn't worth what its original is, so without a price of its own only its amount shows.
  const copied = !!route && isCopied(route);
  const priceThere = priceOf(plan.to, arrives) ?? (copied ? undefined : price);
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

  const recipientError =
    lookup.problem ??
    (to
      ? recipientProblem(to, crossing ? undefined : from)
      : draft.recipient.trim() && !lookup.pending
        ? "addressInvalid"
        : undefined);
  const inTokens = (amount: bigint, name = symbol) =>
    `${fmt.amount(toWhole(amount, decimals))} ${name}`;
  /** Why it can't be sent yet. */
  const waitingFor = () => {
    if (value === 0n) return t("enterAmount");
    if (value > balance) return t("notEnough", { symbol });
    if (!route) return undefined;
    const { data } = terms;
    if (terms.isError && !data) return t("bridgeUnknown");
    if (!data || stranded.isLoading) return t("bridgeChecking");
    if (stranded.data) return t("bridge");
    if (data.max < data.min) return t("bridgeFull");
    if (value < data.min) return t("bridgeMin", { amount: inTokens(data.min) });
    if (value > data.max) return t("bridgeMax", { amount: inTokens(data.max) });
    return undefined;
  };
  const waiting = waitingFor();
  const needsAddress = !to || !!recipientError;

  const amountProps = { inDollars, onFlip };

  const notes = route
    ? [
        copied &&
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
        if (waiting || stranded.data || !to) return;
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
                  onClick={() =>
                    amount.setExact(
                      testAmount(
                        balance,
                        { decimals, price },
                        route && terms.data?.min,
                      ),
                    )
                  }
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
      {route && stranded.data && (
        <p className="wallet-error" role="alert">
          {t("bridgeStranded", { network: chainName(plan.to) ?? "" })}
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
        {terms.isError && !terms.data && (
          <button
            type="button"
            className="wallet-action"
            onClick={() => terms.refetch()}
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
            (!needsAddress && (!!waiting || !!stranded.data))
          }
        >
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
