import type { Config, CreateConnectorFn } from "wagmi";

const STORAGE_PREFIX = "wc@2:";

function storageKeys(): string[] {
  try {
    return Object.keys(localStorage).filter((key) =>
      key.startsWith(STORAGE_PREFIX),
    );
  } catch {
    return []; // Storage is blocked, or this is the server.
  }
}

export const hasWalletConnectStorage = () => storageKeys().length > 0;

/** Forget every saved session, so a disconnected wallet stays disconnected after a reload. */
export function purgeWalletConnectStorage(): void {
  for (const key of storageKeys()) localStorage.removeItem(key);
}

let wanted = false;

/**
 * Changes two things about wagmi's WalletConnect connector:
 *
 * - It normally starts on every page view and contacts Reown's servers. Here it stays off until
 *   someone opens the wallet window or has a saved session.
 * - Its disconnect fails when the relay is unreachable. Here the saved session is cleared instead.
 */
export function onDemandWalletConnect(
  create: CreateConnectorFn,
): CreateConnectorFn {
  return (config) => {
    const connector = create(config);
    return {
      ...connector,
      getProvider(parameters) {
        return wanted || hasWalletConnectStorage()
          ? connector.getProvider.call(this, parameters)
          : Promise.resolve(undefined);
      },
      async disconnect() {
        try {
          await connector.disconnect.call(this);
        } catch {
          purgeWalletConnectStorage();
        }
      },
    };
  };
}

export const findWalletConnect = (config: Config) =>
  config.connectors.find(({ id }) => id === "walletConnect");

/** Turn WalletConnect on, and start loading it so the QR code appears sooner. */
export function startWalletConnect(config: Config): void {
  wanted = true;
  findWalletConnect(config)
    ?.getProvider()
    .catch(() => {});
}
