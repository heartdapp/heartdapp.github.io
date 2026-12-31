import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { type Address, formatUnits, type Hash } from "viem";
import { useConfig, useEstimateFeesPerGas } from "wagmi";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { isDeclined } from "../lib/declined";
import { isPhone } from "../lib/device";
import { formatAmount, formatUsd } from "../lib/format";
import { portfolioChains } from "../lib/snapshot";
import {
  confirmTransaction,
  parseAmount,
  recipientProblem,
  sendToken,
  type TokenBalance,
  type Transfer,
  tidyAmount,
} from "../lib/transfer";
import type { ChainSnapshot } from "../lib/valuation";
import { shortAddress } from "./address";
import { AddressField, useAddressText } from "./address-field";
import { type Asset, chainName } from "./asset";
import { CheckIcon } from "./icons";
import { SegmentedControl } from "./segmented-control";

/** Twice the gas of a plain transfer, so the fee is still covered if it rises before approval. */
const RESERVED_GAS = 42_000n;

/** Sends an asset from the connected wallet, which asks for approval itself. */
export function SendPanel({
  asset: { symbol, chains },
  from,
  sendable,
  own,
  recipient,
  onRecipient,
  onScan,
  onDone,
}: {
  asset: Asset;
  from: Address;
  sendable: TokenBalance[];
  own: ChainSnapshot[];
  /** Kept above, because the scanner fills it in too. */
  recipient: string;
  onRecipient: (text: string) => void;
  onScan: () => void;
  onDone: () => void;
}) {
  const t = useTranslate();
  const id = useId();
  const config = useConfig();
  const queryClient = useQueryClient();
  const recipientField = useRef<HTMLTextAreaElement>(null);
  const amountField = useRef<HTMLInputElement>(null);
  const [chosenChain, setChosenChain] = useState(sendable[0]?.chainId);
  const [amount, setAmount] = useState("");
  const [refused, setRefused] = useState<{
    recipient?: MessageKey;
    amount?: MessageKey;
  }>({});
  const [sent, setSent] = useState<Transfer & { hash: Hash }>();
  const { address: to, lookup } = useAddressText(recipient);

  const { mutate, isPending, isSuccess, error, reset } = useMutation({
    mutationFn: async (transfer: Transfer) => {
      const hash = await sendToken(config, transfer);
      setSent({ ...transfer, hash });
      const { chainId } = transfer.held;
      await confirmTransaction(config, { chainId, hash }, (next) =>
        setSent({ ...transfer, hash: next }),
      );
    },
    // Also runs if the drawer has been closed by then.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["portfolio"] });
    },
  });

  const held =
    sendable.find(({ chainId }) => chainId === chosenChain) ?? sendable[0];
  const isNative = !!held && !held.token;
  const { data: fees } = useEstimateFeesPerGas({
    chainId: held?.chainId,
    query: { enabled: isNative },
  });

  if (sent) {
    const { value, held, hash } = sent;
    const explorer = config.chains.find(({ id }) => id === held.chainId)
      ?.blockExplorers?.default.url;
    return (
      <>
        <div className="sent" aria-live="polite">
          {isSuccess && (
            <span className="sent-icon">
              <CheckIcon />
            </span>
          )}
          <strong>
            {isSuccess
              ? t("sent")
              : error
                ? t("sendUnconfirmed")
                : t("confirming")}
          </strong>
          <span className="sent-detail" title={sent.to}>
            {t("sentTo", {
              amount: `${formatAmount(Number(formatUnits(value, held.decimals)))} ${symbol}`,
              address: shortAddress(sent.to),
            })}
          </span>
        </div>
        <a
          className="wallet-action"
          href={`${explorer}/tx/${hash}`}
          target="_blank"
          rel="noreferrer"
        >
          {t("viewTransaction")}
        </a>
        <button type="button" className="wallet-action" onClick={onDone}>
          {t("done")}
        </button>
      </>
    );
  }

  if (!held) return <p className="drawer-note">{t("sendNone")}</p>;

  const { balance, decimals, chainId } = held;
  const max = !isNative
    ? balance
    : fees && balance - RESERVED_GAS * fees.maxFeePerGas;
  const value = parseAmount(amount, decimals);
  const here = chains.find((chain) => chain.chainId === chainId);
  const price = here?.usd && here.usd / here.amount;
  const nativeSymbol = portfolioChains.find(({ id }) => id === chainId)?.symbol;
  const noGas =
    own.find((one) => one.chainId === chainId)?.native.balance === 0n;
  const change = () => {
    setRefused({});
    reset();
  };

  return (
    <form
      className="wallet-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (lookup.pending || isPending) return;
        const recipientError = to
          ? recipientProblem(to, from)
          : (lookup.problem ?? "addressInvalid");
        const amountError =
          value === undefined
            ? "amountInvalid"
            : value > balance
              ? "amountTooMuch"
              : undefined;
        setRefused({ recipient: recipientError, amount: amountError });
        if (recipientError) recipientField.current?.focus();
        else if (amountError) amountField.current?.focus();
        else if (to && value) mutate({ from, to, value, held });
      }}
    >
      {sendable.length > 1 && (
        <SegmentedControl
          label={t("network")}
          options={sendable.map((one) => ({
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
        <AddressField
          label={t("to")}
          field={recipientField}
          text={recipient}
          onText={(text) => {
            onRecipient(text);
            change();
          }}
          onScan={onScan}
          lookup={lookup}
          // A phone could change a name into someone else's.
          autoCorrect={!isPhone()}
          error={lookup.problem ?? refused.recipient}
        />
        <div className="field">
          <div className="field-header">
            <label className="field-label" htmlFor={id}>
              {t("amount")}
            </label>
            <button
              type="button"
              className="field-action"
              disabled={!max || max <= 0n}
              onClick={() => {
                if (max) setAmount(formatUnits(max, decimals));
                change();
              }}
            >
              {t("max")}
            </button>
          </div>
          <input
            ref={amountField}
            id={id}
            data-vaul-no-drag
            className="send-amount"
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="done"
            placeholder="0"
            value={amount}
            aria-invalid={!!refused.amount}
            aria-describedby={`${id}-available${refused.amount ? ` ${id}-error` : ""}`}
            onChange={({ target }) => {
              setAmount(tidyAmount(target.value));
              change();
            }}
          />
          <span id={`${id}-available`} className="send-available">
            <span>
              {price && value !== undefined
                ? formatUsd(Number(formatUnits(value, decimals)) * price)
                : ""}
            </span>
            <span>
              {t("available", {
                amount: `${formatAmount(Number(formatUnits(balance, decimals)))} ${symbol}`,
              })}
            </span>
          </span>
        </div>
      </fieldset>
      {refused.amount && (
        <p id={`${id}-error`} className="wallet-error" role="alert">
          {t(refused.amount)}
        </p>
      )}
      {error && (
        <p className="wallet-error" role="alert">
          {t(isDeclined(error) ? "declined" : "sendFailed")}
        </p>
      )}
      {noGas && nativeSymbol && (
        <p className="pairing-hint">{t("needGas", { symbol: nativeSymbol })}</p>
      )}
      <button
        type="submit"
        className="wallet-action"
        disabled={lookup.pending || isPending}
      >
        {isPending ? t("approveInWallet") : t("send")}
      </button>
    </form>
  );
}
