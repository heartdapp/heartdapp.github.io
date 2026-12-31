import { useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import { htmlLang } from "../i18n/languages";
import { isDemo } from "../lib/demo";
import { useSavedWallets } from "../lib/saved-wallets";
import { language } from "../lib/settings";
import { ShortAddress } from "./address";
import { AddressAvatar } from "./address-avatar";
import { CheckIcon } from "./icons";
import { ReceiveAddress } from "./receive-address";

/** The address to send an asset to, for one of the wallets on the page. */
export function ReceivePanel({
  symbol,
  networks,
  accounts,
}: {
  symbol: string;
  networks: string[];
  /** The connected wallet is first. */
  accounts: Address[];
}) {
  const t = useTranslate();
  const saved = useSavedWallets();
  const list = new Intl.ListFormat(htmlLang(language.use()), {
    type: "disjunction",
  });
  const [chosen, setChosen] = useState(accounts[0]);
  if (!chosen) return null;
  // Its code and copy hold the warning too, so nothing real can be sent there.
  const warning = isDemo(chosen) ? t("receiveDemo") : undefined;

  return (
    <>
      {accounts.length > 1 && (
        <div className="menu">
          {accounts.map((address) => {
            const name = saved.find((one) => one.address === address)?.name;
            return (
              <button
                key={address}
                type="button"
                className="menu-row saved-wallet"
                title={address}
                aria-pressed={address === chosen}
                onClick={() => setChosen(address)}
              >
                <span className="menu-row-icon">
                  <AddressAvatar address={address} />
                </span>
                <span className="row-label">
                  {name || <ShortAddress address={address} />}
                </span>
                {name && (
                  <span className="menu-row-value">
                    <ShortAddress address={address} />
                  </span>
                )}
                {address === chosen && <CheckIcon />}
              </button>
            );
          })}
        </div>
      )}
      <ReceiveAddress key={chosen} address={chosen} code={warning} />
      <p className="pairing-hint">
        {warning ??
          t("receiveNote", { symbol, networks: list.format(networks) })}
      </p>
    </>
  );
}
