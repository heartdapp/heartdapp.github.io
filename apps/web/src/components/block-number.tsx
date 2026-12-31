import NumberFlow from "@number-flow/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useBlockNumber, WagmiContext } from "wagmi";
import { queryClient } from "../lib/query-client";
import { config } from "../lib/wagmi";

/** Often enough to follow both chains, whose blocks come every 10 to 12 seconds. Pauses in a hidden tab. */
const REFRESH_MS = 3_000;

/** The endpoints aren't always at the same block, so an older answer never rolls the number back. */
const newest = (last: unknown, next: unknown) =>
  typeof last === "bigint" && typeof next === "bigint" && last > next
    ? last
    : next;

function Latest({ chainId }: { chainId: number }) {
  const { data } = useBlockNumber({
    chainId,
    // Otherwise viem can answer with the block it read last time.
    cacheTime: 0,
    query: { refetchInterval: REFRESH_MS, structuralSharing: newest },
  });
  return data ? (
    <NumberFlow value={Number(data)} locales="en-US" />
  ) : (
    // An element, because client:visible can't tell when bare text is on screen.
    <span>—</span>
  );
}

/** A chain's latest block. Its digits roll with each new one. */
export function BlockNumber({ chainId }: { chainId: number }) {
  return (
    <WagmiContext value={config}>
      <QueryClientProvider client={queryClient}>
        <Latest chainId={chainId} />
      </QueryClientProvider>
    </WagmiContext>
  );
}
