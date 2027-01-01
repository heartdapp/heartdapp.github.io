import { useCallback, useEffect, useState } from "react";
import type { Address } from "viem";
import { useConfig, useConnection } from "wagmi";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { useSavedWallets } from "../lib/saved-wallets";
import { mode } from "../lib/settings";
import { findWalletConnect, startWalletConnect } from "../lib/walletconnect";
import { AccountPanel } from "./account-panel";
import { ConnectButton } from "./connect-button";
import { ConnectPanel } from "./connect-panel";
import { DrawerScreens, FloatingDrawer, useScreens } from "./floating-drawer";
import { LanguagePanel } from "./language-panel";
import {
  MenuPanel,
  type MenuTarget,
  SettingsPanel,
  TransactionPanel,
} from "./menu-panel";
import { OrderPanel } from "./order-panel";
import { ScanPanel } from "./scan-panel";
import { SlippagePanel } from "./slippage-panel";
import { AddWalletPanel, SavedWalletPanel } from "./wallet-form";
import { WalletConnectPanel } from "./walletconnect-panel";
import { WalletsPanel } from "./wallets-panel";

type View =
  "menu" | "walletconnect" | "addWallet" | "savedWallet" | "scan" | MenuTarget;

const TITLES: Record<View, MessageKey> = {
  menu: "menu",
  connect: "connect",
  walletconnect: "walletConnect",
  account: "wallet",
  wallets: "wallets",
  settings: "settings",
  transaction: "transaction",
  addWallet: "addWallet",
  savedWallet: "wallet",
  scan: "scanTitle",
  language: "language",
  order: "order",
  slippage: "slippage",
  fees: "feeBreakdown",
};

/** The header button and the menu it opens. Rows in the menu push further screens. */
export function MenuDrawer() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  return (
    <FloatingDrawer
      open={open}
      onOpenChange={setOpen}
      trigger={<ConnectButton />}
    >
      <MenuScreens onClose={close} />
    </FloatingDrawer>
  );
}

/** The menu's screens, starting from `first`. */
export function MenuScreens({
  first = "menu",
  onClose,
}: {
  first?: View;
  onClose: () => void;
}) {
  const t = useTranslate();
  const config = useConfig();
  const { address } = useConnection();
  const savedWallets = useSavedWallets();
  const screens = useScreens<View>(first);
  const { view, path, push, back, backTo } = screens;
  // The account screen keeps its address while the drawer closes after disconnecting.
  const [account, setAccount] = useState(address);
  const [draftAddress, setDraftAddress] = useState("");
  const [savedAddress, setSavedAddress] = useState<Address>();
  const savedWallet = savedAddress
    ? savedWallets.find(
        (wallet) => wallet.address.toLowerCase() === savedAddress.toLowerCase(),
      )
    : undefined;

  // Connecting or disconnecting ends its own screens, but not the others.
  const finished = address
    ? view === "connect" || view === "walletconnect"
    : view === "account";
  useEffect(() => {
    if (!finished) return;
    // The demo would hide the wallet that was just connected.
    if (address) mode.set("live");
    onClose();
  }, [finished, address, onClose]);

  // If the open saved wallet was removed (e.g. in another tab), leave its screen.
  useEffect(() => {
    if (view !== "savedWallet" || savedWallet) return;
    if (path.includes("wallets")) backTo("wallets");
    else onClose();
  }, [view, savedWallet, path, backTo, onClose]);

  const walletConnect = findWalletConnect(config);

  const panel = (screen: View, active: boolean) => {
    switch (screen) {
      case "menu":
        return (
          <MenuPanel
            onOpen={(target) => {
              if (target === "connect") startWalletConnect(config);
              if (target === "account") setAccount(address);
              push(target);
            }}
          />
        );
      case "connect":
        return <ConnectPanel onWalletConnect={() => push("walletconnect")} />;
      case "walletconnect":
        return (
          walletConnect && <WalletConnectPanel connector={walletConnect} />
        );
      case "wallets":
        return (
          <WalletsPanel
            onAdd={() => {
              setDraftAddress("");
              push("addWallet");
            }}
            onOpen={(wallet) => {
              setSavedAddress(wallet.address);
              push("savedWallet");
            }}
          />
        );
      case "addWallet":
        return (
          <AddWalletPanel
            text={draftAddress}
            onText={setDraftAddress}
            onScan={() => push("scan")}
            onDone={() => {
              mode.set("live");
              if (first === "addWallet") onClose();
              else back();
            }}
          />
        );
      case "scan":
        return (
          <ScanPanel
            active={active}
            onScan={(scanned) => {
              setDraftAddress(scanned);
              back();
            }}
          />
        );
      case "savedWallet":
        return (
          savedWallet && (
            <SavedWalletPanel
              key={savedWallet.address}
              wallet={savedWallet}
              onDone={back}
            />
          )
        );
      case "settings":
        return <SettingsPanel onOpen={push} />;
      case "transaction":
        return <TransactionPanel onOpen={push} />;
      case "language":
        return <LanguagePanel onDone={back} />;
      case "order":
        return <OrderPanel onDone={back} />;
      case "slippage":
        return <SlippagePanel onDone={back} />;
      case "fees":
        return <p className="drawer-note">{t("noFees")}</p>;
      case "account": {
        const shown = address ?? account;
        return shown && <AccountPanel address={shown} onDisconnect={onClose} />;
      }
    }
  };

  return (
    <DrawerScreens screens={screens} titleOf={(screen) => t(TITLES[screen])}>
      {panel}
    </DrawerScreens>
  );
}
