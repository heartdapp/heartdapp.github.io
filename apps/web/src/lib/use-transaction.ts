import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { Hash } from "viem";
import { type Config, useConfig } from "wagmi";
import { confirmDemo, isDemoHash } from "./demo";
import { type ChainId, confirmTransaction } from "./transfer";

/** Sends one transaction from the connected wallet, then follows it until it is in a block. */
export function useTransaction<Request extends { chainId: ChainId }>(
  send: (config: Config, request: Request) => Promise<Hash>,
  /** Also called when the wallet replaces it with a higher fee, with the hash that took the first one's place. */
  onSent?: (request: Request, hash: Hash, replaced?: Hash) => void,
) {
  const config = useConfig();
  const queryClient = useQueryClient();
  const [sent, setSent] = useState<{ request: Request; hash: Hash }>();
  const { mutate, isPending, isSuccess, error, reset } = useMutation({
    mutationFn: async (request: Request) => {
      const hash = await send(config, request);
      setSent({ request, hash });
      onSent?.(request, hash);
      if (isDemoHash(hash)) return confirmDemo(hash);
      await confirmTransaction(
        config,
        { chainId: request.chainId, hash },
        (next) => {
          setSent({ request, hash: next });
          onSent?.(request, next, hash);
        },
      );
    },
    // Also runs if the drawer has been closed by then. After a failure, what is shown may be out of date.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["portfolio"] });
      queryClient.invalidateQueries({ queryKey: ["stakes"] });
      queryClient.invalidateQueries({ queryKey: ["mintable"] });
      queryClient.invalidateQueries({ queryKey: ["bridge"] });
    },
  });
  return {
    mutate,
    isPending,
    isSuccess,
    error,
    /** What was sent. Missing until the wallet approves it. */
    sent,
    reset: () => {
      setSent(undefined);
      reset();
    },
  };
}
