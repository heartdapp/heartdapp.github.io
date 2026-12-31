import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { WagmiProvider } from "wagmi";
import { config } from "../lib/wagmi";
import { WalletDrawer } from "./wallet-drawer";
import { WalletSession } from "./wallet-session";

/** The header's wallet control, with the providers it needs. */
export function Wallet() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 30_000, refetchOnWindowFocus: false },
          // Otherwise disconnecting while offline waits for the network to return.
          mutations: { networkMode: "always" },
        },
      }),
  );

  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <WalletSession />
        <WalletDrawer />
      </QueryClientProvider>
    </WagmiProvider>
  );
}
