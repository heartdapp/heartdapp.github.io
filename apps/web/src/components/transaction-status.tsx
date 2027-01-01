import { QueryClientContext } from "@tanstack/react-query";
import { getConnection } from "@wagmi/core";
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import type { Hash } from "viem";
import { useConfig } from "wagmi";
import { useTranslate } from "../i18n";
import { refreshForRepeat } from "../lib/rescan";
import type { ChainId } from "../lib/transfer";
import { isMock } from "../mock/config";
import { CheckIcon, Spinner } from "./icons";

function activeAccount(config: ReturnType<typeof useConfig>) {
  try {
    return getConnection(config)?.address;
  } catch {
    return undefined;
  }
}

/** Follows a transaction that was sent. */
export function TransactionStatus({
  chainId,
  hash,
  blockNumber,
  isSuccess,
  error,
  done,
  children,
  onAgain,
  onDone,
}: {
  chainId: ChainId;
  hash: Hash;
  /** Block in which this transaction confirmed, when known, so repeating syncs at or above it. */
  blockNumber?: bigint;
  isSuccess: boolean;
  error: Error | null;
  /** Said once it is in a block. */
  done: string;
  /** What was sent. */
  children: ReactNode;
  /** Returns to the form to do another once this one has succeeded. */
  onAgain?: () => void | Promise<void>;
  onDone: () => void;
}) {
  const t = useTranslate();
  const config = useConfig();
  const queryClient = useContext(QueryClientContext);
  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const abortRef = useRef<AbortController | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = undefined;
      refreshingRef.current = false;
    };
  }, []);

  const explorer = config.chains.find(({ id }) => id === chainId)
    ?.blockExplorers?.default.url;

  const confirming = !isSuccess && !error;

  const handleAgain = () => {
    if (!onAgain || refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    void (async () => {
      try {
        if (queryClient) {
          await refreshForRepeat(config, queryClient, {
            chainId,
            account: activeAccount(config),
            hash,
            blockNumber,
            signal: controller.signal,
          }).catch(() => {});
        }
        if (controller.signal.aborted || !mountedRef.current) return;
        await onAgain();
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = undefined;
        }
        refreshingRef.current = false;
        if (mountedRef.current) setRefreshing(false);
      }
    })();
  };

  const handleDone = () => {
    abortRef.current?.abort();
    abortRef.current = undefined;
    onDone();
  };

  return (
    <>
      <div
        className="sent"
        aria-live="polite"
        aria-busy={confirming || undefined}
      >
        {(isSuccess || confirming) && (
          <span className="sent-icon">
            {isSuccess ? <CheckIcon /> : <Spinner />}
          </span>
        )}
        <strong>
          {isSuccess ? done : error ? t("sendUnconfirmed") : t("confirming")}
        </strong>
        {children}
      </div>
      {isMock(config) ? (
        <p className="pairing-hint">{t("demoSent")}</p>
      ) : (
        explorer && (
          <a
            className="wallet-action"
            href={`${explorer}/tx/${hash}`}
            target="_blank"
            rel="noreferrer"
          >
            {t("viewTransaction")}
          </a>
        )
      )}
      {isSuccess && onAgain && (
        <button
          type="button"
          className="wallet-action"
          disabled={refreshing}
          aria-busy={refreshing || undefined}
          onClick={handleAgain}
        >
          {refreshing && <Spinner />}
          {t("again")}
        </button>
      )}
      <button type="button" className="wallet-action" onClick={handleDone}>
        {t("done")}
      </button>
    </>
  );
}
