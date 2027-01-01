import { type Config, connect } from "@wagmi/core";
import { useEffect } from "react";
import { useConfig, useConnectionEffect } from "wagmi";
import {
  findWalletConnect,
  forgetWalletConnect,
  hasSavedWalletConnect,
} from "../lib/walletconnect";

export const PROVIDER_TIMEOUT_MS = 6_000;
export const RESTART_TIMEOUT_MS = 6_000;
export const CONNECT_TIMEOUT_MS = 10_000;
export const RETRY_MS = 2_000;

// The parts of WalletConnect's provider used here. wagmi does not type them.
type SessionProvider = {
  session?: unknown;
  accounts?: readonly string[];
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

interface ResumeOptions {
  isDisposed: () => boolean;
  onCancel: (cancel: () => void) => () => void;
  providerTimeoutMs?: number;
  restartTimeoutMs?: number;
  connectTimeoutMs?: number;
  connectWallet?: typeof connect;
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  onCancel: (cancel: () => void) => () => void,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: T | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unregister();
      resolve(value);
    };
    const timer = setTimeout(() => finish(undefined), ms);
    const unregister = onCancel(() => finish(undefined));
    promise.then(
      (value) => finish(value),
      () => finish(undefined),
    );
  });
}

function hasSessionAccounts(provider: SessionProvider | undefined): boolean {
  return Boolean(
    provider?.session &&
      Array.isArray(provider.accounts) &&
      provider.accounts.length > 0,
  );
}

/**
 * Attempts a single bounded WalletConnect session recovery when disconnected and a saved session
 * marker exists. Re-verifies saved marker, disconnected status, and non-empty accounts after every
 * await so concurrent disconnects or hangs never resurrect or deadlock the session.
 */
export async function resumeWalletSession(
  config: Config,
  {
    isDisposed,
    onCancel,
    providerTimeoutMs = PROVIDER_TIMEOUT_MS,
    restartTimeoutMs = RESTART_TIMEOUT_MS,
    connectTimeoutMs = CONNECT_TIMEOUT_MS,
    connectWallet = connect,
  }: ResumeOptions,
): Promise<void> {
  const canResume = () =>
    !isDisposed() &&
    config.state.status === "disconnected" &&
    hasSavedWalletConnect();

  if (!canResume()) return;
  const connector = findWalletConnect(config);
  if (!connector) return;

  // The provider can hang while a phone's network wakes up.
  const provider = (await withTimeout(
    connector.getProvider(),
    providerTimeoutMs,
    onCancel,
  )) as SessionProvider | undefined;
  if (!canResume() || !provider) return;

  const relayer = provider.signer?.client?.core?.relayer;
  if (relayer?.connected === false && relayer.restartTransport) {
    await withTimeout(relayer.restartTransport(), restartTimeoutMs, onCancel);
  }
  if (!canResume() || !hasSessionAccounts(provider)) return;

  await withTimeout(
    connectWallet(config, { connector }),
    connectTimeoutMs,
    onCancel,
  );
}

/**
 * On a phone, approving a connection happens in the wallet app while this page is suspended and its
 * relay connection is dead. Pick the session up when the page is visible again.
 */
export function WalletSession() {
  const config = useConfig();

  useConnectionEffect({ onDisconnect: forgetWalletConnect });

  useEffect(() => {
    let disposed = false;
    let running = false;
    let retryPending = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const cancels = new Set<() => void>();

    const onCancel = (cancel: () => void) => {
      cancels.add(cancel);
      return () => {
        cancels.delete(cancel);
      };
    };

    const canResume = () =>
      !disposed &&
      config.state.status === "disconnected" &&
      hasSavedWalletConnect();

    const scheduleRetry = () => {
      clearTimeout(retry);
      retry = setTimeout(() => {
        retry = undefined;
        if (canResume()) run(false);
      }, RETRY_MS);
    };

    const run = (withRetry: boolean) => {
      if (running) {
        if (withRetry) retryPending = true;
        return;
      }
      if (!canResume()) return;
      running = true;
      clearTimeout(retry);
      retry = undefined;
      resumeWalletSession(config, {
        isDisposed: () => disposed,
        onCancel,
      })
        .catch(() => {})
        .finally(() => {
          running = false;
          const shouldRetry = withRetry || retryPending;
          retryPending = false;
          // Schedule the retry after resume finishes so slow network wakeups never drop it.
          if (shouldRetry && canResume()) scheduleRetry();
        });
    };

    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      run(true);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onVisible();
    };

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      disposed = true;
      clearTimeout(retry);
      for (const cancel of [...cancels]) cancel();
      cancels.clear();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [config]);

  return null;
}
