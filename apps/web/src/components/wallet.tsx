import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { WagmiProvider } from "wagmi";
import { htmlLang, isRtl } from "../i18n/languages";
import { queryClient } from "../lib/query-client";
import { language } from "../lib/settings";
import { config } from "../lib/wagmi";
import { MenuDrawer } from "./menu-drawer";
import { WalletSession } from "./wallet-session";

/** The header's menu, with the providers it needs. */
export function Wallet() {
  const chosen = language.use();
  useEffect(() => {
    document.documentElement.lang = htmlLang(chosen);
    document.documentElement.dir = isRtl(chosen) ? "rtl" : "ltr";
  }, [chosen]);

  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <WalletSession />
        <MenuDrawer />
      </QueryClientProvider>
    </WagmiProvider>
  );
}
