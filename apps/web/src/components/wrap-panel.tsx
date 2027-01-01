import { useId, useRef, useState } from "react";
import type { Address } from "viem";
import { useEstimateFeesPerGas } from "wagmi";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { type PortfolioChain, portfolioChains } from "../lib/snapshot";
import { type StakeAction, sendAction } from "../lib/stake-actions";
import { parseAmount, toWhole } from "../lib/transfer";
import { useTransaction } from "../lib/use-transaction";
import type { ChainSnapshot, PriceOf } from "../lib/valuation";
import { AmountField } from "./amount-field";
import { GasNote } from "./gas-note";
import { Spinner } from "./icons";
import { SegmentedControl } from "./segmented-control";
import { ActionError } from "./stake-action";
import { useTokens } from "./stakes";
import { TransactionStatus } from "./transaction-status";

const DECIMALS = 18;
/** Twice the gas it takes, so the fee is still covered if it rises before approval. */
const RESERVED_GAS = 100_000n;

type WrapRequest = Extract<StakeAction, { type: "wrap" }>;

/** The chain whose coin is ETH or PLS, by that coin or by its token, WETH or WPLS. */
export const wrapChain = (symbol: string) =>
  portfolioChains.find((chain) =>
    [chain.symbol, `W${chain.symbol}`].includes(symbol),
  );

/** What a wallet has of a chain's coin, and of the same as a token. */
export function wrappable(own: ChainSnapshot[], chain: PortfolioChain) {
  const snapshot = own.find(({ chainId }) => chainId === chain.id);
  return {
    coin: snapshot?.native.balance ?? 0n,
    token: snapshot?.balances.get(chain.wrapped) ?? 0n,
  };
}

/** Turns ETH or PLS into a token, or back. */
export function WrapPanel({
  account,
  chain,
  first,
  own,
  priceOf,
  onDone,
}: {
  account: Address;
  chain: PortfolioChain;
  /** Which way it starts out. */
  first: "wrap" | "unwrap";
  own: ChainSnapshot[];
  priceOf: PriceOf;
  onDone: () => void;
}) {
  const t = useTranslate();
  const tokens = useTokens();
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [back, setBack] = useState(first === "unwrap");
  const [text, setText] = useState("");
  const [refused, setRefused] = useState<MessageKey>();
  const { mutate, isPending, isSuccess, error, sent, reset } = useTransaction(
    (config, action: WrapRequest, signal) =>
      sendAction(config, account, action, undefined, signal),
  );
  const { data: fees } = useEstimateFeesPerGas({ chainId: chain.id });

  const { id: chainId, symbol } = chain;
  const wrapped = `W${symbol}`;
  const from = back ? wrapped : symbol;

  if (sent) {
    const { amount, back: wasBack } = sent.request;
    return (
      <TransactionStatus
        chainId={chainId}
        hash={sent.hash}
        blockNumber={sent.blockNumber}
        isSuccess={isSuccess}
        error={error}
        done={t(wasBack ? "unwrapped" : "wrapped")}
        onAgain={() => {
          setText("");
          setRefused(undefined);
          reset();
        }}
        onDone={onDone}
      >
        <span className="sent-detail">
          {tokens({ symbol: from, amount: toWhole(amount, DECIMALS) })}
        </span>
      </TransactionStatus>
    );
  }

  const { coin, token } = wrappable(own, chain);
  const balance = back ? token : coin;
  const feePerGas = fees?.maxFeePerGas;
  const max = back
    ? token
    : feePerGas !== undefined
      ? coin - RESERVED_GAS * feePerGas
      : undefined;
  const value = parseAmount(text, DECIMALS);
  const change = () => {
    setRefused(undefined);
    reset();
  };

  return (
    <form
      className="wallet-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (isPending) return;
        const problem =
          value === undefined
            ? "amountInvalid"
            : value > balance
              ? "amountTooMuch"
              : undefined;
        setRefused(problem);
        if (problem) field.current?.focus();
        else if (value) mutate({ type: "wrap", chainId, amount: value, back });
      }}
    >
      <SegmentedControl
        label={t("wrap")}
        options={[
          { value: "wrap", label: `${symbol} → ${wrapped}` },
          { value: "unwrap", label: `${wrapped} → ${symbol}` },
        ]}
        value={back ? "unwrap" : "wrap"}
        disabled={isPending}
        onChange={(way) => {
          setBack(way === "unwrap");
          setText("");
          change();
        }}
      />
      <fieldset className="send-fields" disabled={isPending}>
        <AmountField
          id={id}
          field={field}
          symbol={from}
          decimals={DECIMALS}
          balance={balance}
          max={max}
          text={text}
          value={value}
          price={priceOf(chainId, symbol)}
          invalid={!!refused}
          onText={(next) => {
            setText(next);
            change();
          }}
        />
        {refused && (
          <p id={`${id}-error`} className="wallet-error" role="alert">
            {t(refused)}
          </p>
        )}
      </fieldset>
      <p className="stake-summary">{t("wrapNote", { wrapped, symbol })}</p>
      <ActionError error={error} />
      <GasNote chainId={chainId} own={own} />
      <button
        type="submit"
        className="wallet-action"
        disabled={isPending}
        aria-busy={isPending || undefined}
      >
        {isPending && <Spinner />}
        {isPending ? t("approveInWallet") : t(back ? "unwrapToken" : "wrap")}
      </button>
    </form>
  );
}
