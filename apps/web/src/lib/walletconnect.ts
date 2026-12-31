import {
  ChainNotConfiguredError,
  type Config,
  type CreateConnectorFn,
  createConnector,
  extractRpcUrls,
  ProviderNotFoundError,
} from "@wagmi/core";
import {
  type Address,
  getAddress,
  numberToHex,
  SwitchChainError,
  UserRejectedRequestError,
} from "viem";
import { WALLETCONNECT_METHODS } from "./wallet";

// Set from the first pairing until disconnect. WalletConnect keeps the session itself in IndexedDB,
// which cannot be read without starting it. Keep "walletconnect" out of this name: WalletConnect
// moves every localStorage key containing it into IndexedDB.
const SAVED_KEY = "heartdapp.wc-session";
const CHAIN_STORAGE_KEY = "wc@2:ethereum_provider:/chainId";
const NAMESPACE = "eip155";
const DISCONNECT_TIMEOUT_MS = 2_000;
const WALLETCONNECT_EVENTS = [
  "chainChanged",
  "accountsChanged",
  "message",
  "disconnect",
  "connect",
] as const;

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

export interface WalletConnectMetadata {
  name: string;
  description: string;
  url: string;
  icons: string[];
  redirect?: { native?: string; universal?: string };
}

export interface WalletConnectParameters {
  projectId: string;
  metadata: WalletConnectMetadata;
  /** Overrides UniversalProvider creation in tests. */
  loadSigner?: () => Promise<UniversalSigner>;
}

interface SessionStruct {
  topic: string;
  namespaces: Record<string, { accounts?: string[]; chains?: string[] }>;
}

/** The subset of `@walletconnect/universal-provider` used by this connector. */
export interface UniversalSigner {
  session?: SessionStruct;
  events?: { setMaxListeners?: (n: number) => void };
  client?: {
    core?: {
      storage?: {
        getItem: <T = unknown>(key: string) => Promise<T | undefined>;
        setItem: <T = unknown>(key: string, value: T) => Promise<void>;
      };
      relayer?: {
        connected?: boolean;
        restartTransport?: () => Promise<void>;
      };
    };
    session?: {
      delete: (
        topic: string,
        reason: { code: number; message: string },
      ) => Promise<void>;
    };
  };
  connect: (opts: {
    optionalNamespaces: Record<
      string,
      {
        chains: string[];
        methods: string[];
        events: string[];
        rpcMap: Record<number, string>;
      }
    >;
    pairingTopic?: string;
  }) => Promise<SessionStruct | undefined>;
  disconnect: () => Promise<void>;
  request: <T = unknown>(
    args: { method: string; params?: unknown[] | Record<string, unknown> },
    chain?: string,
  ) => Promise<T>;
  on: (event: string, listener: (...args: unknown[]) => void) => void;
  off?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (
    event: string,
    listener: (...args: unknown[]) => void,
  ) => void;
  cleanup?: () => Promise<void>;
}

type Listener = (...args: unknown[]) => void;

export interface WalletConnectProvider {
  readonly signer: UniversalSigner;
  readonly session: SessionStruct | undefined;
  readonly accounts: string[];
  readonly chainId: number;
  readonly isWalletConnect: true;
  connect: (opts: {
    optionalChains: number[];
    rpcMap: Record<number, string>;
    pairingTopic?: string;
  }) => Promise<void>;
  disconnect: () => Promise<void>;
  reset: () => void;
  request: <T = unknown>(args: {
    method: string;
    params?: unknown[] | Record<string, unknown>;
  }) => Promise<T>;
  on: (event: string, listener: Listener) => WalletConnectProvider;
  removeListener: (event: string, listener: Listener) => WalletConnectProvider;
}

function parseAccount(account: string): { chainId?: number; address: string } {
  if (!account.startsWith(`${NAMESPACE}:`)) return { address: account };
  const [, chain, address = ""] = account.split(":");
  const chainId = Number(chain);
  return {
    chainId: Number.isFinite(chainId) ? chainId : undefined,
    address,
  };
}

function parseChainId(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return Number.NaN;
  if (value.startsWith(`${NAMESPACE}:`)) return Number(value.split(":")[1]);
  return value.startsWith("0x") ? Number.parseInt(value, 16) : Number(value);
}

/**
 * Minimal EIP-1193 adapter over `@walletconnect/universal-provider`.
 * Replaces `@walletconnect/ethereum-provider` so `@reown/appkit` (and its pinned `zod@3`) is never
 * installed or bundled — this app renders its own QR code in `WalletConnectPanel`.
 */
async function createEip1193Provider(
  signer: UniversalSigner,
  defaultChainId: number,
): Promise<WalletConnectProvider> {
  const listeners = new Map<string, Set<Listener>>();
  let accounts: string[] = [];
  let chainId = defaultChainId;

  const emit = (event: string, ...args: unknown[]) => {
    for (const listener of [...(listeners.get(event) ?? [])]) {
      listener(...args);
    }
  };

  const persistChainId = () => {
    if (!signer.session) return;
    void signer.client?.core?.storage
      ?.setItem(CHAIN_STORAGE_KEY, chainId)
      .catch(() => {});
  };

  const applySession = (session: SessionStruct, preferredChainId?: number) => {
    const rawAccounts = session.namespaces[NAMESPACE]?.accounts ?? [];
    const parsed = rawAccounts
      .map(parseAccount)
      .filter(
        (one): one is { chainId: number; address: string } =>
          one.chainId !== undefined && one.address !== "",
      );
    const chains = [...new Set(parsed.map((one) => one.chainId))];
    if (preferredChainId !== undefined && chains.includes(preferredChainId)) {
      chainId = preferredChainId;
    } else if (chains[0] !== undefined) {
      chainId = chains[0];
    }
    accounts = parsed
      .filter((one) => one.chainId === chainId)
      .map((one) => one.address);
  };

  const reset = () => {
    accounts = [];
    chainId = defaultChainId;
  };

  signer.on("display_uri", (uri) => emit("display_uri", uri));

  signer.on("accountsChanged", (next) => {
    const list = Array.isArray(next) ? next : [next];
    accounts = list
      .filter((one): one is string => typeof one === "string")
      .map((one) => parseAccount(one).address);
    emit("accountsChanged", accounts);
  });

  signer.on("chainChanged", (next) => {
    const id = parseChainId(next);
    if (!Number.isFinite(id)) return;
    chainId = id;
    persistChainId();
    emit("chainChanged", numberToHex(chainId));
  });

  signer.on("session_event", (payload) => {
    emit("session_event", payload);
  });

  signer.on("session_delete", (payload) => {
    reset();
    emit("session_delete", payload);
    emit("disconnect", payload);
  });

  if (signer.session) {
    try {
      const saved =
        await signer.client?.core?.storage?.getItem<number>(CHAIN_STORAGE_KEY);
      applySession(
        signer.session,
        typeof saved === "number" ? saved : undefined,
      );
    } catch {
      await signer.disconnect().catch(() => {});
      reset();
    }
  }

  const provider: WalletConnectProvider = {
    signer,
    get session() {
      return signer.session;
    },
    get accounts() {
      return accounts;
    },
    get chainId() {
      return chainId;
    },
    isWalletConnect: true,
    async connect({ optionalChains, rpcMap, pairingTopic }) {
      const session = await signer.connect({
        optionalNamespaces: {
          [NAMESPACE]: {
            chains: optionalChains.map((id) => `${NAMESPACE}:${id}`),
            methods: [...WALLETCONNECT_METHODS],
            events: [...WALLETCONNECT_EVENTS],
            rpcMap,
          },
        },
        pairingTopic,
      });
      if (!session) return;
      applySession(session, optionalChains[0]);
      persistChainId();
      emit("connect", { chainId: numberToHex(chainId) });
    },
    async disconnect() {
      if (signer.session) await signer.disconnect();
      reset();
    },
    reset,
    async request<T = unknown>(args: {
      method: string;
      params?: unknown[] | Record<string, unknown>;
    }): Promise<T> {
      if (args.method === "eth_chainId") return numberToHex(chainId) as T;
      if (
        args.method === "eth_accounts" ||
        args.method === "eth_requestAccounts"
      ) {
        return accounts as T;
      }
      return signer.request<T>(args, `${NAMESPACE}:${chainId}`);
    },
    on(event, listener) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return provider;
    },
    removeListener(event, listener) {
      listeners.get(event)?.delete(listener);
      return provider;
    },
  };

  return provider;
}

/** Deletes the session on this side only. The wallet keeps its half until it expires. */
async function deleteSession(provider: WalletConnectProvider): Promise<void> {
  const { signer } = provider;
  const topic = signer.session?.topic;
  if (topic) {
    await signer.client?.session?.delete(topic, {
      code: 6000,
      message: "User disconnected.",
    });
  }
  await signer.cleanup?.();
  provider.reset();
}

let wanted = false;

/** Resets lazy activation in tests. */
export function resetWalletConnectDemand(): void {
  wanted = false;
}

/**
 * On-demand WalletConnect connector built directly on `@walletconnect/universal-provider`:
 *
 * - Stays off on page load until someone opens the wallet list or has a saved session.
 * - Never loads `@reown/appkit` (the drawer draws its own QR code).
 * - Cleans up local session state even when disconnecting offline.
 */
export function walletConnect(
  parameters: WalletConnectParameters,
): CreateConnectorFn {
  let provider_: WalletConnectProvider | undefined;
  let providerPromise: Promise<WalletConnectProvider | undefined> | undefined;

  let accountsChanged: Listener | undefined;
  let chainChanged: Listener | undefined;
  let onConnectListener: Listener | undefined;
  let displayUri: Listener | undefined;
  let sessionDelete: Listener | undefined;
  let disconnectListener: Listener | undefined;

  return createConnector<WalletConnectProvider | undefined>((config) => {
    const rpcMap = () =>
      Object.fromEntries(
        config.chains.map((chain) => {
          const [url] = extractRpcUrls({
            chain,
            transports: config.transports,
          });
          return [chain.id, url ?? ""];
        }),
      );

    const handleAccountsChanged = (accounts: unknown) => {
      const list = Array.isArray(accounts)
        ? accounts.filter((one): one is string => typeof one === "string")
        : [];
      if (list.length === 0) void handleDisconnect();
      else
        config.emitter.emit("change", {
          accounts: list.map((one) => getAddress(one)),
        });
    };

    const handleChainChanged = (chain: unknown) => {
      const id = parseChainId(chain);
      if (Number.isFinite(id)) config.emitter.emit("change", { chainId: id });
    };

    const handleConnect = (info: unknown) => {
      const id = parseChainId((info as { chainId?: unknown })?.chainId);
      const accounts = (provider_?.accounts ?? []).map((one) =>
        getAddress(one),
      );
      if (Number.isFinite(id))
        config.emitter.emit("connect", { accounts, chainId: id });
    };

    const handleDisplayUri = (uri: unknown) => {
      if (typeof uri === "string") {
        config.emitter.emit("message", { type: "display_uri", data: uri });
      }
    };

    const detachActive = (provider?: WalletConnectProvider) => {
      if (!provider) return;
      if (accountsChanged) {
        provider.removeListener("accountsChanged", accountsChanged);
        accountsChanged = undefined;
      }
      if (chainChanged) {
        provider.removeListener("chainChanged", chainChanged);
        chainChanged = undefined;
      }
      if (disconnectListener) {
        provider.removeListener("disconnect", disconnectListener);
        disconnectListener = undefined;
      }
      if (sessionDelete) {
        provider.removeListener("session_delete", sessionDelete);
        sessionDelete = undefined;
      }
      if (!onConnectListener) {
        onConnectListener = handleConnect;
        provider.on("connect", onConnectListener);
      }
    };

    const handleDisconnect = async () => {
      config.emitter.emit("disconnect");
      detachActive(provider_);
    };

    const initProvider = async (): Promise<
      WalletConnectProvider | undefined
    > => {
      const defaultChainId = config.chains[0]?.id;
      if (!defaultChainId) return undefined;
      const signer = parameters.loadSigner
        ? await parameters.loadSigner()
        : await (async () => {
            const { UniversalProvider } = await import(
              "@walletconnect/universal-provider"
            );
            return (await UniversalProvider.init({
              projectId: parameters.projectId,
              metadata: parameters.metadata,
              disableProviderPing: true,
              telemetryEnabled: false,
            })) as unknown as UniversalSigner;
          })();
      signer.events?.setMaxListeners?.(Number.POSITIVE_INFINITY);
      return createEip1193Provider(signer, defaultChainId);
    };

    return {
      id: "walletConnect",
      name: "WalletConnect",
      type: "walletConnect",

      async setup() {
        const provider = await this.getProvider().catch(() => undefined);
        if (!provider) return;
        if (!onConnectListener) {
          onConnectListener = handleConnect;
          provider.on("connect", onConnectListener);
        }
        if (!sessionDelete) {
          sessionDelete = () => void handleDisconnect();
          provider.on("session_delete", sessionDelete);
        }
      },

      async getProvider({ chainId } = {}) {
        if (!wanted && !hasSavedWalletConnect()) return undefined;
        if (!provider_) {
          if (!providerPromise) {
            providerPromise = initProvider().catch((error) => {
              providerPromise = undefined;
              throw error;
            });
          }
          provider_ = await providerPromise;
        }
        if (chainId && provider_) await this.switchChain?.({ chainId });
        return provider_;
      },

      async connect({ chainId, withCapabilities, ...rest } = {}) {
        // Save before approval, because a phone can close this page while its wallet is open.
        saveWalletConnect();
        wanted = true;
        try {
          const provider = await this.getProvider();
          if (!provider) throw new ProviderNotFoundError();

          if (!displayUri) {
            displayUri = handleDisplayUri;
            provider.on("display_uri", displayUri);
          }

          let targetChainId = chainId;
          if (!targetChainId) {
            const state =
              ((await config.storage?.getItem("state")) as
                | { chainId?: number }
                | undefined) ?? {};
            targetChainId = config.chains.some((x) => x.id === state.chainId)
              ? state.chainId
              : config.chains[0]?.id;
          }
          if (!targetChainId) throw new Error("No chains found on connector.");

          if (!provider.session) {
            const others = config.chains
              .filter((chain) => chain.id !== targetChainId)
              .map((chain) => chain.id);
            await provider.connect({
              optionalChains: [targetChainId, ...others],
              rpcMap: rpcMap(),
              ...("pairingTopic" in rest &&
              typeof rest.pairingTopic === "string"
                ? { pairingTopic: rest.pairingTopic }
                : {}),
            });
          }

          const accounts = (
            await provider.request<string[]>({ method: "eth_requestAccounts" })
          ).map((one) => getAddress(one));

          let currentChainId = await this.getChainId();
          if (chainId && currentChainId !== chainId) {
            const chain = await this.switchChain?.({ chainId }).catch(
              (error: { code?: number; cause?: { message?: string } }) => {
                if (
                  error.code === UserRejectedRequestError.code &&
                  error.cause?.message !==
                    "Missing or invalid. request() method: wallet_addEthereumChain"
                )
                  throw error;
                return { id: currentChainId };
              },
            );
            currentChainId = chain?.id ?? currentChainId;
          }

          if (displayUri) {
            provider.removeListener("display_uri", displayUri);
            displayUri = undefined;
          }
          if (onConnectListener) {
            provider.removeListener("connect", onConnectListener);
            onConnectListener = undefined;
          }
          if (!accountsChanged) {
            accountsChanged = handleAccountsChanged;
            provider.on("accountsChanged", accountsChanged);
          }
          if (!chainChanged) {
            chainChanged = handleChainChanged;
            provider.on("chainChanged", chainChanged);
          }
          if (!disconnectListener) {
            disconnectListener = () => void handleDisconnect();
            provider.on("disconnect", disconnectListener);
          }
          if (!sessionDelete) {
            sessionDelete = () => void handleDisconnect();
            provider.on("session_delete", sessionDelete);
          }

          return {
            accounts: (withCapabilities
              ? accounts.map((address) => ({ address, capabilities: {} }))
              : accounts) as never,
            chainId: currentChainId,
          };
        } catch (error) {
          const err = error as Error;
          if (/(user rejected|connection request reset)/i.test(err?.message)) {
            throw new UserRejectedRequestError(err);
          }
          throw error;
        }
      },

      async disconnect() {
        const provider = await this.getProvider();
        try {
          if (provider) {
            await Promise.race([
              provider.disconnect().catch((error: Error) => {
                if (!/No matching key/i.test(error?.message)) throw error;
              }),
              new Promise((_, reject) =>
                setTimeout(reject, DISCONNECT_TIMEOUT_MS),
              ),
            ]);
          }
        } catch {
          if (provider) await deleteSession(provider).catch(() => {});
        } finally {
          detachActive(provider);
          forgetWalletConnect();
        }
      },

      async getAccounts(): Promise<readonly Address[]> {
        const provider = await this.getProvider();
        return (provider?.accounts ?? []).map((one) => getAddress(one));
      },

      async getChainId() {
        const provider = await this.getProvider();
        return provider?.chainId ?? config.chains[0]?.id ?? 1;
      },

      async isAuthorized() {
        try {
          const provider = await this.getProvider();
          const authorized = Boolean(
            provider?.session && provider.accounts.length > 0,
          );
          if (!authorized) forgetWalletConnect();
          return authorized;
        } catch {
          forgetWalletConnect();
          return false;
        }
      },

      async switchChain({ addEthereumChainParameter, chainId }) {
        const provider = await this.getProvider();
        if (!provider) throw new ProviderNotFoundError();
        const chain = config.chains.find((x) => x.id === chainId);
        if (!chain) throw new SwitchChainError(new ChainNotConfiguredError());

        let listener: ((opts: { chainId?: number }) => void) | undefined;
        try {
          await Promise.all([
            new Promise<void>((resolve) => {
              listener = (opts) => {
                if (opts.chainId === chainId) {
                  if (listener) config.emitter.off("change", listener);
                  resolve();
                }
              };
              config.emitter.on("change", listener);
            }),
            provider.request({
              method: "wallet_switchEthereumChain",
              params: [{ chainId: numberToHex(chainId) }],
            }),
          ]);
          return chain;
        } catch (err) {
          if (listener) config.emitter.off("change", listener);
          const error = err as Error;
          if (/(user rejected)/i.test(error?.message)) {
            throw new UserRejectedRequestError(error);
          }
          try {
            const blockExplorerUrls =
              addEthereumChainParameter?.blockExplorerUrls ??
              (chain.blockExplorers?.default.url
                ? [chain.blockExplorers.default.url]
                : []);
            const rpcUrls = addEthereumChainParameter?.rpcUrls?.length
              ? addEthereumChainParameter.rpcUrls
              : [...chain.rpcUrls.default.http];
            await provider.request({
              method: "wallet_addEthereumChain",
              params: [
                {
                  blockExplorerUrls,
                  chainId: numberToHex(chainId),
                  chainName: addEthereumChainParameter?.chainName ?? chain.name,
                  iconUrls: addEthereumChainParameter?.iconUrls,
                  nativeCurrency:
                    addEthereumChainParameter?.nativeCurrency ??
                    chain.nativeCurrency,
                  rpcUrls,
                },
              ],
            });
            return chain;
          } catch (addError) {
            throw new UserRejectedRequestError(addError as Error);
          }
        }
      },

      onAccountsChanged: handleAccountsChanged,
      onChainChanged: handleChainChanged,
      onDisconnect: () => void handleDisconnect(),
    };
  });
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
