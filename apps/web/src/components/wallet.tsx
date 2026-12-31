import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { WagmiProvider } from "wagmi";
import { config } from "../lib/wagmi";
import { ConnectButton } from "./connect-button";
import { ConnectModalProvider } from "./connect-modal-provider";
import { WalletSession } from "./wallet-session";

/** The header's wallet control, with the providers it needs. */
export function Wallet() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 30_000, refetchOnWindowFocus: false },
        },
      }),
  );

  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <ConnectModalProvider>
          <WalletSession />
          <ConnectButton />
        </ConnectModalProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
