import NumberFlow from "@heartdapp/number-flow";
import { useRef } from "react";
import { useBlockNumber, useConfig } from "wagmi";
import { numberLocale } from "../lib/format";
import { NetworkProvider } from "../lib/network";
import { language } from "../lib/settings";
import { useHydrated } from "../lib/use-hydrated";
import { isMock } from "../mock/config";
import { chainName } from "./asset";
import { DemoBadge } from "./demo-badge";

/** Often enough to follow both chains, whose blocks come every 10 to 12 seconds. Pauses in a hidden tab. */
const REFRESH_MS = 3_000;
/** The mock ones are on this device, so asking them more often costs nothing. */
const MOCK_REFRESH_MS = 1_000;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
/** Only suppress shallow load-balancer lag; deeper drops indicate a reorg or poisoned high block. */
const MAX_BACKWARD_JITTER = 8n;
/** Even shallow lag is accepted after this many consecutive lower reads, so a reorg never latches. */
const MAX_SUPPRESSED_READS = 3;

/**
 * The endpoints aren't always at the same block, so a slightly older answer doesn't roll the number back,
 * while a poisoned high block or sustained reorg never latches permanently.
 */
export function createBlockStabilizer() {
  let lowerStreak = 0;
  return (last: unknown, next: unknown) => {
    if (typeof last !== "bigint" || typeof next !== "bigint") {
      lowerStreak = 0;
      return next;
    }
    if (next >= last) {
      lowerStreak = 0;
      return next;
    }
    if (last - next <= MAX_BACKWARD_JITTER) {
      lowerStreak += 1;
      if (lowerStreak < MAX_SUPPRESSED_READS) return last;
    }
    lowerStreak = 0;
    return next;
  };
}

/** Formats a block number without Number overflow when a bigint exceeds MAX_SAFE_INTEGER. */
export function formatBigBlock(block: bigint, locale: string): string {
  return new Intl.NumberFormat(locale).format(block);
}

function useBlockStabilizer(chainId: number) {
  const state = useRef<{
    chainId: number;
    fn: ReturnType<typeof createBlockStabilizer>;
  }>(undefined);
  if (!state.current || state.current.chainId !== chainId) {
    state.current = { chainId, fn: createBlockStabilizer() };
  }
  return state.current.fn;
}

function Latest({ chainId }: { chainId: number }) {
  const config = useConfig();
  const locale = numberLocale(language.use());
  const newest = useBlockStabilizer(chainId);
  const { data } = useBlockNumber({
    chainId,
    // Otherwise viem can answer with the block it read last time.
    cacheTime: 0,
    query: {
      // Before that, it isn't known whether this is Demo, which never asks the real chains.
      enabled: useHydrated(),
      refetchInterval: isMock(config) ? MOCK_REFRESH_MS : REFRESH_MS,
      structuralSharing: newest,
    },
  });
  if (data === undefined) {
    // An element, because client:visible can't tell when bare text is on screen.
    return <span>—</span>;
  }
  if (data < 0n || data > MAX_SAFE_BIGINT) {
    return <span>{formatBigBlock(data, locale)}</span>;
  }
  return <NumberFlow value={Number(data)} locales={locale} />;
}

/** A chain's latest block. Its digits roll with each new one. */
export function BlockNumber({ chainId }: { chainId: number }) {
  return (
    <NetworkProvider>
      <Latest chainId={chainId} />
    </NetworkProvider>
  );
}

/** A chain's name, which says so when it is a mock one. */
export function BlockLabel({ chainId }: { chainId: number }) {
  return (
    <span>
      {chainName(chainId)} <DemoBadge />
    </span>
  );
}
