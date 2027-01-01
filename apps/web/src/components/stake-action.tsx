import { useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import { isDeclined } from "../lib/declined";
import { dayFormat } from "../lib/format";
import { language } from "../lib/settings";
import {
  type ActionStep,
  type StakeAction,
  sendAction,
  takerOf,
} from "../lib/stake-actions";
import { useTransaction } from "../lib/use-transaction";

/** Sends stake actions from the connected wallet, and says what it is waiting for. */
export function useStakeAction(account: Address | undefined) {
  const t = useTranslate();
  const [waiting, setWaiting] = useState<{ step: ActionStep; taker: string }>();
  const transaction = useTransaction((config, action: StakeAction, signal) => {
    if (!account) return Promise.reject(new Error("Wallet is not connected"));
    const taker = takerOf(action) ?? "";
    return sendAction(
      config,
      account,
      action,
      (step) => setWaiting({ step, taker }),
      signal,
    );
  });
  const waitingFor = () => {
    if (waiting?.step === "allow")
      return t("stakeAllow", { name: waiting.taker });
    return t(waiting?.step === "allowing" ? "confirming" : "approveInWallet");
  };
  return {
    ...transaction,
    waitingFor,
    mutate: (action: StakeAction) => {
      if (!account) return;
      setWaiting(undefined);
      transaction.mutate(action);
    },
    reset: () => {
      setWaiting(undefined);
      transaction.reset();
    },
  };
}

export function ActionError({ error }: { error: Error | null }) {
  const t = useTranslate();
  return (
    error && (
      <p className="wallet-error" role="alert">
        {t(isDeclined(error) ? "declined" : "sendFailed")}
      </p>
    )
  );
}

export function useDate() {
  const format = dayFormat(language.use());
  return (day: number) => format.format(day);
}
