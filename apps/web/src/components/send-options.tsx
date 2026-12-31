import { useRef, useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import {
  arrivesByItself,
  isCopied,
  losesStaking,
  minutesLeft,
  otherChain,
  routeFrom,
} from "../lib/bridge";
import { isPhone } from "../lib/device";
import { useFormat } from "../lib/format";
import { planSend, receiverOf, type SendDraft } from "../lib/send";
import { tokenInfo } from "../lib/token-info";
import {
  type ChainId,
  recipientProblem,
  type TokenBalance,
  toWhole,
} from "../lib/transfer";
import { AddressField, useAddressText } from "./address-field";
import { chainName } from "./asset";
import { TokenLogo } from "./send-card";

/** A token on a chain, to choose for one side. */
export function ChainOption({
  chainId,
  symbol,
  note = chainName(chainId),
  detail,
  chosen,
  disabled,
  onChoose,
}: {
  chainId: ChainId;
  symbol: string;
  /** Below its name. */
  note?: string;
  detail?: string;
  chosen: boolean;
  disabled?: boolean;
  onChoose: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        className="send-option"
        aria-pressed={chosen}
        disabled={disabled}
        onClick={onChoose}
      >
        <TokenLogo symbol={symbol} chainId={chainId} />
        <span className="asset-name">
          <span>{tokenInfo(symbol).name}</span>
          <small>{note}</small>
        </span>
        {detail && <span className="send-option-detail">{detail}</span>}
      </button>
    </li>
  );
}

/** Chooses what to send, when the wallet holds the asset on both chains or a copy of it. */
export function SendFromPanel({
  sendable,
  draft,
  onDraft,
  onDone,
}: {
  sendable: TokenBalance[];
  draft: SendDraft;
  onDraft: (draft: SendDraft) => void;
  onDone: () => void;
}) {
  const fmt = useFormat();
  const plan = planSend(sendable, draft);
  return (
    <ul className="send-options">
      {sendable.map((held) => (
        <ChainOption
          key={`${held.chainId} ${held.symbol}`}
          chainId={held.chainId}
          symbol={held.symbol}
          detail={fmt.amount(toWhole(held.balance, held.decimals))}
          chosen={held === plan?.held}
          onChoose={() => {
            // One that stayed on its chain still does.
            const to = plan?.route ? draft.to : undefined;
            onDraft({ ...draft, from: held, to });
            onDone();
          }}
        />
      ))}
    </ul>
  );
}

/** Chooses who gets it and on which chain. Another chain sends it over the bridge. */
export function SendToPanel({
  from,
  sendable,
  draft,
  onDraft,
  onScan,
  onDone,
}: {
  from: Address;
  sendable: TokenBalance[];
  draft: SendDraft;
  onDraft: (draft: SendDraft) => void;
  onScan: () => void;
  onDone: () => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const field = useRef<HTMLTextAreaElement>(null);
  const [refused, setRefused] = useState<MessageKey>();
  const { address, lookup } = useAddressText(draft.recipient);
  const plan = planSend(sendable, draft);
  if (!plan) return <p className="drawer-note">{t("sendNone")}</p>;

  const { chainId: here, symbol } = plan.held;
  const route = routeFrom(here, symbol);
  /** Why it can't go to that address on that chain. */
  const problemOn = (chainId: ChainId): MessageKey | undefined => {
    const next = planSend(sendable, { ...draft, to: chainId });
    const to =
      next && receiverOf(next, from, { text: draft.recipient, address });
    return to
      ? recipientProblem(to, next.route ? undefined : from)
      : (lookup.problem ?? "addressInvalid");
  };
  const choose = (chainId: ChainId) => {
    if (lookup.pending) return;
    onDraft({ ...draft, to: chainId });
    const problem = problemOn(chainId);
    setRefused(problem);
    if (problem) field.current?.focus();
    else onDone();
  };

  return (
    <form
      className="wallet-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        choose(plan.to);
      }}
    >
      <AddressField
        label={t("address")}
        field={field}
        text={draft.recipient}
        onText={(recipient) => {
          onDraft({ ...draft, recipient });
          setRefused(undefined);
        }}
        onScan={onScan}
        lookup={lookup}
        // A phone could change a name into someone else's.
        autoCorrect={!isPhone()}
        error={lookup.problem ?? refused}
      />
      <ul className="send-options" aria-label={t("network")}>
        <ChainOption
          chainId={here}
          symbol={symbol}
          chosen={plan.to === here}
          disabled={lookup.pending}
          onChoose={() => choose(here)}
        />
        {route && (
          <ChainOption
            chainId={otherChain(here)}
            symbol={route.arrives}
            detail={t("shortMinutes", {
              minutes: fmt.integer(minutesLeft(here)),
            })}
            chosen={plan.to !== here}
            disabled={lookup.pending}
            onChoose={() => choose(otherChain(here))}
          />
        )}
      </ul>
      {route && (
        <p className="pairing-hint">
          {[
            t(arrivesByItself(here) ? "bridgeHint" : "bridgeHintClaim"),
            isCopied(route) &&
              t("bridgeCopy", {
                symbol: route.arrives,
                original: symbol,
                network: chainName(otherChain(here)) ?? "",
              }),
            losesStaking(route) && t("bridgeNoStake"),
          ]
            .filter(Boolean)
            .join(" ")}
        </p>
      )}
    </form>
  );
}
