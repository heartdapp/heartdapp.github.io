import { useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { portfolioChains } from "../lib/snapshot";
import { balancesOf, chainsOf } from "../lib/transfer";
import type { ChainSnapshot } from "../lib/valuation";
import type { Asset } from "./asset";
import { AssetPanel } from "./asset-panel";
import { DrawerScreens, useScreens } from "./floating-drawer";
import { ReceivePanel } from "./receive-panel";
import { ScanPanel } from "./scan-panel";
import { SendPanel } from "./send-panel";

type View = "asset" | "send" | "receive" | "scan";

const TITLES: Record<Exclude<View, "asset">, MessageKey> = {
  send: "send",
  receive: "receive",
  scan: "scanTitle",
};

/** An asset's balance, chains and actions. Send and Receive push their own screens. */
export function AssetScreens({
  asset,
  accounts,
  connected,
  own,
}: {
  asset: Asset;
  accounts: Address[];
  connected: Address | undefined;
  own: ChainSnapshot[];
}) {
  const t = useTranslate();
  const screens = useScreens<View>("asset");
  const { push, back } = screens;
  const [recipient, setRecipient] = useState("");
  const { symbol, chainId } = asset;
  const onThisRow = (id: number) => chainId === undefined || id === chainId;
  const sendable = balancesOf(own, symbol).filter((held) =>
    onThisRow(held.chainId),
  );
  const loaded = own.length === portfolioChains.length;

  return (
    <DrawerScreens
      screens={screens}
      titleOf={(screen) =>
        screen === "asset" ? symbol : `${t(TITLES[screen])} ${symbol}`
      }
    >
      {(screen) => {
        switch (screen) {
          case "asset":
            return (
              <AssetPanel
                asset={asset}
                canSend={sendable.length > 0}
                whyNot={
                  !connected ? "sendConnect" : loaded ? "sendNone" : undefined
                }
                onSend={() => {
                  setRecipient("");
                  push("send");
                }}
                onReceive={() => push("receive")}
              />
            );
          case "send":
            return connected ? (
              <SendPanel
                asset={asset}
                from={connected}
                sendable={sendable}
                own={own}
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
                networks={chainsOf(symbol)
                  .filter(({ id }) => onThisRow(id))
                  .map(({ name }) => name)}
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
