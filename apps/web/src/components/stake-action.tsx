import { useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import { isDeclined } from "../lib/declined";
import { demoAction, isDemo } from "../lib/demo";
import { language } from "../lib/settings";
import {
  type ActionStep,
  type StakeAction,
  sendAction,
  takerOf,
} from "../lib/stake-actions";
import { useTransaction } from "../lib/use-transaction";

/** Sends stake actions from the connected wallet, and says what it is waiting for. */
export function useStakeAction(account: Address) {
  const t = useTranslate();
  const [waiting, setWaiting] = useState<{ step: ActionStep; taker: string }>();
  const transaction = useTransaction((config, action: StakeAction) => {
    if (isDemo(account)) return demoAction(action);
    const taker = takerOf(action) ?? "";
    return sendAction(config, account, action, (step) =>
      setWaiting({ step, taker }),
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
      setWaiting(undefined);
      transaction.mutate(action);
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

/** Contracts count days in UTC. */
export function useDate() {
  const format = new Intl.DateTimeFormat(language.use(), {
    dateStyle: "medium",
    timeZone: "UTC",
  });
  return (day: number) => format.format(day);
}
