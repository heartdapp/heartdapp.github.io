import NumberFlow from "@number-flow/react";
import { useBlockNumber, useConfig } from "wagmi";
import { numberLocale } from "../lib/format";
import { NetworkProvider } from "../lib/network";
import { language } from "../lib/settings";
import { useHydrated } from "../lib/use-hydrated";
import { isMock } from "../mock/config";
import { chainName } from "./asset";
import { DemoMark } from "./demo-badge";

/** Often enough to follow both chains, whose blocks come every 10 to 12 seconds. Pauses in a hidden tab. */
const REFRESH_MS = 3_000;
/** The mock ones are on this device, so asking them more often costs nothing. */
const MOCK_REFRESH_MS = 1_000;

/** The endpoints aren't always at the same block, so an older answer never rolls the number back. */
const newest = (last: unknown, next: unknown) =>
  typeof last === "bigint" && typeof next === "bigint" && last > next
    ? last
    : next;

function Latest({ chainId }: { chainId: number }) {
  const config = useConfig();
  const locale = numberLocale(language.use());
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
  return data ? (
    <NumberFlow value={Number(data)} locales={locale} />
  ) : (
    // An element, because client:visible can't tell when bare text is on screen.
    <span>—</span>
  );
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
      <DemoMark />
      {chainName(chainId)}
    </span>
  );
}
