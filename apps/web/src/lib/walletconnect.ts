import type { Config, CreateConnectorFn } from "wagmi";

// Set from the first pairing until disconnect. WalletConnect keeps the session itself in IndexedDB,
// which cannot be read without starting it. Keep "walletconnect" out of this name: WalletConnect
// moves every localStorage key containing it into IndexedDB.
const SAVED_KEY = "heartican.wc-session";

export function hasSavedWalletConnect(): boolean {
  try {
    return localStorage.getItem(SAVED_KEY) !== null;
  } catch {
    return false; // Storage is blocked, or this is the server.
  }
}

function saveWalletConnect(): void {
  try {
    localStorage.setItem(SAVED_KEY, "1");
  } catch {
    // Storage is blocked, so the connection lasts until the page closes.
  }
}

/** Keeps WalletConnect off after a reload. */
export function forgetWalletConnect(): void {
  try {
    localStorage.removeItem(SAVED_KEY);
  } catch {
    // Storage is blocked, so nothing was saved.
  }
}

const DISCONNECT_TIMEOUT_MS = 2_000;

// The parts of WalletConnect's provider used here. wagmi does not type them.
type SessionProvider = {
  signer?: {
    session?: { topic: string };
    client?: {
      session: {
        delete: (
          topic: string,
          reason: { code: number; message: string },
        ) => Promise<void>;
      };
    };
    cleanup?: () => Promise<void>;
  };
};

/** Deletes the session on this side only. The wallet keeps its half until it expires. */
async function deleteSession({ signer }: SessionProvider): Promise<void> {
  const topic = signer?.session?.topic;
  if (topic) {
    await signer.client?.session.delete(topic, {
      code: 6000,
      message: "User disconnected.",
    });
  }
  await signer?.cleanup?.();
}

let wanted = false;

/**
 * Changes two things about wagmi's WalletConnect connector:
 *
 * - It normally starts on every page view and contacts Reown's servers. Here it stays off until
 *   someone opens the wallet drawer or has a saved session.
 * - Its disconnect fails or hangs when offline and keeps the session, so the next connection would skip the
 *   QR code and reuse it. Here the session is deleted anyway.
 */
export function onDemandWalletConnect(
  create: CreateConnectorFn,
): CreateConnectorFn {
  return (config) => {
    const connector = create(config);
    return {
      ...connector,
      getProvider(parameters) {
        return wanted || hasSavedWalletConnect()
          ? connector.getProvider.call(this, parameters)
          : Promise.resolve(undefined);
      },
      connect: function (this: typeof connector, parameters) {
        // Before the approval, because a phone can close this page while its wallet is open.
        saveWalletConnect();
        return connector.connect.call(this, parameters);
      } as typeof connector.connect,
      async disconnect() {
        try {
          await Promise.race([
            connector.disconnect.call(this),
            new Promise((_, reject) =>
              setTimeout(reject, DISCONNECT_TIMEOUT_MS),
            ),
          ]);
        } catch {
          const provider = (await this.getProvider()) as SessionProvider;
          await deleteSession(provider).catch(() => {});
        }
        forgetWalletConnect();
      },
      async isAuthorized() {
        const authorized = await connector.isAuthorized.call(this);
        if (!authorized) forgetWalletConnect();
        return authorized;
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
