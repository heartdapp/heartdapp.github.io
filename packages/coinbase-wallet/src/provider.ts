import {
  type AppMetadata,
  type CommunicatorMessage,
  DEFAULT_KEYS_URL,
  PopupCommunicator,
  USER_REJECTED_ERROR_CODE,
} from "./communicator.js";
import {
  decryptContent,
  deriveSharedSecret,
  type EncryptedData,
  type EncryptedDataInput,
  encryptContent,
  exportKeyToHexString,
  generateKeyPair,
  importKeyFromHexString,
} from "./crypto.js";

const STORAGE_PREFIX = "heartdapp:cbw:";
const ACCOUNTS_KEY = "accounts";
const ACTIVE_CHAIN_KEY = "activeChain";
const AVAILABLE_CHAINS_KEY = "availableChains";
const CAPABILITIES_KEY = "capabilities";
const PEER_PUBLIC_KEY = "peerPublicKey";

const ALL_STORAGE_KEYS = [
  ACCOUNTS_KEY,
  ACTIVE_CHAIN_KEY,
  AVAILABLE_CHAINS_KEY,
  CAPABILITIES_KEY,
  PEER_PUBLIC_KEY,
] as const;

const UNSUPPORTED_METHODS = new Set([
  "eth_sign",
  "eth_signTypedData_v2",
  "eth_subscribe",
  "eth_unsubscribe",
]);

const HEX_CHAIN_ID_PATTERN = /^0x[0-9a-fA-F]+$/;
const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

export const PROVIDER_ERROR_CODES = {
  invalidParams: -32602,
  internal: -32603,
  userRejectedRequest: USER_REJECTED_ERROR_CODE,
  unauthorized: 4100,
  unsupportedMethod: 4200,
  disconnected: 4900,
  unsupportedChain: 4902,
} as const;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface EIP1193RequestArguments {
  readonly method: string;
  readonly params?: readonly unknown[] | Record<string, unknown>;
}

export interface ProviderConnectInfo {
  readonly chainId: `0x${string}`;
}

export interface ProviderMessage {
  readonly type: string;
  readonly data: unknown;
}

export interface ProviderEventMap {
  connect: ProviderConnectInfo;
  disconnect: ProviderRpcError;
  chainChanged: `0x${string}`;
  accountsChanged: string[];
  message: ProviderMessage;
}

export class ProviderRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "ProviderRpcError";
    this.code = code;
    if (data !== undefined) {
      this.data = data;
    }
  }
}

interface StoredChain {
  id: number;
  rpcUrl?: string;
}

interface SerializedRpcError {
  code?: number;
  message?: string;
  data?: unknown;
}

interface HandshakeContent {
  handshake: {
    method: string;
    params: Record<string, unknown>;
  };
}

interface EncryptedContent {
  encrypted: EncryptedData;
}

interface RPCRequestMessage extends CommunicatorMessage {
  id: string;
  sender: string;
  content: HandshakeContent | EncryptedContent;
  timestamp: Date;
}

interface RPCResponseMessage extends CommunicatorMessage {
  id: string;
  requestId: string;
  sender?: string;
  content: { encrypted: EncryptedDataInput } | { failure: SerializedRpcError };
  timestamp?: Date;
}

interface DecryptedRPCResponse {
  result: { value: unknown } | { error: SerializedRpcError };
  data?: {
    chains?: Record<string, string>;
    capabilities?: Record<string, Record<string, unknown>>;
  };
}

export interface CoinbaseSmartWalletProviderOptions {
  appName?: string;
  appLogoUrl?: string | null;
  appChainIds?: number[];
  keysUrl?: string;
  preference?: {
    options?: string;
    telemetry?: boolean;
  };
  storage?: StorageLike;
  communicator?: PopupCommunicator;
  popupPollIntervalMs?: number;
}

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }
}

function createSafeStorage(provided?: StorageLike): StorageLike {
  if (provided) return provided;
  if (typeof globalThis.localStorage !== "undefined") {
    try {
      const probeKey = `${STORAGE_PREFIX}__probe__`;
      globalThis.localStorage.setItem(probeKey, "1");
      globalThis.localStorage.removeItem(probeKey);
      return globalThis.localStorage;
    } catch {
      return new MemoryStorage();
    }
  }
  return new MemoryStorage();
}

function toHexChainId(chainId: number): `0x${string}` {
  return `0x${chainId.toString(16)}`;
}

function parseChainId(value: unknown): number {
  if (typeof value === "number") {
    if (Number.isSafeInteger(value) && value > 0) return value;
    throw new ProviderRpcError(
      PROVIDER_ERROR_CODES.invalidParams,
      `Invalid chainId: ${String(value)}`,
    );
  }
  if (typeof value === "string" && HEX_CHAIN_ID_PATTERN.test(value)) {
    const parsed = Number.parseInt(value, 16);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  throw new ProviderRpcError(
    PROVIDER_ERROR_CODES.invalidParams,
    `Invalid chainId: ${String(value)}`,
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeError(
  error: unknown,
  fallbackCode: number,
): ProviderRpcError {
  if (error instanceof ProviderRpcError) return error;
  if (error && typeof error === "object") {
    const maybeCode = (error as { code?: unknown }).code;
    const maybeMessage = (error as { message?: unknown }).message;
    const maybeData = (error as { data?: unknown }).data;
    const code =
      typeof maybeCode === "number" && Number.isInteger(maybeCode)
        ? maybeCode
        : fallbackCode;
    const message =
      typeof maybeMessage === "string" && maybeMessage.length > 0
        ? maybeMessage
        : "Provider RPC error.";
    return new ProviderRpcError(code, message, maybeData);
  }
  return new ProviderRpcError(
    fallbackCode,
    typeof error === "string" && error.length > 0
      ? error
      : "Provider RPC error.",
  );
}

function validateRequestArgs(args: EIP1193RequestArguments): void {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new ProviderRpcError(
      PROVIDER_ERROR_CODES.invalidParams,
      "Expected a single, non-array, object argument.",
    );
  }
  if (typeof args.method !== "string" || args.method.length === 0) {
    throw new ProviderRpcError(
      PROVIDER_ERROR_CODES.invalidParams,
      "'args.method' must be a non-empty string.",
    );
  }
  if (
    args.params !== undefined &&
    !Array.isArray(args.params) &&
    (typeof args.params !== "object" || args.params === null)
  ) {
    throw new ProviderRpcError(
      PROVIDER_ERROR_CODES.invalidParams,
      "'args.params' must be an object or array if provided.",
    );
  }
  if (UNSUPPORTED_METHODS.has(args.method)) {
    throw new ProviderRpcError(
      PROVIDER_ERROR_CODES.unsupportedMethod,
      `The method '${args.method}' is not supported by this provider.`,
    );
  }
}

function buildHandshakeParams(
  metadata: AppMetadata,
  params?: readonly unknown[] | Record<string, unknown>,
): Record<string, unknown> {
  const extra = isPlainRecord(params)
    ? params
    : Array.isArray(params) && isPlainRecord(params[0])
      ? params[0]
      : {};
  return {
    appName: metadata.appName,
    appLogoUrl: metadata.appLogoUrl,
    appChainIds: [...metadata.appChainIds],
    ...extra,
  };
}

/**
 * Zero-dependency EIP-1193 provider for Coinbase Smart Wallet (`https://keys.coinbase.com/connect`).
 *
 * - Keeps the dApp's P-256 ECDH private key strictly in memory (never written to storage).
 * - Persists only non-sensitive session state (accounts, active chain, available chains,
 *   capabilities, and peer public key) in storage.
 * - Sends zero telemetry or background requests.
 */
export class CoinbaseSmartWalletProvider {
  readonly isCoinbaseWallet = true;

  private readonly metadata: AppMetadata;
  private readonly defaultChainId: number;
  private readonly storage: StorageLike;
  private readonly communicator: PopupCommunicator;
  private readonly eventListeners = new Map<
    keyof ProviderEventMap,
    Set<(payload: never) => void>
  >();

  private accounts: string[];
  private chain: StoredChain;
  private ownKeyPair: CryptoKeyPair | null = null;
  private peerPublicKey: CryptoKey | null = null;
  private sharedSecret: CryptoKey | null = null;

  constructor(options: CoinbaseSmartWalletProviderOptions = {}) {
    const appChainIds = options.appChainIds ? [...options.appChainIds] : [];
    this.defaultChainId = appChainIds[0] ?? 1;
    this.metadata = {
      appName: options.appName || "Dapp",
      appLogoUrl: options.appLogoUrl ?? null,
      appChainIds,
    };
    this.storage = createSafeStorage(options.storage);
    this.communicator =
      options.communicator ??
      new PopupCommunicator({
        url: options.keysUrl ?? DEFAULT_KEYS_URL,
        metadata: this.metadata,
        preference: {
          options: "smartWalletOnly",
          telemetry: false,
        },
        popupPollIntervalMs: options.popupPollIntervalMs,
      });

    this.accounts = this.loadAccounts();
    this.chain = this.loadActiveChain() ?? { id: this.defaultChainId };
  }

  on<K extends keyof ProviderEventMap>(
    event: K,
    listener: (payload: ProviderEventMap[K]) => void,
  ): this {
    let listeners = this.eventListeners.get(event);
    if (!listeners) {
      listeners = new Set();
      this.eventListeners.set(event, listeners);
    }
    listeners.add(listener as (payload: never) => void);
    return this;
  }

  once<K extends keyof ProviderEventMap>(
    event: K,
    listener: (payload: ProviderEventMap[K]) => void,
  ): this {
    const wrapper = (payload: ProviderEventMap[K]) => {
      this.removeListener(event, wrapper);
      listener(payload);
    };
    return this.on(event, wrapper);
  }

  off<K extends keyof ProviderEventMap>(
    event: K,
    listener: (payload: ProviderEventMap[K]) => void,
  ): this {
    return this.removeListener(event, listener);
  }

  removeListener<K extends keyof ProviderEventMap>(
    event: K,
    listener: (payload: ProviderEventMap[K]) => void,
  ): this {
    const listeners = this.eventListeners.get(event);
    if (listeners) {
      listeners.delete(listener as (payload: never) => void);
      if (listeners.size === 0) {
        this.eventListeners.delete(event);
      }
    }
    return this;
  }

  removeAllListeners(event?: keyof ProviderEventMap): this {
    if (event) {
      this.eventListeners.delete(event);
    } else {
      this.eventListeners.clear();
    }
    return this;
  }

  emit<K extends keyof ProviderEventMap>(
    event: K,
    payload: ProviderEventMap[K],
  ): boolean {
    const listeners = this.eventListeners.get(event);
    if (!listeners || listeners.size === 0) return false;
    for (const listener of [...listeners]) {
      (listener as (arg: ProviderEventMap[K]) => void)(payload);
    }
    return true;
  }

  async request<TResult = unknown>(
    args: EIP1193RequestArguments,
  ): Promise<TResult> {
    validateRequestArgs(args);

    switch (args.method) {
      case "eth_accounts":
        return [...this.accounts] as TResult;

      case "eth_chainId":
        return toHexChainId(this.chain.id) as TResult;

      case "net_version":
        return String(this.chain.id) as TResult;

      case "eth_requestAccounts":
        return (await this.handleRequestAccounts(args)) as TResult;

      case "eth_coinbase": {
        if (this.accounts.length === 0) {
          throw new ProviderRpcError(
            PROVIDER_ERROR_CODES.unauthorized,
            "Must call 'eth_requestAccounts' before other methods.",
          );
        }
        return this.accounts[0] as TResult;
      }

      case "wallet_switchEthereumChain":
        return (await this.handleSwitchEthereumChain(args)) as TResult;

      case "wallet_addEthereumChain":
        return (await this.handleAddEthereumChain(args)) as TResult;

      case "wallet_getCapabilities":
        return this.handleGetCapabilities(args) as TResult;

      default: {
        if (this.accounts.length === 0) {
          throw new ProviderRpcError(
            PROVIDER_ERROR_CODES.unauthorized,
            "Must call 'eth_requestAccounts' before other methods.",
          );
        }
        return (await this.sendEncryptedPopupRequest(args)) as TResult;
      }
    }
  }

  /**
   * Closes the popup without erasing stored session state.
   */
  close(): void {
    this.communicator.disconnect();
  }

  /**
   * Disconnects the session, closes any open popup, and wipes all keys and session state.
   */
  async disconnect(): Promise<void> {
    this.communicator.disconnect();
    this.ownKeyPair = null;
    this.peerPublicKey = null;
    this.sharedSecret = null;
    this.accounts = [];
    this.chain = { id: this.defaultChainId };

    for (const key of ALL_STORAGE_KEYS) {
      this.removeStorageItem(key);
    }

    this.emit(
      "disconnect",
      new ProviderRpcError(
        PROVIDER_ERROR_CODES.disconnected,
        "User initiated disconnection.",
      ),
    );
  }

  private async handleRequestAccounts(
    args: EIP1193RequestArguments,
  ): Promise<string[]> {
    if (this.accounts.length > 0) {
      this.emit("connect", { chainId: toHexChainId(this.chain.id) });
      return [...this.accounts];
    }

    // Open the popup first to preserve the user-gesture context in Safari/mobile browsers.
    await this.communicator.waitForPopupLoaded();

    const keyPair = await generateKeyPair();
    const ownPublicKeyHex = await exportKeyToHexString(
      "public",
      keyPair.publicKey,
    );

    const handshakeMessage: RPCRequestMessage = {
      id: crypto.randomUUID(),
      sender: ownPublicKeyHex,
      content: {
        handshake: {
          method: "eth_requestAccounts",
          params: buildHandshakeParams(this.metadata, args.params),
        },
      },
      timestamp: new Date(),
    };

    const response =
      await this.communicator.postRequestAndWaitForResponse<RPCResponseMessage>(
        handshakeMessage,
      );

    if (!isPlainRecord(response.content)) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.internal,
        "Invalid handshake response from wallet.",
      );
    }
    if ("failure" in response.content) {
      throw normalizeError(
        response.content.failure,
        PROVIDER_ERROR_CODES.internal,
      );
    }
    if (
      typeof response.sender !== "string" ||
      response.sender.length === 0 ||
      !("encrypted" in response.content)
    ) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.internal,
        "Malformed encrypted handshake response from wallet.",
      );
    }

    const peerPublicKey = await importKeyFromHexString(
      "public",
      response.sender,
    );
    const sharedSecret = await deriveSharedSecret(
      keyPair.privateKey,
      peerPublicKey,
    );

    const decrypted = await decryptContent<DecryptedRPCResponse>(
      response.content.encrypted,
      sharedSecret,
    );

    if (!isPlainRecord(decrypted) || !isPlainRecord(decrypted.result)) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.internal,
        "Malformed decrypted handshake response.",
      );
    }

    if ("error" in decrypted.result) {
      throw normalizeError(
        decrypted.result.error,
        PROVIDER_ERROR_CODES.internal,
      );
    }

    const rawAccounts = decrypted.result.value;
    if (
      !Array.isArray(rawAccounts) ||
      !rawAccounts.every(
        (item): item is string =>
          typeof item === "string" && ADDRESS_PATTERN.test(item),
      )
    ) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.internal,
        "Invalid accounts returned by wallet.",
      );
    }
    if (rawAccounts.length === 0) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.userRejectedRequest,
        "Accounts received is empty.",
      );
    }

    // Commit session keys and non-sensitive state only after decryption & validation succeed.
    this.ownKeyPair = keyPair;
    this.peerPublicKey = peerPublicKey;
    this.sharedSecret = sharedSecret;
    this.accounts = [...rawAccounts];

    this.setStorageItem(PEER_PUBLIC_KEY, response.sender);
    this.storeJson(ACCOUNTS_KEY, this.accounts);
    this.applyResponseMetadata(decrypted.data);
    this.storeJson(ACTIVE_CHAIN_KEY, this.chain);

    this.emit("connect", { chainId: toHexChainId(this.chain.id) });
    this.emit("accountsChanged", [...this.accounts]);

    return [...this.accounts];
  }

  private async handleSwitchEthereumChain(
    args: EIP1193RequestArguments,
  ): Promise<null> {
    if (this.accounts.length === 0) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.unauthorized,
        "Must call 'eth_requestAccounts' before other methods.",
      );
    }
    if (
      !Array.isArray(args.params) ||
      !isPlainRecord(args.params[0]) ||
      args.params[0].chainId === undefined
    ) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.invalidParams,
        "Invalid wallet_switchEthereumChain parameters.",
      );
    }

    const targetChainId = parseChainId(args.params[0].chainId);
    if (targetChainId === this.chain.id) {
      return null;
    }

    if (this.updateChainFromAvailable(targetChainId)) {
      return null;
    }

    const popupResult = await this.sendEncryptedPopupRequest(args);
    if (popupResult === null) {
      if (!this.updateChainFromAvailable(targetChainId)) {
        this.setActiveChain({ id: targetChainId });
      }
    }
    return popupResult as null;
  }

  private async handleAddEthereumChain(
    args: EIP1193RequestArguments,
  ): Promise<null> {
    if (this.accounts.length === 0) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.unauthorized,
        "Must call 'eth_requestAccounts' before other methods.",
      );
    }
    if (
      !Array.isArray(args.params) ||
      !isPlainRecord(args.params[0]) ||
      args.params[0].chainId === undefined
    ) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.invalidParams,
        "Invalid wallet_addEthereumChain parameters.",
      );
    }

    const targetChainId = parseChainId(args.params[0].chainId);
    const popupResult = await this.sendEncryptedPopupRequest(args);
    if (popupResult === null) {
      if (!this.updateChainFromAvailable(targetChainId)) {
        const rpcUrls = args.params[0].rpcUrls;
        const rpcUrl =
          Array.isArray(rpcUrls) && typeof rpcUrls[0] === "string"
            ? rpcUrls[0]
            : undefined;
        this.setActiveChain(
          rpcUrl ? { id: targetChainId, rpcUrl } : { id: targetChainId },
        );
      }
    }
    return popupResult as null;
  }

  private handleGetCapabilities(
    args: EIP1193RequestArguments,
  ): Record<string, Record<string, unknown>> {
    if (this.accounts.length === 0) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.unauthorized,
        "Must call 'eth_requestAccounts' before other methods.",
      );
    }
    if (
      !Array.isArray(args.params) ||
      (args.params.length !== 1 && args.params.length !== 2) ||
      typeof args.params[0] !== "string" ||
      !ADDRESS_PATTERN.test(args.params[0])
    ) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.invalidParams,
        "Invalid wallet_getCapabilities parameters.",
      );
    }

    const requestedAccount = args.params[0].toLowerCase();
    if (
      !this.accounts.some(
        (account) => account.toLowerCase() === requestedAccount,
      )
    ) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.unauthorized,
        "No active account found.",
      );
    }

    const rawFilterChainIds = args.params[1];
    let filterChainIds: string[] | undefined;
    if (rawFilterChainIds !== undefined) {
      if (
        !Array.isArray(rawFilterChainIds) ||
        !rawFilterChainIds.every(
          (id): id is string =>
            typeof id === "string" && HEX_CHAIN_ID_PATTERN.test(id),
        )
      ) {
        throw new ProviderRpcError(
          PROVIDER_ERROR_CODES.invalidParams,
          "Invalid chain ID filter in wallet_getCapabilities.",
        );
      }
      filterChainIds = rawFilterChainIds;
    }

    const stored =
      this.loadJson<Record<string, Record<string, unknown>>>(CAPABILITIES_KEY);
    if (!stored || !isPlainRecord(stored)) return {};
    if (!filterChainIds || filterChainIds.length === 0) return stored;

    const filterSet = new Set(filterChainIds.map((id) => parseChainId(id)));
    const filtered: Record<string, Record<string, unknown>> = {};
    for (const [chainKey, capabilities] of Object.entries(stored)) {
      if (!HEX_CHAIN_ID_PATTERN.test(chainKey)) continue;
      if (filterSet.has(parseChainId(chainKey))) {
        filtered[chainKey] = capabilities;
      }
    }
    return filtered;
  }

  private async sendEncryptedPopupRequest(
    request: EIP1193RequestArguments,
  ): Promise<unknown> {
    await this.communicator.waitForPopupLoaded();

    const { sharedSecret, ownPublicKeyHex } = await this.ensureSessionCrypto();
    const encrypted = await encryptContent(
      {
        action: request,
        chainId: this.chain.id,
      },
      sharedSecret,
    );

    const message: RPCRequestMessage = {
      id: crypto.randomUUID(),
      sender: ownPublicKeyHex,
      content: { encrypted },
      timestamp: new Date(),
    };

    const response =
      await this.communicator.postRequestAndWaitForResponse<RPCResponseMessage>(
        message,
      );

    if (!isPlainRecord(response.content)) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.internal,
        "Invalid RPC response from wallet.",
      );
    }
    if ("failure" in response.content) {
      throw normalizeError(
        response.content.failure,
        PROVIDER_ERROR_CODES.internal,
      );
    }
    if (!("encrypted" in response.content)) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.internal,
        "Missing encrypted payload in wallet RPC response.",
      );
    }

    const decrypted = await decryptContent<DecryptedRPCResponse>(
      response.content.encrypted,
      sharedSecret,
    );

    if (!isPlainRecord(decrypted) || !isPlainRecord(decrypted.result)) {
      throw new ProviderRpcError(
        PROVIDER_ERROR_CODES.internal,
        "Malformed decrypted RPC response.",
      );
    }

    this.applyResponseMetadata(decrypted.data);

    if ("error" in decrypted.result) {
      throw normalizeError(
        decrypted.result.error,
        PROVIDER_ERROR_CODES.internal,
      );
    }

    return decrypted.result.value;
  }

  private async ensureSessionCrypto(): Promise<{
    sharedSecret: CryptoKey;
    ownPublicKeyHex: string;
  }> {
    if (!this.peerPublicKey) {
      const storedPeerKey = this.getStorageItem(PEER_PUBLIC_KEY);
      if (!storedPeerKey) {
        throw new ProviderRpcError(
          PROVIDER_ERROR_CODES.unauthorized,
          "No valid session found, call 'eth_requestAccounts' first.",
        );
      }
      try {
        this.peerPublicKey = await importKeyFromHexString(
          "public",
          storedPeerKey,
        );
      } catch {
        this.removeStorageItem(PEER_PUBLIC_KEY);
        throw new ProviderRpcError(
          PROVIDER_ERROR_CODES.unauthorized,
          "Invalid stored peer public key.",
        );
      }
    }

    if (!this.ownKeyPair) {
      this.ownKeyPair = await generateKeyPair();
      this.sharedSecret = null;
    }

    if (!this.sharedSecret) {
      this.sharedSecret = await deriveSharedSecret(
        this.ownKeyPair.privateKey,
        this.peerPublicKey,
      );
    }

    const ownPublicKeyHex = await exportKeyToHexString(
      "public",
      this.ownKeyPair.publicKey,
    );

    return {
      sharedSecret: this.sharedSecret,
      ownPublicKeyHex,
    };
  }

  private applyResponseMetadata(data?: DecryptedRPCResponse["data"]): void {
    if (!data || !isPlainRecord(data)) return;

    if (data.chains && isPlainRecord(data.chains)) {
      const chains: StoredChain[] = [];
      for (const [idStr, rpcUrl] of Object.entries(data.chains)) {
        const id = Number(idStr);
        if (Number.isSafeInteger(id) && id > 0) {
          chains.push(
            typeof rpcUrl === "string" && rpcUrl.length > 0
              ? { id, rpcUrl }
              : { id },
          );
        }
      }
      if (chains.length > 0) {
        this.storeJson(AVAILABLE_CHAINS_KEY, chains);
        this.updateChainFromAvailable(this.chain.id, chains);
      }
    }

    if (data.capabilities && isPlainRecord(data.capabilities)) {
      this.storeJson(CAPABILITIES_KEY, data.capabilities);
    }
  }

  private updateChainFromAvailable(
    chainId: number,
    providedChains?: StoredChain[],
  ): boolean {
    const chains = providedChains ?? this.loadAvailableChains();
    const matched = chains.find((entry) => entry.id === chainId);
    if (!matched) return false;
    this.setActiveChain(matched);
    return true;
  }

  private setActiveChain(nextChain: StoredChain): void {
    const changed = nextChain.id !== this.chain.id;
    this.chain = nextChain;
    this.storeJson(ACTIVE_CHAIN_KEY, nextChain);
    if (changed) {
      this.emit("chainChanged", toHexChainId(nextChain.id));
    }
  }

  private loadAccounts(): string[] {
    const parsed = this.loadJson<unknown>(ACCOUNTS_KEY);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is string =>
        typeof item === "string" && ADDRESS_PATTERN.test(item),
    );
  }

  private loadActiveChain(): StoredChain | null {
    const parsed = this.loadJson<unknown>(ACTIVE_CHAIN_KEY);
    if (!isPlainRecord(parsed)) return null;
    if (
      typeof parsed.id !== "number" ||
      !Number.isSafeInteger(parsed.id) ||
      parsed.id <= 0
    ) {
      return null;
    }
    return typeof parsed.rpcUrl === "string" && parsed.rpcUrl.length > 0
      ? { id: parsed.id, rpcUrl: parsed.rpcUrl }
      : { id: parsed.id };
  }

  private loadAvailableChains(): StoredChain[] {
    const parsed = this.loadJson<unknown>(AVAILABLE_CHAINS_KEY);
    if (!Array.isArray(parsed)) return [];
    const result: StoredChain[] = [];
    for (const item of parsed) {
      if (
        isPlainRecord(item) &&
        typeof item.id === "number" &&
        Number.isSafeInteger(item.id) &&
        item.id > 0
      ) {
        result.push(
          typeof item.rpcUrl === "string" && item.rpcUrl.length > 0
            ? { id: item.id, rpcUrl: item.rpcUrl }
            : { id: item.id },
        );
      }
    }
    return result;
  }

  private getStorageItem(key: string): string | null {
    try {
      return this.storage.getItem(`${STORAGE_PREFIX}${key}`);
    } catch {
      return null;
    }
  }

  private setStorageItem(key: string, value: string): void {
    try {
      this.storage.setItem(`${STORAGE_PREFIX}${key}`, value);
    } catch {
      // Ignore storage quota / privacy mode errors.
    }
  }

  private removeStorageItem(key: string): void {
    try {
      this.storage.removeItem(`${STORAGE_PREFIX}${key}`);
    } catch {
      // Ignore storage removal errors.
    }
  }

  private storeJson(key: string, value: unknown): void {
    this.setStorageItem(key, JSON.stringify(value));
  }

  private loadJson<T>(key: string): T | null {
    const raw = this.getStorageItem(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      this.removeStorageItem(key);
      return null;
    }
  }
}
