import type { Config, CreateConnectorFn } from "wagmi";

const STORAGE_PREFIX = "wc@2:";

function storageKeys(): string[] {
  try {
    return Object.keys(localStorage).filter((key) =>
      key.startsWith(STORAGE_PREFIX),
    );
  } catch {
    return []; // Storage is blocked.
  }
}

export const hasWalletConnectStorage = () => storageKeys().length > 0;

/** Forget every saved session, so a disconnected wallet stays disconnected after a reload. */
export function purgeWalletConnectStorage(): void {
  for (const key of storageKeys()) localStorage.removeItem(key);
}

/**
 * WalletConnect's disconnect throws when its relay is unreachable, which stops wagmi from clearing
 * its own state. Clear the saved session instead.
 */
export function resilientDisconnect(
  create: CreateConnectorFn,
): CreateConnectorFn {
  return (config) => {
    const connector = create(config);
    return {
      ...connector,
      disconnect: async () => {
        try {
          await connector.disconnect();
        } catch {
          purgeWalletConnectStorage();
        }
      },
    };
  };
}

export const findWalletConnect = (config: Config) =>
  config.connectors.find(({ id }) => id === "walletConnect");

/** Start the provider and its relay connection early, so the QR code appears sooner. */
export function prewarmWalletConnect(config: Config): void {
  if (config.state.status === "connected") return;
  // wagmi caches the provider, so repeat calls are free.
  findWalletConnect(config)
    ?.getProvider()
    .catch(() => {});
}
