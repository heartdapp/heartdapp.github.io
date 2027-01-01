import { useQuery } from "@tanstack/react-query";
import { useConfig } from "wagmi";
import { readSwapQuote, type SwapQuote, type SwapWish } from "./swap";

/** So a price isn't asked for after every digit. */
const TYPING_MS = 300;
/** About one block on either chain. */
const REFRESH_MS = 12_000;

/** What a swap would pay now, or null when the pools can't take that much. Asks again with every block. */
export function useSwapQuote(
  wish: SwapWish | undefined,
  /** Keeps the price that is there while the wallet is asked. */
  isPaused: boolean,
) {
  const config = useConfig();
  const { from, to, amount } = wish ?? {};
  return useQuery<SwapQuote | null>({
    queryKey: [
      "swap",
      from?.chainId,
      from?.symbol,
      to?.symbol,
      amount?.toString(),
    ],
    enabled: !!wish && !isPaused,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
    // The last price stays while typing the next amount, never across a paused/completed swap.
    placeholderData: (last) =>
      !isPaused &&
      last?.chainId === from?.chainId &&
      last?.from.symbol === from?.symbol &&
      last?.to.symbol === to?.symbol
        ? last
        : undefined,
    queryFn: async ({ signal }) => {
      if (!wish) throw new Error("Nothing to swap");
      await new Promise((done) => setTimeout(done, TYPING_MS));
      signal.throwIfAborted();
      return (await readSwapQuote(config, wish)) ?? null;
    },
  });
}
