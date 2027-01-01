import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Hash } from "viem";
import { type Config, useConfig } from "wagmi";
import { rescanAfterTransaction } from "./rescan";
import {
  type ChainId,
  type ConfirmedTransaction,
  confirmTransaction,
} from "./transfer";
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

/**
 * Executes one wallet transaction end-to-end: sends via wallet, confirms on-chain, and re-scans
 * chain state at or above the confirmed block before resolving. Pre-broadcast steps honor
 * `sendSignal`; once a transaction hash has been broadcast, confirmation and the chain rescan
 * always run to completion even if the caller unmounts.
 */
export async function executeTransaction<Request extends { chainId: ChainId }>({
  config,
  queryClient,
  request,
  send,
  sendSignal,
  onSendDone,
  onHash,
  onConfirmed,
}: {
  config: Config;
  queryClient: ReturnType<typeof useQueryClient>;
  request: Request;
  send: (
    config: Config,
    request: Request,
    signal: AbortSignal,
  ) => Promise<Hash>;
  sendSignal: AbortSignal;
  onSendDone?: () => void;
  onHash: (hash: Hash, replaced?: Hash) => void;
  onConfirmed?: (confirmed: ConfirmedTransaction) => void;
}): Promise<void> {
  let confirmedBlock: bigint | undefined;
  let rescanned = false;
  try {
    checkCanSend(config);
    updateWalletSending(config, 1);
    let hash: Hash;
    try {
      hash = await send(config, request, sendSignal);
    } finally {
      updateWalletSending(config, -1);
      onSendDone?.();
    }
    let currentHash = hash;
    onHash(hash);
    const confirmed = await confirmTransaction(
      config,
      { chainId: request.chainId, hash },
      (next) => {
        const previous = currentHash;
        currentHash = next;
        onHash(next, previous);
      },
    );
    confirmedBlock = confirmed.blockNumber;
    onConfirmed?.(confirmed);
    // Re-scan chain state at or above the confirmed block before marking the tx complete,
    // so balances, stakes, attached mintables, and bridge state reflect authoritative chain data.
    rescanned = true;
    await rescanAfterTransaction(config, queryClient, {
      chainId: request.chainId,
      blockNumber: confirmedBlock,
    }).catch(() => {});
  } finally {
    // Also runs if the drawer closed or after a failure/revert, since gas spent or a replaced tx
    // can leave displayed balances and contract state out of date.
    if (!rescanned) {
      void rescanAfterTransaction(config, queryClient, {
        chainId: request.chainId,
        blockNumber: confirmedBlock,
      }).catch(() => {});
    }
  }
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
  const [sent, setSent] = useState<{
    request: Request;
    hash: Hash;
    blockNumber?: bigint;
  }>();
  const inFlightRef = useRef(false);
  const runIdRef = useRef(0);
  const sendAbortRef = useRef<AbortController | undefined>(undefined);

  useEffect(
    () => () => {
      runIdRef.current += 1;
      // Only cancel pre-broadcast send/simulation steps on unmount. Once a transaction hash has been
      // broadcast, confirmation and the post-transaction chain rescan continue in the background.
      sendAbortRef.current?.abort();
      sendAbortRef.current = undefined;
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
        await executeTransaction({
          config,
          queryClient,
          request,
          send,
          sendSignal: controller.signal,
          onSendDone: () => {
            if (sendAbortRef.current === controller) {
              sendAbortRef.current = undefined;
            }
          },
          onHash: (hash, replaced) => {
            if (runId === runIdRef.current) {
              setSent({ request, hash });
              onSent?.(request, hash, replaced);
            }
          },
          onConfirmed: ({ blockNumber }) => {
            if (runId === runIdRef.current && blockNumber !== undefined) {
              setSent((current) =>
                current ? { ...current, blockNumber } : current,
              );
            }
          },
        });
      } finally {
        if (runId === runIdRef.current) {
          inFlightRef.current = false;
        }
      }
    },
  });

  const mutate = (request: Request) => {
    if (inFlightRef.current || isWalletSending(config)) return;
    inFlightRef.current = true;
    runIdRef.current += 1;
    const runId = runIdRef.current;
    sendAbortRef.current?.abort();
    const controller = new AbortController();
    sendAbortRef.current = controller;
    setSent(undefined);
    mutation.mutate({ request, runId, controller });
  };

  const reset = () => {
    runIdRef.current += 1;
    sendAbortRef.current?.abort();
    sendAbortRef.current = undefined;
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
