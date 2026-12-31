import {
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo } from "react";
import type { Address, Hash } from "viem";
import { type Config, useConfig } from "wagmi";
import { isMock } from "../mock/config";
import { readMockHistory } from "../mock/history";
import {
  type BridgeRoute,
  type BridgeStatus,
  type BridgeTransfer,
  isOpen,
  isStranded,
  readArrived,
  readBridgeHistory,
  readBridgeStatus,
  readBridgeTerms,
} from "./bridge";
import { parseAddress } from "./saved-wallets";
import { setting } from "./settings";
import { portfolioChains } from "./snapshot";
import type { ChainId } from "./transfer";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** A transfer, and the wallet that sent it. */
export interface SentTransfer extends BridgeTransfer {
  account: Address;
}

// The index can be a while behind, so what is sent here is kept until it catches up.
const stored = setting<string>(
  "transfers",
  "[]",
  (value): value is string => value !== "",
);

/** Reads what was stored, leaving out anything that isn't a recent transfer. */
export function parseSent(text: string, now = Date.now()): SentTransfer[] {
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.flatMap((item): SentTransfer[] => {
    const { hash, from, symbol, arrives, amount, sentAt } = item ?? {};
    const account = parseAddress(String(item?.account));
    const chain = portfolioChains.find(({ id }) => id === from);
    const isValid =
      account &&
      chain &&
      /^0x[0-9a-f]{64}$/.test(hash) &&
      typeof symbol === "string" &&
      typeof arrives === "string" &&
      typeof amount === "number" &&
      typeof sentAt === "number" &&
      now - sentAt < 2 * DAY_MS;
    if (!isValid) return [];
    const to = parseAddress(String(item.to));
    return [
      {
        key: hash,
        account,
        hash,
        from: chain.id,
        symbol,
        arrives,
        amount,
        sentAt,
        to,
      },
    ];
  });
}

/** Keeps a transfer that was just sent. A wallet can send it again with a higher fee, under another hash. */
export function rememberSent(transfer: SentTransfer, replaced?: Hash) {
  const others = parseSent(stored.get()).filter(
    ({ hash }) => hash !== transfer.hash && hash !== replaced,
  );
  stored.set(JSON.stringify([transfer, ...others]));
}

interface HistoryTransfer extends BridgeTransfer {
  /** Known to have arrived, so it needs no following. */
  arrived: boolean;
}

const historyQuery = (config: Config, chainId: ChainId, account: Address) =>
  queryOptions({
    queryKey: ["bridge", "history", chainId, account],
    queryFn: async (): Promise<HistoryTransfer[]> => {
      const transfers = isMock(config)
        ? await readMockHistory(config, account, chainId)
        : await readBridgeHistory(account, chainId);
      const arrived = await readArrived(config, chainId, transfers);
      return transfers.map((transfer) => ({
        ...transfer,
        arrived: arrived.has(transfer.key),
      }));
    },
    staleTime: MINUTE_MS,
    refetchInterval: 5 * MINUTE_MS,
    refetchOnWindowFocus: true,
  });

const isSettled = (status: BridgeStatus | undefined) =>
  !!status && !isOpen(status);

function useStatusQuery() {
  const config = useConfig();
  const queryClient = useQueryClient();
  return (transfer: BridgeTransfer) => {
    const queryKey = ["bridge", "status", transfer.key];
    return queryOptions({
      queryKey,
      queryFn: async (): Promise<BridgeStatus> => {
        const before = queryClient.getQueryData<BridgeStatus>(queryKey);
        const status = await readBridgeStatus(config, transfer);
        // It just arrived, so it is in a balance now.
        if (before && !isSettled(before) && isSettled(status))
          queryClient.invalidateQueries({ queryKey: ["portfolio"] });
        return status;
      },
      refetchInterval: ({ state: { data } }) => {
        if (isSettled(data)) return false;
        // Waits for a person, not for the bridge.
        return data?.stage === "ready" ? MINUTE_MS : 12_000;
      },
      refetchOnWindowFocus: ({ state: { data } }) => !isSettled(data),
    });
  };
}

/** How far a transfer has come. */
export const useBridgeStatus = (transfer: BridgeTransfer) =>
  useQuery(useStatusQuery()(transfer));

export interface FollowedTransfer {
  transfer: SentTransfer;
  /** Missing while it isn't known. */
  status: BridgeStatus | undefined;
}

/** Whether a transfer has something left to say. What arrived is in a balance, and what never left still is. */
export const isListed = (
  { transfer, status }: FollowedTransfer,
  now = Date.now(),
) =>
  status && isOpen(status)
    ? true
    : (!status || status.stage === "failed") && now - transfer.sentAt < DAY_MS;

/** The transfers still on their way or waiting to be claimed, and those that failed today. The newest is first. */
export function useBridgeTransfers(accounts: Address[]) {
  const config = useConfig();
  const text = stored.use();
  const sent = useMemo(() => parseSent(text), [text]);
  const statusQuery = useStatusQuery();
  const reads = accounts.flatMap((account) =>
    portfolioChains.map(({ id }) => ({ account, chainId: id })),
  );
  const histories = useQueries({
    queries: reads.map(({ chainId, account }) =>
      historyQuery(config, chainId, account),
    ),
  });

  const indexed = histories.flatMap(({ data = [] }, index) => {
    const account = reads[index]?.account;
    return account ? data.map((transfer) => ({ ...transfer, account })) : [];
  });
  const hashes = new Set(indexed.map(({ hash }) => hash));
  const all = [
    ...sent
      .filter(
        ({ account, hash }) => accounts.includes(account) && !hashes.has(hash),
      )
      .map((transfer) => ({ ...transfer, arrived: false })),
    ...indexed,
  ];
  const open = all.filter(({ arrived }) => !arrived);
  const statuses = useQueries({ queries: open.map(statusQuery) });

  const followed = all.map((transfer): FollowedTransfer => {
    const status = transfer.arrived
      ? ({ stage: "arrived" } as const)
      : statuses[open.indexOf(transfer)]?.data;
    return { transfer, status };
  });
  return {
    transfers: followed
      .filter((one) => isListed(one))
      .sort((a, b) => b.transfer.sentAt - a.transfer.sentAt),
    loading: [...histories, ...statuses].some(({ isPending }) => isPending),
    failed: histories.some(({ isError, data }) => isError && !data),
    retry: () => {
      for (const query of histories) if (query.isError) query.refetch();
    },
  };
}

/** What the bridge asks for a token now. */
export function useBridgeTerms(route: BridgeRoute | undefined) {
  const config = useConfig();
  return useQuery({
    queryKey: ["bridge", "terms", route?.from, route?.symbol],
    enabled: !!route,
    staleTime: MINUTE_MS,
    refetchInterval: 5 * MINUTE_MS,
    queryFn: () => {
      if (!route) throw new Error("No route");
      return readBridgeTerms(config, route);
    },
  });
}

/** Whether what is sent to an address over the bridge could never be used there. */
export function useStranded(
  from: ChainId | undefined,
  to: Address | undefined,
) {
  const config = useConfig();
  return useQuery({
    queryKey: ["bridge", "stranded", from, to],
    enabled: !!from && !!to,
    staleTime: 5 * MINUTE_MS,
    queryFn: () => {
      if (!from || !to) throw new Error("No address");
      return isStranded(config, { from, to });
    },
  });
}
