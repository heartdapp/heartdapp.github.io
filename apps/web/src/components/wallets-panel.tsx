import { useTranslate } from "../i18n";
import { type SavedWallet, useSavedWallets } from "../lib/saved-wallets";
import { ShortAddress } from "./address";
import { AddressAvatar } from "./address-avatar";
import { ForwardIcon, WalletsIcon } from "./icons";

export function WalletsPanel({
  onAdd,
  onOpen,
}: {
  onAdd: () => void;
  onOpen: (wallet: SavedWallet) => void;
}) {
  const t = useTranslate();
  const wallets = useSavedWallets();

  return (
    <>
      {wallets.length > 0 ? (
        <div className="menu">
          {wallets.map((wallet) => {
            const { address, name } = wallet;
            return (
              <button
                key={address}
                type="button"
                className="menu-row saved-wallet"
                title={address}
                onClick={() => onOpen(wallet)}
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
                <span className="icon-directional">
                  <ForwardIcon />
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="wallets-empty">
          <span className="wallets-empty-icon">
            <WalletsIcon />
          </span>
          {t("noWallets")}
        </div>
      )}
      <button type="button" className="wallet-action" onClick={onAdd}>
        {t("addWallet")}
      </button>
    </>
  );
}
