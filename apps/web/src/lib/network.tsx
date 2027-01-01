import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { hydrate, reconnect } from "@wagmi/core";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";
import { type Config, WagmiContext } from "wagmi";
import { createMockNetwork } from "../mock/network";
import { queryClient } from "./query-client";
import { mode } from "./settings";
import { config } from "./wagmi";

interface Network {
  config: Config;
  queryClient: QueryClient;
  close?: () => void;
}

const live: Network = { config, queryClient };
let mock: Network | undefined;

let wagmiReady = false;
let wagmiBootPromise: Promise<void> | undefined;
let reconnectedLive = false;
const readyListeners = new Set<() => void>();

function markWagmiReady(): void {
  if (wagmiReady) return;
  wagmiReady = true;
  for (const listener of readyListeners) listener();
}

/**
 * Idempotent client-side wagmi bootstrap shared across Astro islands.
 * Rehydrates persisted store and MIPD connectors, and only runs live auto-reconnect outside Demo.
 */
export function ensureWagmiHydrated(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (!wagmiBootPromise) {
    const shouldReconnect = mode.get() !== "demo";
    if (shouldReconnect) reconnectedLive = true;
    wagmiBootPromise = Promise.resolve(
      hydrate(config, { reconnectOnMount: shouldReconnect }).onMount(),
    )
      .catch(() => {})
      .finally(markWagmiReady);
  }
  return wagmiBootPromise;
}

/**
 * True once wagmi's client persistence rehydration has settled (and live reconnect has started if
 * outside Demo). Keeps `<Portfolio>` from flashing empty Connect/Add on reload independently of `<Header />`.
 */
export function useWagmiReady(): boolean {
  useEffect(() => {
    void ensureWagmiHydrated();
  }, []);
  return useSyncExternalStore(
    (listener) => {
      readyListeners.add(listener);
      return () => {
        readyListeners.delete(listener);
      };
    },
    () => wagmiReady,
    () => false,
  );
}

/**
 * Gives its content the real chains, or in Demo the mock ones. What was read from one is never shown for the other,
 * because each has its own queries.
 */
export function NetworkProvider({ children }: { children: ReactNode }) {
  const chosen = mode.use();

  useEffect(() => {
    let cancelled = false;
    void ensureWagmiHydrated().then(() => {
      if (cancelled || chosen !== "live" || reconnectedLive) return;
      reconnectedLive = true;
      if (config.state.status === "disconnected") {
        void reconnect(config).catch(() => {});
      }
    });
    return () => {
      cancelled = true;
    };
  }, [chosen]);

  useEffect(() => {
    // Not only `chosen`, which is "live" while this part of the page loads, even in Demo.
    if (chosen !== "demo" && mode.get() !== "demo" && mock) {
      const stale = mock;
      mock = undefined;
      stale.queryClient.clear();
      stale.close?.();
    }
  }, [chosen]);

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
