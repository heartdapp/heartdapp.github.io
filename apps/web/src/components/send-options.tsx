import { useEffect, useRef, useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import {
  arrivesByItself,
  isRenamedCopy,
  losesStaking,
  minutesLeft,
  otherChain,
  routeFrom,
} from "../lib/bridge";
import { isPhone } from "../lib/device";
import { useFormat } from "../lib/format";
import {
  parsePaymentTarget,
  type SavedWallet,
  useSavedWallets,
} from "../lib/saved-wallets";
import { planSend, receiverOf, type SendDraft } from "../lib/send";
import { tokenInfo } from "../lib/token-info";
import {
  type ChainId,
  recipientProblem,
  type TokenBalance,
  toWhole,
} from "../lib/transfer";
import { ShortAddress } from "./address";
import { AddressAvatar } from "./address-avatar";
import { AddressField, useAddressText } from "./address-field";
import { chainName } from "./asset";
import { CheckIcon, ForwardIcon, WalletsIcon } from "./icons";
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
          <span>{tokenInfo(symbol, chainId).name}</span>
          <small>{note}</small>
        </span>
        {detail && <span className="send-option-detail">{detail}</span>}
      </button>
    </li>
  );
}

/** Next destination chain when switching `From` in `SendFromPanel`, preserving Bridge mode without collapsing to Send. */
export function nextFromTarget(
  bridging: boolean,
  held: Pick<TokenBalance, "chainId" | "symbol">,
  currentTo: ChainId | undefined,
): { allowed: boolean; to: ChainId | undefined } {
  if (!bridging) return { allowed: true, to: undefined };
  if (!routeFrom(held.chainId, held.symbol)) {
    return { allowed: false, to: currentTo };
  }
  return {
    allowed: true,
    to: held.chainId === currentTo ? otherChain(held.chainId) : currentTo,
  };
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
  const t = useTranslate();
  const fmt = useFormat();
  const plan = planSend(sendable, draft);
  const bridging = !!plan?.route;
  return (
    <ul className="send-options">
      {sendable.map((held) => {
        const next = nextFromTarget(bridging, held, draft.to);
        const unbridgeable = !next.allowed;
        return (
          <ChainOption
            key={`${held.chainId} ${held.symbol}`}
            chainId={held.chainId}
            symbol={held.symbol}
            note={unbridgeable ? t("bridgeNone") : undefined}
            detail={fmt.amount(toWhole(held.balance, held.decimals))}
            chosen={held === plan?.held}
            disabled={unbridgeable}
            onChoose={() => {
              if (!next.allowed) return;
              onDraft({ ...draft, from: held, to: next.to });
              onDone();
            }}
          />
        );
      })}
    </ul>
  );
}

/** Watched wallets that can receive this send: excludes self unless bridging to another chain is possible. */
export function pickableWallets(
  wallets: readonly SavedWallet[],
  from: Address,
  canBridge: boolean,
): SavedWallet[] {
  if (canBridge) return [...wallets];
  const sender = from.toLowerCase();
  return wallets.filter(({ address }) => address.toLowerCase() !== sender);
}

/** Updates a send draft after picking a watched wallet, clearing stale targetChain locks and bridging when picking self. */
export function applyPickedWallet(
  draft: SendDraft,
  picked: Address,
  {
    from,
    here,
    canBridge,
  }: { from: Address; here: ChainId | undefined; canBridge: boolean },
): SendDraft {
  const selfBridge =
    canBridge &&
    here !== undefined &&
    picked.toLowerCase() === from.toLowerCase();
  return {
    ...draft,
    recipient: picked,
    targetChain: undefined,
    ...(selfBridge ? { to: otherChain(here) } : {}),
  };
}

/** Picks a watched wallet as the recipient of a send or bridge. */
export function SendWalletsPanel({
  from,
  canBridge,
  selected,
  onPick,
}: {
  from: Address;
  canBridge: boolean;
  selected?: Address;
  onPick: (address: Address) => void;
}) {
  const t = useTranslate();
  const wallets = pickableWallets(useSavedWallets(), from, canBridge);

  if (wallets.length === 0) {
    return (
      <div className="wallets-empty">
        <span className="wallets-empty-icon">
          <WalletsIcon />
        </span>
        {t("noWallets")}
      </div>
    );
  }

  return (
    <div className="menu">
      {wallets.map(({ address, name }) => {
        const chosen =
          selected !== undefined &&
          selected.toLowerCase() === address.toLowerCase();
        return (
          <button
            key={address}
            type="button"
            className="menu-row saved-wallet"
            title={address}
            aria-pressed={chosen}
            onClick={() => onPick(address)}
          >
            <span className="menu-row-icon">
              <AddressAvatar address={address} />
            </span>
            <span className="row-label">
              {name || <ShortAddress address={address} />}
            </span>
            {name && (
              <span className="menu-row-value">
                <ShortAddress address={address} />
              </span>
            )}
            {chosen && <CheckIcon />}
          </button>
        );
      })}
    </div>
  );
}

/** Chooses who gets it and on which chain. Another chain sends it over the bridge. */
export function SendToPanel({
  from,
  sendable,
  draft,
  onDraft,
  onScan,
  onWallets,
  onDone,
}: {
  from: Address;
  sendable: TokenBalance[];
  draft: SendDraft;
  onDraft: (draft: SendDraft) => void;
  onScan: () => void;
  onWallets?: () => void;
  onDone: () => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const savedWallets = useSavedWallets();
  const field = useRef<HTMLTextAreaElement>(null);
  const appliedRecipient = useRef<string | undefined>(undefined);
  const [refused, setRefused] = useState<{ for: string; key: MessageKey }>();
  const { address, lookup } = useAddressText(draft.recipient);
  const plan = planSend(sendable, draft);

  const here = plan?.held.chainId;
  const symbol = plan?.held.symbol;
  const route =
    here !== undefined && symbol !== undefined
      ? routeFrom(here, symbol)
      : undefined;
  const pickable = pickableWallets(savedWallets, from, !!route);
  const savedName = address
    ? savedWallets.find(
        (one) => one.address.toLowerCase() === address.toLowerCase(),
      )?.name
    : undefined;
  const targetChain =
    draft.targetChain ?? parsePaymentTarget(draft.recipient)?.chainId;
  const recipientKey = `${draft.recipient}|${targetChain ?? ""}`;
  const canReachTarget =
    targetChain === undefined ||
    (here !== undefined &&
      (targetChain === here || (!!route && targetChain === otherChain(here))));

  useEffect(() => {
    if (
      !plan ||
      targetChain === undefined ||
      !canReachTarget ||
      appliedRecipient.current === recipientKey
    ) {
      return;
    }
    appliedRecipient.current = recipientKey;
    if (draft.to !== targetChain) {
      onDraft({ ...draft, to: targetChain });
    }
  }, [canReachTarget, draft, onDraft, plan, recipientKey, targetChain]);

  if (!plan || here === undefined || symbol === undefined)
    return <p className="drawer-note">{t("sendNone")}</p>;

  const refusedError =
    refused?.for === draft.recipient ? refused.key : undefined;
  const chainMismatchError: MessageKey | undefined =
    targetChain !== undefined && !canReachTarget ? "bridgeNone" : undefined;

  /** Why it can't go to that address on that chain. */
  const problemOn = (chainId: ChainId): MessageKey | undefined => {
    if (lookup.problem) return lookup.problem;
    if (targetChain !== undefined && targetChain !== chainId) {
      return canReachTarget ? "chooseNetwork" : "bridgeNone";
    }
    const next = planSend(sendable, { ...draft, to: chainId });
    const to =
      next && receiverOf(next, from, { text: draft.recipient, address });
    return to
      ? recipientProblem(to, next.route ? undefined : from)
      : "addressInvalid";
  };
  const choose = (chainId: ChainId) => {
    if (lookup.pending) return;
    const problem = problemOn(chainId);
    if (targetChain === undefined || targetChain === chainId) {
      onDraft({ ...draft, to: chainId });
    }
    setRefused(problem ? { for: draft.recipient, key: problem } : undefined);
    if (problem) field.current?.focus();
    else onDone();
  };

  return (
    <form
      className="wallet-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        choose(
          targetChain !== undefined && canReachTarget ? targetChain : plan.to,
        );
      }}
    >
      <AddressField
        label={t("address")}
        field={field}
        text={draft.recipient}
        note={savedName || undefined}
        onText={(recipient, chainId) => {
          const nextChain = chainId ?? parsePaymentTarget(recipient)?.chainId;
          const nextReachable =
            nextChain !== undefined &&
            (nextChain === here || (!!route && nextChain === otherChain(here)));
          appliedRecipient.current = `${recipient}|${nextChain ?? ""}`;
          onDraft(
            nextReachable
              ? { ...draft, recipient, targetChain: nextChain, to: nextChain }
              : { ...draft, recipient, targetChain: nextChain },
          );
          setRefused(undefined);
        }}
        onScan={onScan}
        lookup={lookup}
        // A phone could change a name into someone else's.
        autoCorrect={!isPhone()}
        error={lookup.problem ?? chainMismatchError ?? refusedError}
      />
      {onWallets && pickable.length > 0 && (
        <button type="button" className="menu-row" onClick={onWallets}>
          <span className="menu-row-icon">
            <WalletsIcon />
          </span>
          <span className="row-label">{t("wallets")}</span>
          <span className="menu-row-value">{fmt.integer(pickable.length)}</span>
          <span className="icon-directional">
            <ForwardIcon />
          </span>
        </button>
      )}
      <ul className="send-options" aria-label={t("network")}>
        <ChainOption
          chainId={here}
          symbol={symbol}
          chosen={plan.to === here}
          disabled={
            lookup.pending ||
            (targetChain !== undefined && targetChain !== here)
          }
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
            disabled={
              lookup.pending ||
              (targetChain !== undefined && targetChain !== otherChain(here))
            }
            onChoose={() => choose(otherChain(here))}
          />
        )}
      </ul>
      {route && (
        <p className="pairing-hint">
          {[
            t(arrivesByItself(here) ? "bridgeHint" : "bridgeHintClaim"),
            isRenamedCopy(route) &&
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
