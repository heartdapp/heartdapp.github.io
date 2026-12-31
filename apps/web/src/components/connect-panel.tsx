import { BaseError, UserRejectedRequestError } from "viem";
import { type Connector, useConnect, useConnectors } from "wagmi";

const LABELS: Record<string, string> = {
  coinbaseWalletSDK: "Coinbase Wallet",
  injected: "Browser wallet",
};

const DETAILS: Record<string, string> = {
  walletConnect: "Robinhood, Rainbow, MetaMask and more",
};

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
  const isPhone = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
  if (!isPhone || "phantom" in window) return undefined;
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

export function ConnectPanel({ onDone }: { onDone: () => void }) {
  const connectors = useConnectors();
  const {
    mutate: connect,
    error,
    isPending,
    variables,
  } = useConnect({
    // Set here, because this panel is gone by the time the connection finishes.
    mutation: { onSuccess: onDone },
  });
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
                onClick={() => {
                  connect({ connector });
                  // Reown's window opens next, and this one would cover it.
                  if (connector.id === "walletConnect") onDone();
                }}
              >
                <span className="wallet-icon" aria-hidden="true">
                  {connector.icon?.startsWith("data:image/") ? (
                    <img src={connector.icon} alt="" />
                  ) : (
                    name.charAt(0)
                  )}
                </span>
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
              <span className="wallet-icon" aria-hidden="true">
                P
              </span>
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
