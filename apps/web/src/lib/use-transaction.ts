import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { Hash } from "viem";
import { type Config, useConfig } from "wagmi";
import { type ChainId, confirmTransaction } from "./transfer";
import { checkCanSend } from "./wallet";

/** Prevents concurrent wallet prompts across drawer close/reopen on the same config. */
const sendingByConfig = new WeakSet<Config>();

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
        sendingByConfig.add(config);
        let hash: Hash;
        try {
          hash = await send(config, request, controller.signal);
        } finally {
          sendingByConfig.delete(config);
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
    if (inFlightRef.current || sendingByConfig.has(config)) return;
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
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    error: mutation.error,
    /** What was sent. Missing until the wallet approves it. */
    sent,
    reset,
  };
}
