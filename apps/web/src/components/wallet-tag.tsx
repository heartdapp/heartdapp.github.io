import type { ReactNode } from "react";
import type { Address as AddressType } from "viem";
import { useEnsName } from "wagmi";
import { mainnet } from "wagmi/chains";
import { useTranslate } from "../i18n";
import { isDemo } from "../lib/demo";
import { useSavedWallets } from "../lib/saved-wallets";
import { Address } from "./address";

/** The name a wallet was saved with, or else its ENS name. */
export function useWalletName(address: AddressType): string | undefined {
  const t = useTranslate();
  const saved = useSavedWallets().find((one) => one.address === address)?.name;
  const demo = isDemo(address);
  const { data: ensName } = useEnsName({
    address,
    chainId: mainnet.id,
    query: { enabled: !saved && !demo },
  });
  return demo ? t("demo") : saved || ensName || undefined;
}

/** Says whose the list below it is, by name or else by address. */
export function WalletTag({
  address,
  children,
}: {
  address: AddressType;
  /** Its total, on the other side. */
  children?: ReactNode;
}) {
  return (
    <h4 className="wallet-tag">
      <Address address={address} name={useWalletName(address)} />
      {children && <span className="wallet-tag-total">{children}</span>}
    </h4>
  );
}
