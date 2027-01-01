import type { ReactNode } from "react";
import type { Hash } from "viem";
import { useConfig } from "wagmi";
import { useTranslate } from "../i18n";
import type { ChainId } from "../lib/transfer";
import { isMock } from "../mock/config";
import { CheckIcon, Spinner } from "./icons";

/** Follows a transaction that was sent. */
export function TransactionStatus({
  chainId,
  hash,
  isSuccess,
  error,
  done,
  children,
  onAgain,
  onDone,
}: {
  chainId: ChainId;
  hash: Hash;
  isSuccess: boolean;
  error: Error | null;
  /** Said once it is in a block. */
  done: string;
  /** What was sent. */
  children: ReactNode;
  /** Returns to the form to do another once this one has succeeded. */
  onAgain?: () => void;
  onDone: () => void;
}) {
  const t = useTranslate();
  const config = useConfig();
  const explorer = config.chains.find(({ id }) => id === chainId)
    ?.blockExplorers?.default.url;

  const confirming = !isSuccess && !error;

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
        <button type="button" className="wallet-action" onClick={onAgain}>
          {t("again")}
        </button>
      )}
      <button type="button" className="wallet-action" onClick={onDone}>
        {t("done")}
      </button>
    </>
  );
}
