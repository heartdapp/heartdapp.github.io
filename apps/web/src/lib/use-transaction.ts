import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Hash } from "viem";
import { type Config, useConfig } from "wagmi";
import { type ChainId, confirmTransaction } from "./transfer";
import { checkCanSend } from "./wallet";

/** Reactive in-flight wallet prompt count per config, preventing duplicate prompts across drawer close/reopen. */
const activeSendsByConfig = new WeakMap<Config, number>();
const sendListenersByConfig = new WeakMap<Config, Set<() => void>>();

function subscribeWalletSending(
  config: Config,
  listener: () => void,
): () => void {
  let listeners = sendListenersByConfig.get(config);
  if (!listeners) {
    listeners = new Set();
    sendListenersByConfig.set(config, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) sendListenersByConfig.delete(config);
  };
}

export function isWalletSending(config: Config): boolean {
  return (activeSendsByConfig.get(config) ?? 0) > 0;
}

function updateWalletSending(config: Config, delta: 1 | -1): void {
  const next = Math.max(0, (activeSendsByConfig.get(config) ?? 0) + delta);
  if (next === 0) activeSendsByConfig.delete(config);
  else activeSendsByConfig.set(config, next);
  const listeners = sendListenersByConfig.get(config);
  if (listeners) {
    for (const listener of listeners) listener();
  }
}

/** Whether a wallet signing request is currently being processed by the wallet app for `config`. */
export function useWalletSending(config: Config): boolean {
  return useSyncExternalStore(
    (listener) => subscribeWalletSending(config, listener),
    () => isWalletSending(config),
    () => false,
  );
}

/** Sends one transaction from the connected wallet, then follows it until it is in a block. */
export function useTransaction<Request extends { chainId: ChainId }>(
  send: (
    config: Config,
    request: Request,
    signal: AbortSignal,
  ) => Promise<Hash>,
  /** Also called when the wallet replaces it with a higher fee, with the hash that took the first one's place. */
  onSent?: (request: Request, hash: Hash, replaced?: Hash) => void,
) {
  const config = useConfig();
  const queryClient = useQueryClient();
  const walletBusy = useWalletSending(config);
  const [sent, setSent] = useState<{ request: Request; hash: Hash }>();
  const inFlightRef = useRef(false);
  const runIdRef = useRef(0);
  const abortRef = useRef<AbortController | undefined>(undefined);

  useEffect(
    () => () => {
      runIdRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = undefined;
      inFlightRef.current = false;
    },
    [],
  );

  const mutation = useMutation({
    mutationFn: async ({
      request,
      runId,
      controller,
    }: {
      request: Request;
      runId: number;
      controller: AbortController;
    }) => {
      try {
        checkCanSend(config);
        updateWalletSending(config, 1);
        let hash: Hash;
        try {
          hash = await send(config, request, controller.signal);
        } finally {
          updateWalletSending(config, -1);
        }
        let currentHash = hash;
        if (runId === runIdRef.current) {
          setSent({ request, hash });
          onSent?.(request, hash);
        }
        await confirmTransaction(
          config,
          { chainId: request.chainId, hash },
          (next) => {
            const previous = currentHash;
            currentHash = next;
            if (runId === runIdRef.current) {
              setSent({ request, hash: next });
              onSent?.(request, next, previous);
            }
          },
          { signal: controller.signal },
        );
      } finally {
        if (runId === runIdRef.current) {
          inFlightRef.current = false;
        }
      }
    },
    // Also runs if the drawer has been closed by then. After a failure, what is shown may be out of date.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["portfolio"] });
      queryClient.invalidateQueries({ queryKey: ["stakes"] });
      queryClient.invalidateQueries({ queryKey: ["staking"] });
      queryClient.invalidateQueries({ queryKey: ["mintable"] });
      queryClient.invalidateQueries({ queryKey: ["bridge"] });
      queryClient.invalidateQueries({ queryKey: ["balance"] });
      queryClient.invalidateQueries({ queryKey: ["readContracts"] });
    },
  });

  const mutate = (request: Request) => {
    if (inFlightRef.current || isWalletSending(config)) return;
    inFlightRef.current = true;
    runIdRef.current += 1;
    const runId = runIdRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setSent(undefined);
    mutation.mutate({ request, runId, controller });
  };

  const reset = () => {
    runIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = undefined;
    inFlightRef.current = false;
    setSent(undefined);
    mutation.reset();
  };

  return {
    mutate,
    isPending: mutation.isPending || walletBusy,
    isSuccess: mutation.isSuccess,
    error: mutation.error,
    /** What was sent. Missing until the wallet approves it. */
    sent,
    reset,
  };
}
