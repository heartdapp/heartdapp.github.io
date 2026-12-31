import { useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import type { SendDraft } from "../lib/send";
import { portfolioChains } from "../lib/snapshot";
import { usePoolShares } from "../lib/stake-query";
import { STAKEABLE } from "../lib/stakes";
import { balancesOf, chainsOf } from "../lib/transfer";
import type { ChainSnapshot, Holding, PriceOf } from "../lib/valuation";
import { type AssetAction, AssetActions, AssetPanel } from "./asset-panel";
import { DrawerScreens, useScreens } from "./floating-drawer";
import { ReceivePanel } from "./receive-panel";
import { ScanPanel } from "./scan-panel";
import { SendFromPanel, SendToPanel } from "./send-options";
import { SendPanel } from "./send-panel";
import { StakePanel } from "./stake-panels";

type View = "asset" | "stake" | "send" | "from" | "to" | "receive" | "scan";

const TITLES: Record<Exclude<View, "asset">, MessageKey> = {
  stake: "stake",
  send: "send",
  from: "from",
  to: "to",
  receive: "receive",
  scan: "scanTitle",
};

/** A token's balance, chains and actions. Stake, Send and Receive push their own screens. */
export function AssetScreens({
  asset,
  priceOf,
  accounts,
  connected,
  own,
}: {
  asset: Holding;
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
  const sendable = balancesOf(own, symbol);
  const isStakeable = STAKEABLE.has(symbol);
  // The bridge's copies can't be staked.
  const stakeable = sendable.filter((held) => held.symbol === symbol);
  const loaded = own.length === portfolioChains.length;
  const pools = usePoolShares(
    accounts,
    symbol,
    asset.chains.filter((held) => held.symbol === symbol),
  );

  const actions: AssetAction[] = [
    ...(isStakeable
      ? [
          {
            label: "stake" as const,
            onClick: stakeable.length ? () => push("stake") : undefined,
          },
        ]
      : []),
    {
      label: "send",
      onClick: sendable.length
        ? () => {
            setDraft({ recipient: "", from: sendable[0] });
            push("send");
          }
        : undefined,
    },
    { label: "receive", onClick: () => push("receive") },
  ];
  const whyNot = (): MessageKey | undefined => {
    if (!connected) return isStakeable ? "stakeConnect" : "sendConnect";
    if (!loaded) return undefined;
    return sendable.length ? "stakeCopies" : "sendNone";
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
              <AssetPanel asset={asset} pools={pools} priceOf={priceOf}>
                <AssetActions actions={actions} whyNot={whyNot()} />
              </AssetPanel>
            );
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
