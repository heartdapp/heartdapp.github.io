import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { type Config, WagmiContext } from "wagmi";
import { createMockNetwork } from "../mock/network";
import { queryClient } from "./query-client";
import { mode } from "./settings";
import { config } from "./wagmi";

interface Network {
  config: Config;
  queryClient: QueryClient;
}

const live: Network = { config, queryClient };
let mock: Network | undefined;

/**
 * Gives its content the real chains, or in Demo the mock ones. What was read from one is never shown for the other,
 * because each has its own queries.
 */
export function NetworkProvider({ children }: { children: ReactNode }) {
  const chosen = mode.use();
  if (chosen === "demo") mock ??= createMockNetwork();
  const network = (chosen === "demo" && mock) || live;
  return (
    // Not WagmiProvider: a second one would reset the connection the header restores.
    <WagmiContext key={chosen} value={network.config}>
      <QueryClientProvider client={network.queryClient}>
        {children}
      </QueryClientProvider>
    </WagmiContext>
  );
}
