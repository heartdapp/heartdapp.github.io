import { useState } from "react";
import type { Address } from "viem";
import { useConfig } from "wagmi";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import type { SendDraft } from "../lib/send";
import { portfolioChains } from "../lib/snapshot";
import { usePoolShares } from "../lib/stake-query";
import { STAKEABLE, type Stake } from "../lib/stakes";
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
import { StakeDetail } from "./stake-detail";
import { StakePanel } from "./stake-panels";
import { WrapPanel, wrapChain, wrappable } from "./wrap-panel";

type View =
  | "asset"
  | "pool"
  | "stake"
  | "send"
  | "from"
  | "to"
  | "receive"
  | "wrap"
  | "scan";

const TITLES: Record<Exclude<View, "asset">, MessageKey> = {
  pool: "poolShare",
  stake: "stake",
  send: "send",
  from: "from",
  to: "to",
  receive: "receive",
  wrap: "wrap",
  scan: "scanTitle",
};

/** A token's balance, chains and actions. Stake, Send and Receive push their own screens. */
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

  const actions: AssetAction[] = [
    ...(isStakeable
      ? [
          {
            label: "stake" as const,
            onClick:
              sends && stakeable.length ? () => push("stake") : undefined,
          },
        ]
      : []),
    {
      label: "send",
      onClick:
        sends && sendable.length
          ? () => {
              setDraft({ recipient: "", from: sendable[0] });
              push("send");
            }
          : undefined,
    },
    { label: "receive", onClick: () => push("receive") },
    ...(wrapping
      ? [
          {
            label: isCoin ? ("wrap" as const) : ("unwrapToken" as const),
            onClick:
              sends && (isCoin ? coin : token) > 0n
                ? () => push("wrap")
                : undefined,
          },
        ]
      : []),
  ];
  const whyNot = (): MessageKey | undefined => {
    if (!sends) return "readOnly";
    if (!connected) return isStakeable ? "stakeConnect" : "sendConnect";
    if (!loaded) return undefined;
    if (!sendable.length) return "sendNone";
    return isStakeable ? "stakeCopies" : undefined;
  };

  return (
    <DrawerScreens
      screens={screens}
      titleOf={(screen) =>
        screen === "asset"
          ? symbol
          : ["stake", "send", "receive"].includes(screen)
            ? `${t(TITLES[screen])} ${symbol}`
            : t(TITLES[screen])
      }
    >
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
                <AssetActions actions={actions} whyNot={whyNot()} />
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
