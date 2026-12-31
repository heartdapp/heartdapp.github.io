import { BaseError, UserRejectedRequestError } from "viem";
import { type Connector, useConnect, useConnectors } from "wagmi";
import coinbaseIcon from "../assets/wallets/coinbase.svg?url";
import phantomIcon from "../assets/wallets/phantom.svg?url";
import walletConnectIcon from "../assets/wallets/walletconnect.svg?url";
import { isPhone } from "../lib/device";
import { WalletIcon } from "./wallet-icon";

const LABELS: Record<string, string> = {
  coinbaseWalletSDK: "Coinbase Wallet",
  injected: "Browser wallet",
};

const DETAILS: Record<string, string> = {
  walletConnect: "Robinhood, Rainbow, MetaMask and more",
};

const ICONS: Record<string, string> = {
  "app.phantom": phantomIcon,
  coinbaseWalletSDK: coinbaseIcon,
  walletConnect: walletConnectIcon,
};

/** Our own icon, or the one an installed wallet embeds. Never a remote address. */
function walletIcon({ id, icon }: Connector) {
  const embedded = icon?.trim();
  return (
    ICONS[id] ?? (embedded?.startsWith("data:image/") ? embedded : undefined)
  );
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

function errorMessage(error: Error) {
  if (
    error instanceof BaseError &&
    error.walk((cause) => cause instanceof UserRejectedRequestError)
  ) {
    return "The request was declined in your wallet.";
  }
  return "That didn't connect. Open your wallet and try again.";
}

export function ConnectPanel({
  onWalletConnect,
}: {
  /** Shows the WalletConnect screen. Gets the row, so focus can return to it. */
  onWalletConnect: (row: HTMLElement) => void;
}) {
  const connectors = useConnectors();
  const { mutate: connect, error, isPending, variables } = useConnect();
  const phantom = phantomLink();

  return (
    <>
      <ul className="wallet-list">
        {visibleWallets(connectors).map((connector) => {
          const name = LABELS[connector.id] ?? connector.name;
          const waiting = isPending && variables?.connector === connector;
          return (
            <li key={connector.uid}>
              <button
                type="button"
                className="wallet-row"
                disabled={waiting}
                onClick={(event) => {
                  if (connector.id === "walletConnect") {
                    onWalletConnect(event.currentTarget);
                  } else {
                    connect({ connector });
                  }
                }}
              >
                <WalletIcon src={walletIcon(connector)} name={name} />
                <span>
                  {name}
                  <small>
                    {waiting
                      ? "Approve the request in your wallet"
                      : DETAILS[connector.id]}
                  </small>
                </span>
              </button>
            </li>
          );
        })}
        {phantom && (
          <li>
            <a className="wallet-row" href={phantom}>
              <WalletIcon src={phantomIcon} name="Phantom" />
              <span>
                Phantom
                <small>Opens this page in the Phantom app</small>
              </span>
            </a>
          </li>
        )}
      </ul>
      {error && (
        <p className="wallet-error" role="alert">
          {errorMessage(error)}
        </p>
      )}
    </>
  );
}
