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
  isAddress,
  numberToHex,
  SwitchChainError,
  UserRejectedRequestError,
} from "viem";
import { isDeclined } from "./declined";
import { mode } from "./settings";
import { WALLETCONNECT_METHODS } from "./wallet";

// Set from the first pairing until disconnect. WalletConnect keeps the session itself in IndexedDB,
// which cannot be read without starting it. Keep "walletconnect" out of this name: WalletConnect
// moves every localStorage key containing it into IndexedDB.
const SAVED_KEY = "heartdapp.wc-session";
const CHAIN_STORAGE_KEY = "wc@2:ethereum_provider:/chainId";
const NAMESPACE = "eip155";
const DISCONNECT_TIMEOUT_MS = 2_000;
const MAX_DISPLAY_URI_LENGTH = 2_048;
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
    on?: (event: string, listener: (...args: unknown[]) => void) => void;
    off?: (event: string, listener: (...args: unknown[]) => void) => void;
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
  setDefaultChain?: (chain: string) => void;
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
  setChainId: (chainId: number) => void;
  request: <T = unknown>(args: {
    method: string;
    params?: unknown[] | Record<string, unknown>;
  }) => Promise<T>;
  on: (event: string, listener: Listener) => WalletConnectProvider;
  removeListener: (event: string, listener: Listener) => WalletConnectProvider;
}

function isValidChainId(id: number): boolean {
  return Number.isSafeInteger(id) && id > 0;
}

function parseChainId(value: unknown): number {
  if (typeof value === "number")
    return isValidChainId(value) ? value : Number.NaN;
  if (typeof value !== "string") return Number.NaN;
  const trimmed = value.trim();
  if (!trimmed) return Number.NaN;
  if (trimmed.startsWith(`${NAMESPACE}:`)) {
    const parts = trimmed.split(":");
    if (parts.length !== 2 || !/^\d+$/.test(parts[1] ?? "")) return Number.NaN;
    const id = Number(parts[1]);
    return isValidChainId(id) ? id : Number.NaN;
  }
  if (/^0x[0-9a-f]+$/i.test(trimmed)) {
    const id = Number.parseInt(trimmed, 16);
    return isValidChainId(id) ? id : Number.NaN;
  }
  if (/^\d+$/.test(trimmed)) {
    const id = Number(trimmed);
    return isValidChainId(id) ? id : Number.NaN;
  }
  return Number.NaN;
}

function parseAccount(account: string): { chainId?: number; address?: string } {
  const trimmed = account.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith(`${NAMESPACE}:`)) {
    const parts = trimmed.split(":");
    if (parts.length !== 3) return {};
    const chainId = parseChainId(parts[1]);
    const address = parts[2] ?? "";
    return {
      chainId: isValidChainId(chainId) ? chainId : undefined,
      address: isAddress(address) ? address : undefined,
    };
  }
  return { address: isAddress(trimmed) ? trimmed : undefined };
}

function isValidDisplayUri(uri: unknown): uri is string {
  return (
    typeof uri === "string" &&
    uri.startsWith("wc:") &&
    uri.length <= MAX_DISPLAY_URI_LENGTH
  );
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function isUnrecognizedChainError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current);
    if (typeof current === "object") {
      const code = (current as { code?: unknown }).code;
      if (code === 4902) return true;
      const { message, details, shortMessage } = current as {
        message?: unknown;
        details?: unknown;
        shortMessage?: unknown;
      };
      for (const text of [details, shortMessage, message]) {
        if (
          typeof text === "string" &&
          /(unrecognized chain|unknown chain|chain.*not.*added|not.*configured|try adding the chain|missing or invalid.*chainid)/i.test(
            text,
          )
        ) {
          return true;
        }
      }
      current = (current as { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return false;
}

function deduplicateAddresses(addresses: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const address of addresses) {
    if (!isAddress(address)) continue;
    const lower = address.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    unique.push(address);
  }
  return unique;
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
    const rawAccounts = Object.entries(session.namespaces ?? {}).flatMap(
      ([key, ns]) =>
        key === NAMESPACE || key.startsWith(`${NAMESPACE}:`)
          ? (ns?.accounts ?? [])
          : [],
    );
    const parsed = rawAccounts
      .map(parseAccount)
      .filter(
        (one): one is { chainId: number; address: string } =>
          one.chainId !== undefined && one.address !== undefined,
      );
    const chains = [...new Set(parsed.map((one) => one.chainId))];
    if (preferredChainId !== undefined && chains.includes(preferredChainId)) {
      chainId = preferredChainId;
    } else if (chains[0] !== undefined) {
      chainId = chains[0];
    }
    accounts = deduplicateAddresses(
      parsed.filter((one) => one.chainId === chainId).map((one) => one.address),
    );
    signer.setDefaultChain?.(`${NAMESPACE}:${chainId}`);
  };

  const reset = () => {
    accounts = [];
    chainId = defaultChainId;
  };

  let syncingChain = false;

  const setChainId = (nextChainId: number, fromSigner = false) => {
    if (!isValidChainId(nextChainId)) return;
    if (fromSigner && syncingChain) return;
    const changed = chainId !== nextChainId;
    chainId = nextChainId;
    if (!fromSigner && !syncingChain) {
      syncingChain = true;
      try {
        signer.setDefaultChain?.(`${NAMESPACE}:${chainId}`);
      } finally {
        syncingChain = false;
      }
    }
    persistChainId();
    if (changed || !fromSigner) emit("chainChanged", numberToHex(chainId));
  };

  signer.on("display_uri", (uri) => {
    if (isValidDisplayUri(uri)) emit("display_uri", uri);
  });

  signer.on("accountsChanged", (next) => {
    const list = Array.isArray(next) ? next : [next];
    accounts = deduplicateAddresses(
      list
        .filter((one): one is string => typeof one === "string")
        .map((one) => parseAccount(one).address)
        .filter((one): one is string => one !== undefined),
    );
    emit("accountsChanged", accounts);
  });

  signer.on("chainChanged", (next) => {
    const id = parseChainId(next);
    if (!isValidChainId(id)) return;
    setChainId(id, true);
  });

  signer.on("session_update", (payload) => {
    const namespaces = (
      payload as { params?: { namespaces?: SessionStruct["namespaces"] } }
    )?.params?.namespaces;
    const session = namespaces
      ? { topic: signer.session?.topic ?? "", namespaces }
      : signer.session;
    if (!session) return;
    const prevChainId = chainId;
    const prevAccounts = accounts;
    applySession(session, chainId);
    if (chainId !== prevChainId) {
      persistChainId();
      emit("chainChanged", numberToHex(chainId));
    }
    const accountsChanged =
      accounts.length !== prevAccounts.length ||
      accounts.some(
        (addr, index) =>
          addr.toLowerCase() !== prevAccounts[index]?.toLowerCase(),
      );
    if (accountsChanged) emit("accountsChanged", accounts);
  });

  signer.on("session_event", (payload) => {
    emit("session_event", payload);
  });

  signer.on("session_delete", (payload) => {
    reset();
    emit("session_delete", payload);
    emit("disconnect", payload);
  });

  signer.client?.on?.("session_expire", (payload) => {
    const topic = (payload as { topic?: unknown })?.topic;
    if (
      typeof topic === "string" &&
      signer.session?.topic &&
      topic !== signer.session.topic
    ) {
      return;
    }
    void signer.cleanup?.().catch(() => {});
    try {
      signer.session = undefined;
    } catch {
      // Ignore read-only session mocks.
    }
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
        typeof saved === "number" && isValidChainId(saved) ? saved : undefined,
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
      try {
        if (signer.session) await signer.disconnect();
      } finally {
        reset();
      }
    },
    reset,
    setChainId,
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
  try {
    if (topic) {
      await signer.client?.session
        ?.delete(topic, {
          code: 6000,
          message: "User disconnected.",
        })
        .catch(() => {});
    }
  } finally {
    await signer.cleanup?.().catch(() => {});
    try {
      signer.session = undefined;
    } catch {
      // Ignore read-only session mocks.
    }
    provider.reset();
  }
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
  let pairingGeneration = 0;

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
        ? accounts.filter(
            (one): one is string => typeof one === "string" && isAddress(one),
          )
        : [];
      if (list.length === 0) void handleDisconnect();
      else
        config.emitter.emit("change", {
          accounts: list.map((one) => getAddress(one)),
        });
    };

    const handleChainChanged = (chain: unknown) => {
      const id = parseChainId(chain);
      if (isValidChainId(id)) config.emitter.emit("change", { chainId: id });
    };

    const handleConnect = (info: unknown) => {
      const id = parseChainId((info as { chainId?: unknown })?.chainId);
      const accounts = (provider_?.accounts ?? [])
        .filter((one) => isAddress(one))
        .map((one) => getAddress(one));
      if (isValidChainId(id) && accounts.length > 0)
        config.emitter.emit("connect", { accounts, chainId: id });
    };

    const attachActive = (provider: WalletConnectProvider) => {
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
        if (!wanted && (!hasSavedWalletConnect() || mode.get() === "demo"))
          return undefined;
        if (!provider_) {
          if (!providerPromise) {
            providerPromise = initProvider().catch((error) => {
              providerPromise = undefined;
              throw error;
            });
          }
          provider_ = await providerPromise;
        }
        if (
          chainId &&
          provider_?.session &&
          provider_.accounts.length > 0 &&
          provider_.chainId !== chainId
        ) {
          await this.switchChain?.({ chainId });
        }
        return provider_;
      },

      async connect({ chainId, withCapabilities, ...rest } = {}) {
        const attempt = ++pairingGeneration;
        if (displayUri && provider_) {
          provider_.removeListener("display_uri", displayUri);
          displayUri = undefined;
        }
        // Save before approval, because a phone can close this page while its wallet is open.
        saveWalletConnect();
        wanted = true;
        let onDisplayUri: Listener | undefined;
        try {
          const provider = await this.getProvider();
          if (!provider) throw new ProviderNotFoundError();
          if (attempt !== pairingGeneration) {
            throw new Error("WalletConnect pairing superseded.");
          }

          onDisplayUri = (uri: unknown) => {
            if (attempt === pairingGeneration && isValidDisplayUri(uri)) {
              config.emitter.emit("message", {
                type: "display_uri",
                data: uri,
              });
            }
          };
          if (displayUri) provider.removeListener("display_uri", displayUri);
          displayUri = onDisplayUri;
          provider.on("display_uri", displayUri);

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

          if (onDisplayUri && displayUri === onDisplayUri) {
            provider.removeListener("display_uri", displayUri);
            displayUri = undefined;
          }
          if (attempt !== pairingGeneration) {
            throw new Error("WalletConnect pairing superseded.");
          }

          const rawAccounts = await provider.request<string[]>({
            method: "eth_requestAccounts",
          });
          const accounts = (Array.isArray(rawAccounts) ? rawAccounts : [])
            .filter(
              (one): one is string => typeof one === "string" && isAddress(one),
            )
            .map((one) => getAddress(one));
          if (accounts.length === 0) {
            await deleteSession(provider).catch(() => {});
            throw new Error("WalletConnect session has no EVM accounts.");
          }

          // Attach active listeners before any switchChain call so chainChanged is observed.
          attachActive(provider);

          let currentChainId = await this.getChainId();
          if (chainId && currentChainId !== chainId) {
            const chain = await this.switchChain?.({ chainId }).catch(
              (error: unknown) => {
                if (
                  isDeclined(error) &&
                  (error as { cause?: { message?: string } })?.cause
                    ?.message !==
                    "Missing or invalid. request() method: wallet_addEthereumChain"
                ) {
                  throw error;
                }
                return { id: currentChainId };
              },
            );
            currentChainId = chain?.id ?? currentChainId;
          }

          return {
            accounts: (withCapabilities
              ? accounts.map((address) => ({ address, capabilities: {} }))
              : accounts) as never,
            chainId: currentChainId,
          };
        } catch (error) {
          if (onDisplayUri && displayUri === onDisplayUri && provider_) {
            provider_.removeListener("display_uri", displayUri);
            displayUri = undefined;
          }
          if (attempt === pairingGeneration && !provider_?.session) {
            forgetWalletConnect();
          }
          if (error instanceof UserRejectedRequestError) throw error;
          if (isDeclined(error)) {
            throw new UserRejectedRequestError(toError(error));
          }
          throw error;
        }
      },

      async disconnect() {
        let provider = provider_;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const withTimeout = <T>(promise: Promise<T>): Promise<T> =>
          new Promise<T>((resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error("WalletConnect disconnect timed out.")),
              DISCONNECT_TIMEOUT_MS,
            );
            promise.then(
              (value) => {
                clearTimeout(timer);
                resolve(value);
              },
              (error) => {
                clearTimeout(timer);
                reject(error);
              },
            );
          });
        try {
          if (!provider) {
            provider = await withTimeout(this.getProvider());
          }
          if (provider) {
            await withTimeout(provider.disconnect());
          }
        } catch {
          if (provider) await deleteSession(provider).catch(() => {});
        } finally {
          clearTimeout(timer);
          if (provider && (provider.session || provider.accounts.length > 0)) {
            await deleteSession(provider).catch(() => {});
          }
          detachActive(provider);
          forgetWalletConnect();
        }
      },

      async getAccounts(): Promise<readonly Address[]> {
        const provider = await this.getProvider();
        return (provider?.accounts ?? [])
          .filter((one) => isAddress(one))
          .map((one) => getAddress(one));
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
        if (provider.chainId === chainId) return chain;

        let changed = false;
        const listener = (opts: { chainId?: number }) => {
          if (opts.chainId === chainId) changed = true;
        };
        config.emitter.on("change", listener);

        const syncSwitchedChain = () => {
          if (provider.chainId !== chainId) {
            provider.setChainId(chainId);
          }
          config.emitter.off("change", listener);
          if (!changed) {
            config.emitter.emit("change", { chainId });
          }
        };

        try {
          await provider.request({
            method: "wallet_switchEthereumChain",
            params: [{ chainId: numberToHex(chainId) }],
          });
          syncSwitchedChain();
          return chain;
        } catch (err) {
          if (err instanceof UserRejectedRequestError) {
            config.emitter.off("change", listener);
            throw err;
          }
          if (isDeclined(err)) {
            config.emitter.off("change", listener);
            throw new UserRejectedRequestError(toError(err));
          }
          if (!isUnrecognizedChainError(err)) {
            config.emitter.off("change", listener);
            throw new SwitchChainError(toError(err));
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
            syncSwitchedChain();
            return chain;
          } catch (addError) {
            config.emitter.off("change", listener);
            if (addError instanceof UserRejectedRequestError) throw addError;
            if (isDeclined(addError)) {
              throw new UserRejectedRequestError(toError(addError));
            }
            throw new SwitchChainError(toError(addError));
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
