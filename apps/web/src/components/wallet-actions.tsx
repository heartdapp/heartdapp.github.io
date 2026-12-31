import { useCallback, useRef, useState } from "react";
import { useConfig } from "wagmi";
import { useTranslate } from "../i18n";
import { mode } from "../lib/settings";
import { startWalletConnect } from "../lib/walletconnect";
import { FloatingDrawer } from "./floating-drawer";
import { MenuScreens } from "./menu-drawer";

/**
 * Three ways to start when there are no wallets. The first two open the menu at their own screen.
 * Keep this mounted when `shown` turns false, so the drawer can slide away after adding the first
 * wallet.
 */
export function WalletActions({ shown }: { shown: boolean }) {
  const t = useTranslate();
  const config = useConfig();
  const [open, setOpen] = useState(false);
  const [screen, setScreen] = useState<"connect" | "addWallet">("connect");
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      {shown && (
        <div className="portfolio-actions">
          <button
            type="button"
            className="portfolio-action portfolio-action-primary"
            aria-haspopup="dialog"
            onClick={({ currentTarget }) => {
              button.current = currentTarget;
              startWalletConnect(config);
              setScreen("connect");
              setOpen(true);
            }}
          >
            {t("connectWallet")}
          </button>
          <button
            type="button"
            className="portfolio-action"
            aria-haspopup="dialog"
            onClick={({ currentTarget }) => {
              button.current = currentTarget;
              setScreen("addWallet");
              setOpen(true);
            }}
          >
            {t("addWallet")}
          </button>
          <button
            type="button"
            className="portfolio-demo"
            onClick={() => mode.set("demo")}
          >
            {t("tryDemo")}
          </button>
        </div>
      )}
      <FloatingDrawer
        open={open}
        onOpenChange={setOpen}
        returnFocus={() => button.current?.focus({ preventScroll: true })}
      >
        <MenuScreens first={screen} onClose={close} />
      </FloatingDrawer>
    </>
  );
}
