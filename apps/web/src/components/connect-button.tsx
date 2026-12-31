import type { ComponentProps } from "react";
import { useConnection } from "wagmi";
import { useTranslate } from "../i18n";
import { useHydrated } from "../lib/use-hydrated";

export function ConnectButton(props: ComponentProps<"button">) {
  const t = useTranslate();
  const { address } = useConnection();
  const hydrated = useHydrated();

  return (
    <button {...props} type="button" className="connect-button">
      {hydrated && address ? (
        <span className="profile-label">{t("profile")}</span>
      ) : (
        t("connectWallet")
      )}
    </button>
  );
}
