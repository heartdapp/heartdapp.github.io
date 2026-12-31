import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { useConnectionEffect, WagmiContext } from "wagmi";
import { htmlLang, isRtl } from "../i18n/languages";
import { ensureWagmiHydrated } from "../lib/network";
import { queryClient } from "../lib/query-client";
import { language, mode } from "../lib/settings";
import { config } from "../lib/wagmi";
import { MenuDrawer } from "./menu-drawer";
import { WalletSession } from "./wallet-session";

/** Switches out of Demo whenever a real wallet connects, even if the drawer was closed. */
function LiveModeSync() {
  useConnectionEffect({
    onConnect({ isReconnected }) {
      if (!isReconnected) mode.set("live");
    },
  });
  return null;
}

/** The header's menu, with the providers it needs. */
export function Wallet() {
  const chosen = language.use();
  const demo = mode.use() === "demo";

  useEffect(() => {
    document.documentElement.lang = htmlLang(chosen);
    document.documentElement.dir = isRtl(chosen) ? "rtl" : "ltr";
  }, [chosen]);

  useEffect(() => {
    void ensureWagmiHydrated();
  }, []);

  return (
    <WagmiContext value={config}>
      <QueryClientProvider client={queryClient}>
        <LiveModeSync />
        {!demo && <WalletSession />}
        <MenuDrawer />
      </QueryClientProvider>
    </WagmiContext>
  );
}
