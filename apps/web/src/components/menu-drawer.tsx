import { type CSSProperties, useCallback, useEffect, useState } from "react";
import { Drawer } from "vaul";
import { useConfig, useConnection } from "wagmi";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import type { SavedWallet } from "../lib/saved-wallets";
import { useKeyboardHeight } from "../lib/use-keyboard-height";
import { findWalletConnect, startWalletConnect } from "../lib/walletconnect";
import { AccountPanel } from "./account-panel";
import { ConnectButton } from "./connect-button";
import { ConnectPanel } from "./connect-panel";
import { DrawerScreen } from "./drawer-screen";
import { CloseIcon } from "./icons";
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
  // Counts openings, so each one starts over even while the last is still closing.
  const [opening, setOpening] = useState(0);
  const close = useCallback(() => setOpen(false), []);
  const keyboard = useKeyboardHeight();

  // The drawer just shrank to fit above the keyboard, so the field may have scrolled out of it.
  useEffect(() => {
    if (keyboard > 0) {
      document.activeElement?.scrollIntoView({ block: "nearest" });
    }
  }, [keyboard]);

  return (
    <Drawer.Root
      autoFocus
      // Vaul would fix the drawer's height at its first size, but each screen has its own.
      repositionInputs={false}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setOpening(opening + 1);
      }}
    >
      <Drawer.Trigger asChild>
        <ConnectButton />
      </Drawer.Trigger>
      <Drawer.Portal>
        <Drawer.Overlay className="drawer-overlay" />
        <Drawer.Content
          className="drawer"
          aria-describedby={undefined}
          style={{ "--keyboard": `${keyboard}px` } as CSSProperties}
        >
          <DrawerBody key={opening} onClose={close} />
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

function DrawerBody({ onClose }: { onClose: () => void }) {
  const t = useTranslate();
  const config = useConfig();
  const { address } = useConnection();
  const [height, setHeight] = useState<number>();
  // Screens from the menu to the one showing.
  const [path, setPath] = useState<View[]>(["menu"]);
  // Also holds screens that are still sliding away.
  const [mounted, setMounted] = useState<View[]>(["menu"]);
  // The account screen keeps its address while the drawer closes after disconnecting.
  const [account, setAccount] = useState(address);
  const [draftAddress, setDraftAddress] = useState("");
  const [savedWallet, setSavedWallet] = useState<SavedWallet>();

  const view = path[path.length - 1];
  const push = (next: View) => {
    setPath([...path, next]);
    setMounted([...mounted.filter((screen) => screen !== next), next]);
  };

  const back = () => setPath(path.slice(0, -1));

  // Connecting or disconnecting ends its own screens, but not the others.
  const finished = address
    ? view === "connect" || view === "walletconnect"
    : view === "account";
  useEffect(() => {
    if (finished) onClose();
  }, [finished, onClose]);

  const walletConnect = findWalletConnect(config);

  const panel = (screen: View) => {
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
              setSavedWallet(wallet);
              push("savedWallet");
            }}
          />
        );
      case "addWallet":
        return (
          <AddWalletPanel
            address={draftAddress}
            onAddress={setDraftAddress}
            onScan={() => push("scan")}
            onDone={back}
          />
        );
      case "scan":
        return (
          <ScanPanel
            onScan={(scanned) => {
              setDraftAddress(scanned);
              back();
            }}
          />
        );
      case "savedWallet":
        return (
          savedWallet && <SavedWalletPanel wallet={savedWallet} onDone={back} />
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
        return <SlippagePanel />;
      case "fees":
        return <p className="drawer-note">{t("noFees")}</p>;
      case "account": {
        const shown = address ?? account;
        return shown && <AccountPanel address={shown} onDisconnect={onClose} />;
      }
    }
  };

  return (
    <>
      <Drawer.Handle />
      <div className="drawer-screens" style={{ height }}>
        {mounted.map((screen) => (
          <DrawerScreen
            key={screen}
            title={t(TITLES[screen])}
            position={
              screen === view
                ? "active"
                : path.includes(screen)
                  ? "before"
                  : "after"
            }
            onBack={screen === "menu" ? undefined : back}
            onGone={() =>
              setMounted((screens) =>
                screens.filter((other) => other !== screen),
              )
            }
            onHeight={setHeight}
          >
            {panel(screen)}
          </DrawerScreen>
        ))}
      </div>
      <Drawer.Close
        className="drawer-button drawer-close"
        aria-label={t("close")}
      >
        <CloseIcon />
      </Drawer.Close>
    </>
  );
}
