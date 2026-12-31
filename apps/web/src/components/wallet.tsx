import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { WagmiProvider } from "wagmi";
import { config } from "../lib/wagmi";
import { startWalletConnect } from "../lib/walletconnect";
import { ConnectButton } from "./connect-button";
import { WalletDialog } from "./wallet-dialog";
import { WalletSession } from "./wallet-session";

/** The header's wallet control, with the providers it needs. */
export function Wallet() {
  const [open, setOpen] = useState(false);
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 30_000, refetchOnWindowFocus: false },
        },
      }),
  );
  const close = useCallback(() => setOpen(false), []);

  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <WalletSession />
        <ConnectButton
          onClick={() => {
            if (config.state.status !== "connected") startWalletConnect(config);
            setOpen(true);
          }}
        />
        <WalletDialog open={open} onClose={close} />
      </QueryClientProvider>
    </WagmiProvider>
  );
}
