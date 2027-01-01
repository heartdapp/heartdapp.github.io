import { type Connector, useConnect, useConnectors } from "wagmi";
import coinbaseIcon from "../assets/wallets/coinbase.svg?url";
import phantomIcon from "../assets/wallets/phantom.svg?url";
import walletConnectIcon from "../assets/wallets/walletconnect.svg?url";
import { useTranslate } from "../i18n";
import { isDeclined } from "../lib/declined";
import { isPhone } from "../lib/device";
import { ForwardIcon, Spinner } from "./icons";
import { WalletIcon } from "./wallet-icon";

const ICONS: Record<string, string> = {
  "app.phantom": phantomIcon,
  coinbaseWalletSDK: coinbaseIcon,
  walletConnect: walletConnectIcon,
};

/** Our own icon, or the one an installed wallet embeds. Never a remote address. */
function walletIcon({ id, icon }: Connector) {
  const embedded = icon?.trim();
  const known = Object.hasOwn(ICONS, id) ? ICONS[id] : undefined;
  return known ?? (embedded?.startsWith("data:image/") ? embedded : undefined);
}

/** Installed wallets first. The generic browser row shows only for a wallet without its own row. */
function visibleWallets(connectors: readonly Connector[]) {
  const announced = connectors.some(
    ({ id, type }) => type === "injected" && id !== "injected",
  );
  const hideGeneric = announced || !("ethereum" in window);
  const rank = ({ type }: Connector) => (type === "injected" ? 0 : 1);
  return connectors
    .filter(({ id }) => id !== "injected" || !hideGeneric)
    .sort((a, b) => rank(a) - rank(b));
}

/**
 * Phantom's phone app cannot return to the site after a WalletConnect approval. This is its
 * documented link for opening the page in its own browser, where it is an installed wallet.
 */
function phantomLink() {
  if (!isPhone() || "phantom" in window) return undefined;
  const { href, origin } = window.location;
  return `https://phantom.app/ul/browse/${encodeURIComponent(href)}?ref=${encodeURIComponent(origin)}`;
}

export function ConnectPanel({
  onWalletConnect,
}: {
  onWalletConnect: () => void;
}) {
  const t = useTranslate();
  const connectors = useConnectors();
  const { mutate: connect, error, isPending, variables } = useConnect();
  const phantom = phantomLink();

  return (
    <>
      <ul className="wallet-list">
        {visibleWallets(connectors).map((connector) => {
          const pushes = connector.id === "walletConnect";
          const name =
            connector.id === "coinbaseWalletSDK"
              ? "Coinbase Wallet"
              : connector.id === "injected"
                ? t("browserWallet")
                : connector.name;
          const waiting = isPending && variables?.connector === connector;
          return (
            <li key={connector.uid}>
              <button
                type="button"
                className="wallet-row"
                disabled={isPending}
                aria-busy={waiting || undefined}
                onClick={() => {
                  if (pushes) {
                    onWalletConnect();
                  } else {
                    connect({ connector });
                  }
                }}
              >
                <WalletIcon src={walletIcon(connector)} name={name} />
                <span className="row-label">
                  {name}
                  {waiting && <small>{t("approveInWallet")}</small>}
                  {pushes && <small>{t("walletConnectDetail")}</small>}
                </span>
                {waiting ? (
                  <Spinner />
                ) : (
                  pushes && (
                    <span className="icon-directional">
                      <ForwardIcon />
                    </span>
                  )
                )}
              </button>
            </li>
          );
        })}
        {phantom && (
          <li>
            <a
              className="wallet-row"
              href={isPending ? undefined : phantom}
              aria-disabled={isPending || undefined}
            >
              <WalletIcon src={phantomIcon} name="Phantom" />
              <span>
                Phantom
                <small>{t("opensInPhantom")}</small>
              </span>
            </a>
          </li>
        )}
      </ul>
      {error && (
        <p className="wallet-error" role="alert">
          {t(isDeclined(error) ? "declined" : "connectFailed")}
        </p>
      )}
    </>
  );
}
