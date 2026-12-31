import type { ComponentProps } from "react";
import { useTranslate } from "../i18n";
import { MenuIcon } from "./icons";

/** Opens the menu, where wallets are connected. */
export function ConnectButton(props: ComponentProps<"button">) {
  const t = useTranslate();

  return (
    <button
      {...props}
      type="button"
      className="connect-button"
      aria-label={t("menu")}
    >
      <MenuIcon />
    </button>
  );
}
