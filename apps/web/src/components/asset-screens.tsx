import { useState } from "react";
import type { Address } from "viem";
import { useConfig } from "wagmi";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { otherChain, routeFrom } from "../lib/bridge";
import { planSend, type SendDraft } from "../lib/send";
import { portfolioChains } from "../lib/snapshot";
import { usePoolShares } from "../lib/stake-query";
import { STAKEABLE, type Stake } from "../lib/stakes";
import { isTraded, type SwapDraft } from "../lib/swap";
import { balancesOf, chainsOf } from "../lib/transfer";
import type {
  ChainSnapshot,
  Holding,
  PriceOf,
  WalletPart,
} from "../lib/valuation";
import { canSend } from "../lib/wallet";
import { type AssetAction, AssetActions, AssetPanel } from "./asset-panel";
import { DrawerScreens, useScreens } from "./floating-drawer";
import { ReceivePanel } from "./receive-panel";
import { ScanPanel } from "./scan-panel";
import { SendFromPanel, SendToPanel } from "./send-options";
import { SendPanel } from "./send-panel";
import { SlippagePanel } from "./slippage-panel";
import { StakeDetail } from "./stake-detail";
import { StakePanel } from "./stake-panels";
import { SwapPanel, SwapTokenPanel } from "./swap-panel";
import { WrapPanel, wrapChain, wrappable } from "./wrap-panel";

type View =
  | "asset"
  | "pool"
  | "stake"
  | "swap"
  | "swapFrom"
  | "swapTo"
  | "slippage"
  | "send"
  | "from"
  | "to"
  | "receive"
  | "wrap"
  | "scan";

const TITLES: Record<Exclude<View, "asset">, MessageKey> = {
  pool: "poolShare",
  stake: "stake",
  swap: "swap",
  swapFrom: "from",
  swapTo: "to",
  slippage: "slippage",
  send: "send",
  from: "from",
  to: "to",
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
}: {
  asset: Holding;
  parts: WalletPart[];
  priceOf: PriceOf;
  accounts: Address[];
  connected: Address | undefined;
  own: ChainSnapshot[];
}) {
  const t = useTranslate();
  const screens = useScreens<View>("asset");
  const { push, back } = screens;
  const [draft, setDraft] = useState<SendDraft>({ recipient: "" });
  const [swap, setSwap] = useState<SwapDraft>({});
  const { symbol } = asset;
  const sends = canSend(useConfig());
  const sendable = balancesOf(own, symbol);
  const isStakeable = STAKEABLE.has(symbol);
  // The bridge's copies can't be staked.
  const stakeable = sendable.filter((held) => held.symbol === symbol);
  const wrapping = wrapChain(symbol);
  const isCoin = wrapping?.symbol === symbol;
  const { coin, token } = wrapping
    ? wrappable(own, wrapping)
    : { coin: 0n, token: 0n };
  const loaded = own.length === portfolioChains.length;
  const pools = usePoolShares(symbol, parts);
  const [pool, setPool] = useState<Stake>();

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
    { label: "receive", onClick: () => push("receive") },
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
      {(screen) => {
        switch (screen) {
          case "asset":
            return (
              <AssetPanel
                asset={asset}
                parts={parts}
                pools={pools}
                onPool={(one) => {
                  setPool(one);
                  push("pool");
                }}
              >
                <AssetActions actions={actions} />
              </AssetPanel>
            );
          case "pool":
            return pool && <StakeDetail stake={pool} priceOf={priceOf} />;
          case "stake":
            return (
              connected && (
                <StakePanel
                  account={connected}
                  symbol={symbol}
                  held={stakeable}
                  own={own}
                  priceOf={priceOf}
                  onDone={back}
                />
              )
            );
          case "swap":
            return (
              connected && (
                <SwapPanel
                  account={connected}
                  own={own}
                  priceOf={priceOf}
                  draft={swap}
                  onDraft={setSwap}
                  onFrom={() => push("swapFrom")}
                  onTo={() => push("swapTo")}
                  onSlippage={() => push("slippage")}
                  onDone={back}
                />
              )
            );
          case "swapFrom":
          case "swapTo":
            return (
              <SwapTokenPanel
                side={screen === "swapFrom" ? "from" : "to"}
                own={own}
                priceOf={priceOf}
                draft={swap}
                onDraft={setSwap}
                onDone={back}
              />
            );
          case "slippage":
            return <SlippagePanel />;
          case "send":
            return connected ? (
              <SendPanel
                from={connected}
                sendable={sendable}
                own={own}
                priceOf={priceOf}
                draft={draft}
                onDraft={setDraft}
                onFrom={() => push("from")}
                onTo={() => push("to")}
                onDone={back}
              />
            ) : (
              <p className="drawer-note">{t("sendConnect")}</p>
            );
          case "from":
            return (
              <SendFromPanel
                sendable={sendable}
                draft={draft}
                onDraft={setDraft}
                onDone={back}
              />
            );
          case "to":
            return (
              connected && (
                <SendToPanel
                  from={connected}
                  sendable={sendable}
                  draft={draft}
                  onDraft={setDraft}
                  onScan={() => push("scan")}
                  onDone={back}
                />
              )
            );
          case "receive":
            return (
              <ReceivePanel
                symbol={symbol}
                networks={chainsOf(symbol).map(({ name }) => name)}
                accounts={accounts}
              />
            );
          case "wrap":
            return (
              connected &&
              wrapping && (
                <WrapPanel
                  account={connected}
                  chain={wrapping}
                  first={isCoin ? "wrap" : "unwrap"}
                  own={own}
                  priceOf={priceOf}
                  onDone={back}
                />
              )
            );
          case "scan":
            return (
              <ScanPanel
                onScan={(scanned) => {
                  setDraft({ ...draft, recipient: scanned });
                  back();
                }}
              />
            );
        }
      }}
    </DrawerScreens>
  );
}
