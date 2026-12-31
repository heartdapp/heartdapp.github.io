import { connect, reconnect } from "@wagmi/core";
import { useEffect, useRef } from "react";
import { useAccountEffect, useConfig } from "wagmi";
import {
  findWalletConnect,
  hasWalletConnectStorage,
  purgeWalletConnectStorage,
} from "../lib/walletconnect";
import { useConnectModal } from "./connect-modal-provider";

const PROVIDER_TIMEOUT_MS = 6_000;
const RETRY_MS = 2_000;

// The parts of WalletConnect's provider used here. wagmi does not type them.
type SessionProvider = {
  session?: unknown;
  signer?: {
    client?: {
      core?: {
        relayer?: {
          connected?: boolean;
          restartTransport?: () => Promise<void>;
        };
      };
    };
  };
};

/**
 * On a phone, approving a connection happens in the wallet app while this page is suspended and its
 * relay connection is dead. Pick the session up when the page is visible again.
 */
export function WalletSession() {
  const config = useConfig();
  const { open } = useConnectModal();
  const modalOpen = useRef(open);

  useEffect(() => {
    modalOpen.current = open;
  }, [open]);

  useAccountEffect({ onDisconnect: purgeWalletConnectStorage });

  useEffect(() => {
    let disposed = false;
    let running = false;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const resume = async () => {
      const connector = findWalletConnect(config);
      // Starting the provider opens a socket, so do it only for a saved session.
      if (!connector || !hasWalletConnectStorage()) {
        if (!modalOpen.current && config.state.status === "disconnected") {
          await reconnect(config);
        }
        return;
      }

      // The provider can hang while a phone's network wakes up.
      const provider = (await Promise.race([
        connector.getProvider().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, PROVIDER_TIMEOUT_MS)),
      ])) as SessionProvider | undefined;
      if (disposed || !provider) return;

      const relayer = provider.signer?.client?.core?.relayer;
      if (relayer?.connected === false) {
        await relayer.restartTransport?.().catch(() => {});
      }
      if (disposed || config.state.status === "connected") return;
      if (provider.session) await connect(config, { connector });
    };

    const run = () => {
      if (running) return;
      running = true;
      resume()
        .catch(() => {})
        .finally(() => {
          running = false;
        });
    };

    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      run();
      // The approval can arrive a moment after the relay reconnects.
      clearTimeout(retry);
      retry = setTimeout(() => {
        if (config.state.status !== "connected") run();
      }, RETRY_MS);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onVisible();
    };

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      disposed = true;
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [config]);

  return null;
}
