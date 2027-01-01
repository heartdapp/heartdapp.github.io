import {
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { getBlock } from "@wagmi/core";
import { useMemo } from "react";
import { type Address, getAddress, type Hash } from "viem";
import { type Config, useConfig } from "wagmi";
import { isMock } from "../mock/config";
import { readMockHistory } from "../mock/history";
import {
  type BridgeRoute,
  type BridgeStatus,
  type BridgeTransfer,
  isOpen,
  isStranded,
  otherChain,
  readBridgeHistory,
  readBridgeStatus,
  readBridgeTerms,
  readSettled,
} from "./bridge";
import { rescanAfterTransaction } from "./rescan";
import { parseAddress } from "./saved-wallets";
import { setting } from "./settings";
import { portfolioChains } from "./snapshot";
import type { ChainId } from "./transfer";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const MAX_SENT_RECORDS = 100;
const MAX_FUTURE_SKEW_MS = 5 * MINUTE_MS;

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
  return list.slice(0, MAX_SENT_RECORDS).flatMap((item): SentTransfer[] => {
    const { hash, from, symbol, arrives, amount, sentAt } = item ?? {};
    const account = parseAddress(String(item?.account));
    const chain = portfolioChains.find(({ id }) => id === from);
    const isValid =
      account &&
      chain &&
      typeof hash === "string" &&
      /^0x[0-9a-f]{64}$/i.test(hash) &&
      typeof symbol === "string" &&
      typeof arrives === "string" &&
      typeof amount === "number" &&
      Number.isFinite(amount) &&
      amount >= 0 &&
      typeof sentAt === "number" &&
      Number.isFinite(sentAt) &&
      sentAt <= now + MAX_FUTURE_SKEW_MS &&
      now - sentAt < 2 * DAY_MS;
    if (!isValid) return [];
    const normalizedHash = hash.toLowerCase() as Hash;
    const to = parseAddress(String(item.to));
    return [
      {
        key: normalizedHash,
        account,
        hash: normalizedHash,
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
  const hash = transfer.hash.toLowerCase() as Hash;
  const replacedLower = replaced?.toLowerCase();
  const normalized: SentTransfer = {
    ...transfer,
    key: hash,
    hash,
    account: getAddress(transfer.account),
  };
  const others = parseSent(stored.get()).filter(
    ({ hash: existing, from }) =>
      !(
        from === transfer.from &&
        (existing.toLowerCase() === hash ||
          existing.toLowerCase() === replacedLower)
      ),
  );
  stored.set(
    JSON.stringify([normalized, ...others].slice(0, MAX_SENT_RECORDS)),
  );
}

/** Purges locally remembered bridge transfers for a removed or disconnected wallet. */
export function clearSentForAccount(account: Address): void {
  const normalized = getAddress(account);
  const remaining = parseSent(stored.get()).filter(
    (item) => item.account !== normalized,
  );
  stored.set(JSON.stringify(remaining));
}

interface HistoryTransfer extends BridgeTransfer {
  /** Known terminal state from destination batch read, avoiding N per-transfer status calls. */
  settled?: "arrived" | "failed";
  /** Offset (chainMs - browserMs) so chain timestamps align with browser clock in `isListed`. */
  clockOffset?: number;
}

const historyQuery = (config: Config, chainId: ChainId, account: Address) => {
  const normalized = getAddress(account);
  return queryOptions({
    queryKey: ["bridge", "history", chainId, normalized],
    queryFn: async (): Promise<HistoryTransfer[]> => {
      const mock = isMock(config);
      const [transfers, block] = await Promise.all([
        mock
          ? readMockHistory(config, normalized, chainId)
          : readBridgeHistory(normalized, chainId),
        mock
          ? Promise.resolve(undefined)
          : getBlock(config, { chainId }).catch(() => undefined),
      ]);
      const settled = await readSettled(config, chainId, transfers);
      const clockOffset = block
        ? Number(block.timestamp) * 1_000 - Date.now()
        : 0;
      return transfers.map((transfer) => ({
        ...transfer,
        settled: settled.get(transfer.key),
        clockOffset,
      }));
    },
    staleTime: MINUTE_MS,
    refetchInterval: 5 * MINUTE_MS,
    refetchOnWindowFocus: true,
  });
};

const isSettled = (status: BridgeStatus | undefined) =>
  !!status && !isOpen(status);

function useStatusQuery() {
  const config = useConfig();
  const queryClient = useQueryClient();
  return (transfer: BridgeTransfer & { clockOffset?: number }) => {
    const queryKey = [
      "bridge",
      "status",
      transfer.from,
      transfer.key,
      transfer.message?.id ?? "",
    ];
    return queryOptions({
      queryKey,
      queryFn: async (): Promise<BridgeStatus> => {
        const before = queryClient.getQueryData<BridgeStatus>(queryKey);
        const status = await readBridgeStatus(config, transfer);
        // It just arrived (or failed terminally), so flush RPC caches and re-scan destination state.
        if (before && !isSettled(before) && isSettled(status)) {
          void rescanAfterTransaction(config, queryClient, {
            chainId: otherChain(transfer.from),
          }).catch(() => {});
        }
        return status;
      },
      refetchInterval: ({ state: { data, error } }) => {
        if (isSettled(data)) return false;
        // Stop 12s polling when status query fails without data; user can retry explicitly.
        if (error && !data) return false;
        const now = Date.now() + (transfer.clockOffset ?? 0);
        // Treat far-future untrusted timestamps as stale instead of defeating the 24h backoff.
        if (transfer.sentAt > now + MAX_FUTURE_SKEW_MS) return 5 * MINUTE_MS;
        const age = Math.max(0, now - transfer.sentAt);
        // Back off rapid polling on stale/abandoned transfers older than 24h or errored refetches.
        if (error || (age >= DAY_MS && data?.stage !== "ready"))
          return 5 * MINUTE_MS;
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
  /** True when reading this transfer's status failed, so old unclaimed transfers aren't silently hidden. */
  failed?: boolean;
}

/** Whether a transfer has something left to say. What arrived is in a balance, and what never left still is. */
export const isListed = (
  { transfer, status, failed }: FollowedTransfer,
  now = Date.now(),
) =>
  status && isOpen(status)
    ? true
    : failed && !status
      ? true
      : (!status || status.stage === "failed") &&
        now - transfer.sentAt < DAY_MS;

/** The transfers still on their way or waiting to be claimed, and those that failed today. The newest is first. */
export function useBridgeTransfers(accounts: Address[]) {
  const config = useConfig();
  const text = stored.use();
  const sent = useMemo(() => parseSent(text), [text]);
  const statusQuery = useStatusQuery();
  const normalizedAccounts = [
    ...new Set(accounts.map((account) => getAddress(account))),
  ];
  const reads = normalizedAccounts.flatMap((account) =>
    portfolioChains.map(({ id }) => ({ account, chainId: id })),
  );
  const histories = useQueries({
    queries: reads.map(({ chainId, account }) =>
      historyQuery(config, chainId, account),
    ),
  });

  const sentForAccounts = sent.filter(({ account }) =>
    normalizedAccounts.includes(account),
  );
  const sentKeys = new Set(
    sentForAccounts.map(({ from, hash }) => `${from}:${hash.toLowerCase()}`),
  );
  const indexed = histories.flatMap(({ data = [] }, index) => {
    const account = reads[index]?.account;
    if (!account) return [];
    return data.map((transfer) => ({
      ...transfer,
      account,
      // Never let untrusted subgraph hide a recently locally-sent transfer as arrived without receipt verification.
      settled: sentKeys.has(`${transfer.from}:${transfer.hash.toLowerCase()}`)
        ? undefined
        : transfer.settled,
    }));
  });
  const indexedKeys = new Set(
    indexed.map(({ from, hash }) => `${from}:${hash.toLowerCase()}`),
  );
  const all = [
    ...sentForAccounts
      .filter(
        ({ from, hash }) => !indexedKeys.has(`${from}:${hash.toLowerCase()}`),
      )
      .map((transfer) => ({
        ...transfer,
        settled: undefined as "arrived" | "failed" | undefined,
        clockOffset: 0,
      })),
    ...indexed,
  ];
  const open = all.filter(({ settled }) => !settled);
  const statuses = useQueries({ queries: open.map(statusQuery) });

  const followed = all.map((entry) => {
    if (entry.settled === "arrived") {
      return {
        item: {
          transfer: entry,
          status: { stage: "arrived" } as const,
        } satisfies FollowedTransfer,
        clockOffset: entry.clockOffset ?? 0,
      };
    }
    if (entry.settled === "failed") {
      return {
        item: {
          transfer: entry,
          status: { stage: "failed" } as const,
        } satisfies FollowedTransfer,
        clockOffset: entry.clockOffset ?? 0,
      };
    }
    const query = statuses[open.indexOf(entry)];
    return {
      item: {
        transfer: entry,
        status: query?.data,
        failed: Boolean(query?.isError && !query.data),
      } satisfies FollowedTransfer,
      clockOffset: entry.clockOffset ?? 0,
    };
  });
  const browserNow = Date.now();
  return {
    transfers: followed
      .filter(({ item, clockOffset }) =>
        isListed(item, browserNow + clockOffset),
      )
      .map(({ item }) => item)
      .sort((a, b) => b.transfer.sentAt - a.transfer.sentAt),
    failed:
      histories.some(({ isError, data }) => isError && !data) ||
      statuses.some(({ isError, data }) => isError && !data),
    retry: () => {
      for (const query of histories) if (query.isError) query.refetch();
      for (const query of statuses) if (query.isError) query.refetch();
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
