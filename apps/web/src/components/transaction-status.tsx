import type { ReactNode } from "react";
import type { Hash } from "viem";
import { useConfig } from "wagmi";
import { useTranslate } from "../i18n";
import { isDemoHash } from "../lib/demo";
import { CheckIcon } from "./icons";

/** Follows a transaction that was sent. */
export function TransactionStatus({
  chainId,
  hash,
  isSuccess,
  error,
  done,
  children,
  onDone,
}: {
  chainId: number;
  hash: Hash;
  isSuccess: boolean;
  error: Error | null;
  /** Said once it is in a block. */
  done: string;
  /** What was sent. */
  children: ReactNode;
  onDone: () => void;
}) {
  const t = useTranslate();
  const { chains } = useConfig();
  const explorer = chains.find(({ id }) => id === chainId)?.blockExplorers
    ?.default.url;

  return (
    <>
      <div className="sent" aria-live="polite">
        {isSuccess && (
          <span className="sent-icon">
            <CheckIcon />
          </span>
        )}
        <strong>
          {isSuccess ? done : error ? t("sendUnconfirmed") : t("confirming")}
        </strong>
        {children}
      </div>
      {isDemoHash(hash) ? (
        <p className="pairing-hint">{t("demoSent")}</p>
      ) : (
        <a
          className="wallet-action"
          href={`${explorer}/tx/${hash}`}
          target="_blank"
          rel="noreferrer"
        >
          {t("viewTransaction")}
        </a>
      )}
      <button type="button" className="wallet-action" onClick={onDone}>
        {t("done")}
      </button>
    </>
  );
}
