import { useState } from "react";
import type { Address } from "viem";
import { useConfig } from "wagmi";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { otherChain, routeFrom } from "../lib/bridge";
import { parsePaymentTarget } from "../lib/saved-wallets";
import { planSend, type SendDraft } from "../lib/send";
import { portfolioChains } from "../lib/snapshot";
import { usePoolShares } from "../lib/stake-query";
import { STAKEABLE } from "../lib/stakes";
import { isTraded, planSwap, type SwapDraft } from "../lib/swap";
import { balancesOf, chainsOf, tokensIn } from "../lib/transfer";
import { DEFAULT_TWAP_DRAFT } from "../lib/twap";
import {
  type ChainSnapshot,
  type Holding,
  isBridged,
  type PriceOf,
  type WalletPart,
} from "../lib/valuation";
import { canSend } from "../lib/wallet";
import { type AssetAction, AssetActions, AssetPanel } from "./asset-panel";
import { DrawerScreens, useScreens } from "./floating-drawer";
import { ReceivePanel } from "./receive-panel";
import { ScanPanel } from "./scan-panel";
import {
  applyPickedWallet,
  SendFromPanel,
  SendToPanel,
  SendWalletsPanel,
} from "./send-options";
import { SendPanel } from "./send-panel";
import { SlippagePanel } from "./slippage-panel";
import { StakePanel } from "./stake-panels";
import { SwapPanel, SwapTokenPanel } from "./swap-panel";
import { WrapPanel, wrapChain, wrappable } from "./wrap-panel";

type View =
  | "asset"
  | "stake"
  | "swap"
  | "swapFrom"
  | "swapTo"
  | "slippage"
  | "send"
  | "from"
  | "to"
  | "wallets"
  | "receive"
  | "wrap"
  | "scan";

const TITLES: Record<Exclude<View, "asset">, MessageKey> = {
  stake: "stake",
  swap: "swap",
  swapFrom: "from",
  swapTo: "to",
  slippage: "slippage",
  send: "send",
  from: "from",
  to: "to",
  wallets: "wallets",
  receive: "receive",
  wrap: "wrap",
  scan: "scanTitle",
};

/** A token's balance, chains and actions. Each action pushes its own screen. */
export function AssetScreens({
  asset,
  parts,
  priceOf,
  accounts,
  connected,
  own,
  onClose,
}: {
  asset: Holding;
  parts: WalletPart[];
  priceOf: PriceOf;
  accounts: Address[];
  connected: Address | undefined;
  own: ChainSnapshot[];
  onClose: () => void;
}) {
  const t = useTranslate();
  const screens = useScreens<View>("asset");
  const { push, back } = screens;
  const [draft, setDraft] = useState<SendDraft>({ recipient: "" });
  const [swap, setSwap] = useState<SwapDraft>({});
  const [swapMeta, setSwapMeta] = useState<{
    totalAmount: bigint;
    inDollars: boolean;
  }>({ totalAmount: 0n, inDollars: true });
  const [lastConnected, setLastConnected] = useState(connected);
  if (connected !== lastConnected) {
    setLastConnected(connected);
    setDraft({ recipient: "" });
    setSwap({});
    setSwapMeta({ totalAmount: 0n, inDollars: true });
  }
  const { symbol } = asset;
  const sends = canSend(useConfig());
  const sendable = balancesOf(own, symbol);
  const isStakeable = STAKEABLE.has(symbol);
  // The bridge's copies can't be staked.
  const stakeable = sendable.filter(
    (held) => held.symbol === symbol && !isBridged(held.chainId, held.symbol),
  );
  const wrapping = wrapChain(symbol);
  const isCoin = wrapping?.symbol === symbol;
  const { coin, token } = wrapping
    ? wrappable(own, wrapping)
    : { coin: 0n, token: 0n };
  const loaded = own.length === portfolioChains.length;
  const pools = usePoolShares(symbol, parts);

  const swappable = sendable.find(isTraded);
  const bridgeable = sendable.find((held) =>
    routeFrom(held.chainId, held.symbol),
  );
  /** Why nothing can be done with any of it. */
  const stuck = (): MessageKey | undefined => {
    if (!sends) return "readOnly";
    if (!connected) return "sendConnect";
    return loaded && !sendable.length ? "sendNone" : undefined;
  };
  /** An action that takes some of the asset, when there is some it works for. */
  const taking = (
    label: MessageKey,
    works: boolean,
    onClick: () => void,
    whyNot?: MessageKey,
  ): AssetAction => ({
    label,
    onClick: sends && works ? onClick : undefined,
    whyNot: stuck() ?? (loaded ? whyNot : undefined),
  });
  const openSend = (next: Omit<SendDraft, "recipient">) => {
    setDraft({ recipient: "", ...next });
    push("send");
  };

  const actions: AssetAction[] = [
    ...(isStakeable
      ? [
          taking(
            "stake",
            stakeable.length > 0,
            () => push("stake"),
            "stakeCopies",
          ),
        ]
      : []),
    taking(
      "swap",
      !!swappable,
      () => {
        setSwap({ from: swappable });
        push("swap");
      },
      "swapNoMarket",
    ),
    taking("send", sendable.length > 0, () => openSend({ from: sendable[0] })),
    taking(
      "bridge",
      !!bridgeable,
      () =>
        bridgeable &&
        openSend({ from: bridgeable, to: otherChain(bridgeable.chainId) }),
      "bridgeNone",
    ),
    {
      label: "receive",
      onClick: accounts.length > 0 ? () => push("receive") : undefined,
      whyNot: accounts.length === 0 ? "sendConnect" : undefined,
    },
    ...(wrapping
      ? [
          taking(
            isCoin ? "wrap" : "unwrapToken",
            (isCoin ? coin : token) > 0n,
            () => push("wrap"),
          ),
        ]
      : []),
  ];
  const titleOf = (screen: View) => {
    if (screen === "asset") return symbol;
    const crosses = screen === "send" && planSend(sendable, draft)?.route;
    const title = t(crosses ? "bridge" : TITLES[screen]);
    return ["stake", "send", "receive"].includes(screen)
      ? `${title} ${symbol}`
      : title;
  };

  return (
    <DrawerScreens screens={screens} titleOf={titleOf}>
      {(screen, active) => {
        switch (screen) {
          case "asset":
            return (
              <AssetPanel
                asset={asset}
                parts={parts}
                pools={pools}
                priceOf={priceOf}
              >
                <AssetActions actions={actions} />
              </AssetPanel>
            );
          case "stake":
            return connected ? (
              <StakePanel
                key={connected}
                account={connected}
                symbol={symbol}
                held={stakeable}
                own={own}
                priceOf={priceOf}
                onDone={onClose}
              />
            ) : (
              <p className="drawer-note">{t("sendConnect")}</p>
            );
          case "swap":
            return connected ? (
              <SwapPanel
                key={connected}
                account={connected}
                own={own}
                priceOf={priceOf}
                draft={swap}
                onDraft={setSwap}
                onMeta={setSwapMeta}
                onFrom={() => push("swapFrom")}
                onTo={() => push("swapTo")}
                onSlippage={() => push("slippage")}
                onDone={onClose}
              />
            ) : (
              <p className="drawer-note">{t("sendConnect")}</p>
            );
          case "swapFrom":
          case "swapTo":
            return connected ? (
              <SwapTokenPanel
                key={connected}
                side={screen === "swapFrom" ? "from" : "to"}
                own={own}
                priceOf={priceOf}
                draft={swap}
                onDraft={setSwap}
                onDone={back}
              />
            ) : (
              <p className="drawer-note">{t("sendConnect")}</p>
            );
          case "slippage": {
            const swapPlan = planSwap(tokensIn(own), swap);
            return (
              <SlippagePanel
                onDone={back}
                twap={{
                  from: swapPlan.from,
                  to: swapPlan.to,
                  totalAmount: swapMeta.totalAmount,
                  inDollars: swapMeta.inDollars,
                  price:
                    swapPlan.from &&
                    priceOf(swapPlan.from.chainId, swapPlan.from.symbol),
                  priceTo:
                    swapPlan.to &&
                    priceOf(swapPlan.to.chainId, swapPlan.to.symbol),
                  draft: swap.twap ?? DEFAULT_TWAP_DRAFT,
                  onDraft: (nextTwap) =>
                    setSwap((current) => ({ ...current, twap: nextTwap })),
                }}
              />
            );
          }
          case "send":
            return connected ? (
              <SendPanel
                key={connected}
                from={connected}
                sendable={sendable}
                own={own}
                priceOf={priceOf}
                draft={draft}
                onDraft={setDraft}
                onFrom={() => push("from")}
                onTo={() => push("to")}
                onDone={onClose}
              />
            ) : (
              <p className="drawer-note">{t("sendConnect")}</p>
            );
          case "from":
            return connected ? (
              <SendFromPanel
                key={connected}
                sendable={sendable}
                draft={draft}
                onDraft={setDraft}
                onDone={back}
              />
            ) : (
              <p className="drawer-note">{t("sendConnect")}</p>
            );
          case "to":
            return connected ? (
              <SendToPanel
                key={connected}
                from={connected}
                sendable={sendable}
                draft={draft}
                onDraft={setDraft}
                onScan={() => push("scan")}
                onWallets={() => push("wallets")}
                onDone={back}
              />
            ) : (
              <p className="drawer-note">{t("sendConnect")}</p>
            );
          case "wallets": {
            if (!connected)
              return <p className="drawer-note">{t("sendConnect")}</p>;
            const plan = planSend(sendable, draft);
            const here = plan?.held.chainId;
            const canBridge =
              plan !== undefined &&
              !!routeFrom(plan.held.chainId, plan.held.symbol);
            const selected = parsePaymentTarget(draft.recipient)?.address;
            return (
              <SendWalletsPanel
                key={connected}
                from={connected}
                canBridge={canBridge}
                selected={selected}
                onPick={(picked) => {
                  setDraft((current) =>
                    applyPickedWallet(current, picked, {
                      from: connected,
                      here,
                      canBridge,
                    }),
                  );
                  back();
                }}
              />
            );
          }
          case "receive":
            return accounts.length > 0 ? (
              <ReceivePanel
                key={connected ?? accounts[0]}
                symbol={symbol}
                networks={chainsOf(symbol).map(({ name }) => name)}
                accounts={accounts}
              />
            ) : (
              <p className="drawer-note">{t("sendConnect")}</p>
            );
          case "wrap":
            return !connected ? (
              <p className="drawer-note">{t("sendConnect")}</p>
            ) : (
              wrapping && (
                <WrapPanel
                  key={connected}
                  account={connected}
                  chain={wrapping}
                  first={isCoin ? "wrap" : "unwrap"}
                  own={own}
                  priceOf={priceOf}
                  onDone={onClose}
                />
              )
            );
          case "scan":
            return (
              <ScanPanel
                active={active}
                onScan={(scanned, chainId) => {
                  setDraft((current) => ({
                    ...current,
                    recipient: scanned,
                    targetChain: chainId,
                  }));
                  back();
                }}
              />
            );
        }
      }}
    </DrawerScreens>
  );
}
