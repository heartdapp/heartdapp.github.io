import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import type { Address } from "viem";
import { useConfig } from "wagmi";
import { isMock } from "../mock/config";
import { readOwnerTwapOrders, type TwapOrder } from "./twap";
import { clearPendingTwap, usePendingTwapOrders } from "./twap-keeper";

const REFRESH_MS = 12_000;

/** Reads active and recent on-chain TWAP orders for the given accounts, merged with just-broadcast orders. */
export function useTwapOrders(accounts: readonly Address[]) {
  const config = useConfig();
  const mock = isMock(config);
  const key = accounts.map((a) => a.toLowerCase()).sort();
  const query = useQuery<TwapOrder[]>({
    queryKey: ["twap", mock ? "demo" : "live", ...key],
    enabled: accounts.length > 0,
    staleTime: 0,
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
    queryFn: () => readOwnerTwapOrders(config, accounts),
  });
  const pending = usePendingTwapOrders(accounts);

  // Drop pending placeholders once the matching on-chain order (by keeper address) has arrived.
  useEffect(() => {
    if (!query.data?.length || pending.length === 0) return;
    const onChainKeepers = new Set(
      query.data.map((o) => o.keeper.toLowerCase()),
    );
    for (const order of pending) {
      if (onChainKeepers.has(order.keeper.toLowerCase())) {
        clearPendingTwap(order.keeper);
      }
    }
  }, [query.data, pending]);

  const data = useMemo(() => {
    const onChain = query.data ?? [];
    if (pending.length === 0) return onChain;
    const onChainKeepers = new Set(onChain.map((o) => o.keeper.toLowerCase()));
    const stillPending = pending.filter(
      (o) => !onChainKeepers.has(o.keeper.toLowerCase()),
    );
    return stillPending.length > 0 ? [...stillPending, ...onChain] : onChain;
  }, [query.data, pending]);

  return { ...query, data };
}
