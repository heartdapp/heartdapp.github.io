import { useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { portfolioChains } from "../lib/snapshot";
import { useAssetStakes } from "../lib/stake-query";
import { balancesOf, chainsOf } from "../lib/transfer";
import type { ChainSnapshot, Holding, PriceOf } from "../lib/valuation";
import { AssetPanel } from "./asset-panel";
import { DrawerScreens, useScreens } from "./floating-drawer";
import { ReceivePanel } from "./receive-panel";
import { ScanPanel } from "./scan-panel";
import { SendPanel } from "./send-panel";
import { StakesPanel } from "./stakes";

type View = "asset" | "stakes" | "send" | "receive" | "scan";

const TITLES: Record<Exclude<View, "asset" | "stakes">, MessageKey> = {
  send: "send",
  receive: "receive",
  scan: "scanTitle",
};

/** An asset's balance, chains, stakes and actions. Stakes, Send and Receive push their own screens. */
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
  const [recipient, setRecipient] = useState("");
  const { symbol } = asset;
  const sendable = balancesOf(own, symbol);
  const loaded = own.length === portfolioChains.length;
  const stakes = useAssetStakes(asset, accounts);

  return (
    <DrawerScreens
      screens={screens}
      titleOf={(screen) =>
        screen === "asset"
          ? symbol
          : screen === "stakes"
            ? t("stakes")
            : `${t(TITLES[screen])} ${symbol}`
      }
    >
      {(screen) => {
        switch (screen) {
          case "asset":
            return (
              <AssetPanel
                asset={asset}
                stakes={stakes}
                priceOf={priceOf}
                canSend={sendable.length > 0}
                whyNot={
                  !connected ? "sendConnect" : loaded ? "sendNone" : undefined
                }
                onStakes={() => push("stakes")}
                onSend={() => {
                  setRecipient("");
                  push("send");
                }}
                onReceive={() => push("receive")}
              />
            );
          case "stakes":
            return (
              stakes && <StakesPanel stakes={stakes.stakes} priceOf={priceOf} />
            );
          case "send":
            return connected ? (
              <SendPanel
                asset={asset}
                from={connected}
                sendable={sendable}
                own={own}
                priceOf={priceOf}
                recipient={recipient}
                onRecipient={setRecipient}
                onScan={() => push("scan")}
                onDone={back}
              />
            ) : (
              <p className="drawer-note">{t("sendConnect")}</p>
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
                  setRecipient(scanned);
                  back();
                }}
              />
            );
        }
      }}
    </DrawerScreens>
  );
}
