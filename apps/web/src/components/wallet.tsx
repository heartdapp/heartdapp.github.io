import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { WagmiProvider } from "wagmi";
import { queryClient } from "../lib/query-client";
import { language } from "../lib/settings";
import { config } from "../lib/wagmi";
import { MenuDrawer } from "./menu-drawer";
import { WalletSession } from "./wallet-session";

/** The header's menu, with the providers it needs. */
export function Wallet() {
  const chosen = language.use();
  useEffect(() => {
    document.documentElement.lang = chosen;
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
