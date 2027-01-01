import { hexToBytes } from "@noble/hashes/utils";
import {
  DEFAULT_RELAY_JWT_TTL_SECONDS,
  decodeEnvelope,
  deriveSymKey,
  type Ed25519KeyPair,
  ENVELOPE_TYPE_0,
  ENVELOPE_TYPE_1,
  encodeEnvelopeType0,
  formatPairingUri,
  generateEd25519KeyPair,
  generateSymKey,
  generateX25519KeyPair,
  isHex,
  signRelayJwt,
  topicFromSymKey,
  type X25519KeyPair,
} from "./crypto.js";
import {
  DEFAULT_RELAY_URL,
  type EventListener,
  nextRpcId,
  RelayClient,
  type RelayMessageEvent,
  SimpleEventEmitter,
  WalletConnectRpcError,
  type WebSocketConstructor,
} from "./relay.js";
import { createDefaultStorage, type KeyValueStorage } from "./storage.js";

const STORAGE_PREFIX = "heartdapp:wc2:";
const CLIENT_SEED_KEY = `${STORAGE_PREFIX}client_ed25519_seed`;
const KEYCHAIN_KEY = `${STORAGE_PREFIX}keychain`;
const SESSIONS_KEY = `${STORAGE_PREFIX}sessions`;

const FIVE_MINUTES_SEC = 300;
const FIFTEEN_MINUTES_SEC = 900;
const ONE_DAY_SEC = 86_400;
const SEVEN_DAYS_SEC = 604_800;
const MAX_TIMEOUT_MS = 2_147_483_647;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SIGNING_SESSION_METHODS = new Set([
  "eth_sendTransaction",
  "eth_sendRawTransaction",
  "eth_sign",
  "eth_signTransaction",
  "eth_signTypedData",
  "eth_signTypedData_v3",
  "eth_signTypedData_v4",
  "personal_sign",
  "wallet_sendCalls",
]);
const CAIP2_PATTERN = /^[a-z0-9-]{3,8}:[-_a-zA-Z0-9]{1,32}$/;
const CAIP10_ADDRESS_PATTERN = /^[-.%a-zA-Z0-9]{1,128}$/;
const NAMESPACE_KEY_PATTERN = /^[a-z0-9-]{3,8}(?::[-_a-zA-Z0-9]{1,32})?$/;

export const WC_RPC_OPTS = {
  wc_sessionPropose: {
    req: { ttl: FIVE_MINUTES_SEC, prompt: true, tag: 1100 },
    res: { ttl: FIVE_MINUTES_SEC, prompt: false, tag: 1101 },
  },
  wc_sessionSettle: {
    req: { ttl: FIVE_MINUTES_SEC, prompt: false, tag: 1102 },
    res: { ttl: FIVE_MINUTES_SEC, prompt: false, tag: 1103 },
  },
  wc_sessionUpdate: {
    req: { ttl: ONE_DAY_SEC, prompt: false, tag: 1104 },
    res: { ttl: ONE_DAY_SEC, prompt: false, tag: 1105 },
  },
  wc_sessionExtend: {
    req: { ttl: ONE_DAY_SEC, prompt: false, tag: 1106 },
    res: { ttl: ONE_DAY_SEC, prompt: false, tag: 1107 },
  },
  wc_sessionRequest: {
    req: { ttl: FIFTEEN_MINUTES_SEC, prompt: true, tag: 1108 },
    res: { ttl: FIFTEEN_MINUTES_SEC, prompt: false, tag: 1109 },
  },
  wc_sessionEvent: {
    req: { ttl: FIVE_MINUTES_SEC, prompt: true, tag: 1110 },
    res: { ttl: FIVE_MINUTES_SEC, prompt: false, tag: 1111 },
  },
  wc_sessionDelete: {
    req: { ttl: ONE_DAY_SEC, prompt: false, tag: 1112 },
    res: { ttl: ONE_DAY_SEC, prompt: false, tag: 1113 },
  },
  wc_sessionPing: {
    req: { ttl: ONE_DAY_SEC, prompt: false, tag: 1114 },
    res: { ttl: ONE_DAY_SEC, prompt: false, tag: 1115 },
  },
} as const;

export const WC_SDK_ERRORS = {
  INVALID_METHOD: { code: 1001, message: "Invalid method." },
  INVALID_EVENT: { code: 1002, message: "Invalid event." },
  INVALID_UPDATE_REQUEST: { code: 1003, message: "Invalid update request." },
  INVALID_EXTEND_REQUEST: { code: 1004, message: "Invalid extend request." },
  INVALID_SESSION_SETTLE_REQUEST: {
    code: 1005,
    message: "Invalid session settle request.",
  },
  UNAUTHORIZED_UPDATE_REQUEST: {
    code: 3003,
    message: "Unauthorized update request.",
  },
  UNAUTHORIZED_EXTEND_REQUEST: {
    code: 3004,
    message: "Unauthorized extend request.",
  },
  USER_DISCONNECTED: { code: 6000, message: "User disconnected." },
  SESSION_SETTLEMENT_FAILED: {
    code: 7000,
    message: "Session settlement failed.",
  },
  WC_METHOD_UNSUPPORTED: { code: 10001, message: "Unsupported wc_ method." },
} as const;

export interface WalletConnectMetadata {
  name: string;
  description: string;
  url: string;
  icons: string[];
  redirect?: { native?: string; universal?: string };
}

export interface ProposalNamespace {
  chains?: string[];
  methods: string[];
  events: string[];
  rpcMap?: Record<number, string>;
}

export interface SessionNamespace {
  accounts: string[];
  methods: string[];
  events: string[];
  chains?: string[];
}

export type SessionNamespaces = Record<string, SessionNamespace>;

export interface SessionParticipant {
  publicKey: string;
  metadata: WalletConnectMetadata;
}

export interface SessionStruct {
  topic: string;
  relay: { protocol: string; data?: string };
  expiry: number;
  acknowledged: boolean;
  controller: string;
  namespaces: SessionNamespaces;
  requiredNamespaces: Record<string, Omit<ProposalNamespace, "rpcMap">>;
  optionalNamespaces: Record<string, Omit<ProposalNamespace, "rpcMap">>;
  pairingTopic: string;
  self: SessionParticipant;
  peer: SessionParticipant;
}

export interface ConnectOptions {
  requiredNamespaces?: Record<string, ProposalNamespace>;
  optionalNamespaces?: Record<string, ProposalNamespace>;
  pairingTopic?: string;
}

export interface RequestArguments {
  method: string;
  params?: unknown[] | Record<string, unknown>;
}

export interface UniversalProviderOptions {
  projectId: string;
  metadata: WalletConnectMetadata;
  relayUrl?: string;
  storage?: KeyValueStorage;
  WebSocket?: WebSocketConstructor;
  /** Accepted for UniversalProvider drop-in compatibility (ignored). */
  disableProviderPing?: boolean;
  /** Accepted for UniversalProvider drop-in compatibility (telemetry is never sent). */
  telemetryEnabled?: boolean;
  proposalTimeoutMs?: number;
  requestTimeoutMs?: number;
  rpcTimeoutMs?: number;
  baseReconnectDelayMs?: number;
}

export interface SignClientFacade {
  readonly core: {
    readonly storage: KeyValueStorage;
    readonly relayer: {
      readonly connected: boolean;
      restartTransport: () => Promise<void>;
    };
  };
  readonly session: {
    delete: (
      topic: string,
      reason: { code: number; message: string },
    ) => Promise<void>;
    get: (topic: string) => SessionStruct | undefined;
    getAll: () => SessionStruct[];
  };
  on: (event: string, listener: EventListener) => void;
  once: (event: string, listener: EventListener) => void;
  off: (event: string, listener: EventListener) => void;
  removeListener: (event: string, listener: EventListener) => void;
}

interface PendingProposal {
  id: number;
  pairingTopic: string;
  proposerKeyPair: X25519KeyPair;
  requiredNamespaces: Record<string, Omit<ProposalNamespace, "rpcMap">>;
  optionalNamespaces: Record<string, Omit<ProposalNamespace, "rpcMap">>;
  expiryTimestamp: number;
  sessionTopic?: string;
  responderPublicKey?: string;
  resolve: (session: SessionStruct) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingSessionRequest {
  topic: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1_000);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidCaip2(value: unknown): value is string {
  return typeof value === "string" && CAIP2_PATTERN.test(value);
}

function isValidCaip10(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = value.split(":");
  if (parts.length !== 3) return false;
  const [ns, ref, addr] = parts;
  if (!ns || !ref || !addr) return false;
  return isValidCaip2(`${ns}:${ref}`) && CAIP10_ADDRESS_PATTERN.test(addr);
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === "string" && entry.trim().length > 0)
  );
}

function sanitizeProposalNamespaces(
  input?: Record<string, ProposalNamespace>,
): Record<string, Omit<ProposalNamespace, "rpcMap">> {
  const out: Record<string, Omit<ProposalNamespace, "rpcMap">> = {};
  if (!input || !isPlainObject(input)) return out;
  for (const [key, value] of Object.entries(input)) {
    if (FORBIDDEN_KEYS.has(key) || !NAMESPACE_KEY_PATTERN.test(key)) continue;
    if (!isPlainObject(value)) continue;
    const chains = Array.isArray(value.chains)
      ? value.chains.filter((entry): entry is string => isValidCaip2(entry))
      : undefined;
    const methods = Array.isArray(value.methods)
      ? value.methods.filter((entry): entry is string =>
          isNonEmptyString(entry),
        )
      : [];
    const events = Array.isArray(value.events)
      ? value.events.filter((entry): entry is string => isNonEmptyString(entry))
      : [];
    out[key] = {
      ...(chains && chains.length > 0 ? { chains } : {}),
      methods,
      events,
    };
  }
  return out;
}

function validateApprovedNamespaces(
  raw: unknown,
  requiredNamespaces?: Record<string, Omit<ProposalNamespace, "rpcMap">>,
): SessionNamespaces {
  if (!isPlainObject(raw)) {
    throw new WalletConnectRpcError(
      WC_SDK_ERRORS.INVALID_SESSION_SETTLE_REQUEST.code,
      "Invalid namespaces: expected object",
    );
  }
  const entries = Object.entries(raw);
  if (entries.length === 0) {
    throw new WalletConnectRpcError(
      WC_SDK_ERRORS.INVALID_SESSION_SETTLE_REQUEST.code,
      "Invalid namespaces: cannot be empty",
    );
  }

  const sanitized: SessionNamespaces = {};
  for (const [key, value] of entries) {
    if (FORBIDDEN_KEYS.has(key) || !NAMESPACE_KEY_PATTERN.test(key)) {
      throw new WalletConnectRpcError(
        WC_SDK_ERRORS.INVALID_SESSION_SETTLE_REQUEST.code,
        `Invalid namespace key: ${key}`,
      );
    }
    if (!isPlainObject(value)) {
      throw new WalletConnectRpcError(
        WC_SDK_ERRORS.INVALID_SESSION_SETTLE_REQUEST.code,
        `Invalid namespace definition for ${key}`,
      );
    }
    if (
      !Array.isArray(value.accounts) ||
      !value.accounts.every((account) => isValidCaip10(account))
    ) {
      throw new WalletConnectRpcError(
        WC_SDK_ERRORS.INVALID_SESSION_SETTLE_REQUEST.code,
        `Invalid accounts for namespace ${key}`,
      );
    }
    if (!isStringArray(value.methods)) {
      throw new WalletConnectRpcError(
        WC_SDK_ERRORS.INVALID_SESSION_SETTLE_REQUEST.code,
        `Invalid methods for namespace ${key}`,
      );
    }
    if (!isStringArray(value.events)) {
      throw new WalletConnectRpcError(
        WC_SDK_ERRORS.INVALID_SESSION_SETTLE_REQUEST.code,
        `Invalid events for namespace ${key}`,
      );
    }
    const chains = Array.isArray(value.chains)
      ? value.chains.filter((entry): entry is string => isValidCaip2(entry))
      : undefined;

    sanitized[key] = {
      accounts: [...value.accounts],
      methods: [...value.methods],
      events: [...value.events],
      ...(chains && chains.length > 0 ? { chains } : {}),
    };
  }

  if (requiredNamespaces && Object.keys(requiredNamespaces).length > 0) {
    for (const [reqKey, reqNs] of Object.entries(requiredNamespaces)) {
      const approved = sanitized[reqKey];
      if (!approved) {
        throw new WalletConnectRpcError(
          WC_SDK_ERRORS.SESSION_SETTLEMENT_FAILED.code,
          `Missing required namespace: ${reqKey}`,
        );
      }
      const approvedChains = new Set(
        approved.accounts.map((acc) => {
          const [ns, ref] = acc.split(":");
          return `${ns}:${ref}`;
        }),
      );
      const requiredChains = reqKey.includes(":")
        ? [reqKey]
        : (reqNs.chains ?? []);
      for (const chain of requiredChains) {
        if (!approvedChains.has(chain)) {
          throw new WalletConnectRpcError(
            WC_SDK_ERRORS.SESSION_SETTLEMENT_FAILED.code,
            `Missing required chain ${chain} in namespace ${reqKey}`,
          );
        }
      }
      for (const method of reqNs.methods) {
        if (!approved.methods.includes(method)) {
          throw new WalletConnectRpcError(
            WC_SDK_ERRORS.SESSION_SETTLEMENT_FAILED.code,
            `Missing required method ${method} in namespace ${reqKey}`,
          );
        }
      }
      for (const event of reqNs.events) {
        if (!approved.events.includes(event)) {
          throw new WalletConnectRpcError(
            WC_SDK_ERRORS.SESSION_SETTLEMENT_FAILED.code,
            `Missing required event ${event} in namespace ${reqKey}`,
          );
        }
      }
    }
  }

  return sanitized;
}

function sanitizeMetadata(raw: unknown): WalletConnectMetadata {
  if (!isPlainObject(raw)) {
    return { name: "", description: "", url: "", icons: [] };
  }
  return {
    name: typeof raw.name === "string" ? raw.name : "",
    description: typeof raw.description === "string" ? raw.description : "",
    url: typeof raw.url === "string" ? raw.url : "",
    icons: Array.isArray(raw.icons)
      ? raw.icons.filter((icon): icon is string => typeof icon === "string")
      : [],
  };
}

function extractAddress(account: string): string {
  const parts = account.split(":");
  if (parts.length === 3 && parts[2]) return parts[2];
  return account;
}

function normalizeChainReference(
  namespace: string,
  chainValue: unknown,
): string | undefined {
  if (typeof chainValue === "number") {
    return Number.isSafeInteger(chainValue) && chainValue > 0
      ? String(chainValue)
      : undefined;
  }
  if (typeof chainValue !== "string") return undefined;
  const trimmed = chainValue.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes(":")) {
    const parts = trimmed.split(":");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return undefined;
    return normalizeChainReference(parts[0], parts[1]);
  }
  if (namespace === "eip155") {
    if (/^0x[0-9a-f]+$/i.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 16);
      return Number.isSafeInteger(parsed) && parsed > 0
        ? String(parsed)
        : undefined;
    }
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      return Number.isSafeInteger(parsed) && parsed > 0
        ? String(parsed)
        : undefined;
    }
    return undefined;
  }
  return isValidCaip2(`${namespace}:${trimmed}`) ? trimmed : undefined;
}

function deriveFirstChainFromSession(
  session: SessionStruct,
): string | undefined {
  for (const [key, ns] of Object.entries(session.namespaces)) {
    if (isValidCaip2(key)) return key;
    if (ns.chains?.[0] && isValidCaip2(ns.chains[0])) return ns.chains[0];
    const firstAccount = ns.accounts[0];
    if (firstAccount) {
      const [prefix, ref] = firstAccount.split(":");
      if (prefix && ref && isValidCaip2(`${prefix}:${ref}`)) {
        return `${prefix}:${ref}`;
      }
    }
  }
  return undefined;
}

/**
 * Minimal WalletConnect v2 Sign client and `UniversalProvider` drop-in adapter.
 * Reuses `@noble/*` crypto primitives and never contacts WalletConnect telemetry or verify endpoints.
 */
export class UniversalProvider {
  readonly isWalletConnect = true as const;
  readonly events = new SimpleEventEmitter();
  readonly client: SignClientFacade;

  private readonly clientEvents = new SimpleEventEmitter();
  private readonly metadata: WalletConnectMetadata;
  private readonly storage: KeyValueStorage;
  private readonly relay: RelayClient;
  private readonly proposalTimeoutMs: number;
  private readonly requestTimeoutMs: number;

  private readonly keychain = new Map<string, string>();
  private readonly sessions = new Map<string, SessionStruct>();
  private readonly pendingProposalsById = new Map<number, PendingProposal>();
  private readonly pendingProposalsByPairing = new Map<
    string,
    PendingProposal
  >();
  private readonly pendingProposalsBySessionTopic = new Map<
    string,
    PendingProposal
  >();
  private readonly pendingRequests = new Map<number, PendingSessionRequest>();
  private readonly expiryTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly lastUpdateIdByTopic = new Map<string, number>();

  private ed25519KeyPair!: Ed25519KeyPair;
  private readonly relaySessionSub = generateSymKey();
  private activeSession: SessionStruct | undefined;
  private defaultChain: string | undefined;

  private constructor(options: UniversalProviderOptions) {
    if (!isNonEmptyString(options.projectId)) {
      throw new Error("WalletConnect projectId is required");
    }
    this.metadata = sanitizeMetadata(options.metadata);
    this.storage = options.storage ?? createDefaultStorage();
    this.proposalTimeoutMs =
      options.proposalTimeoutMs ?? FIVE_MINUTES_SEC * 1_000;
    this.requestTimeoutMs =
      options.requestTimeoutMs ?? FIFTEEN_MINUTES_SEC * 1_000;

    this.relay = new RelayClient({
      projectId: options.projectId,
      relayUrl: options.relayUrl ?? DEFAULT_RELAY_URL,
      getAuthJwt: (aud) =>
        signRelayJwt(
          this.ed25519KeyPair,
          aud,
          this.relaySessionSub,
          DEFAULT_RELAY_JWT_TTL_SECONDS,
        ),
      WebSocket: options.WebSocket,
      rpcTimeoutMs: options.rpcTimeoutMs,
      baseReconnectDelayMs: options.baseReconnectDelayMs,
    });

    this.relay.on("message", (event) => {
      void this.handleRelayMessage(event as RelayMessageEvent);
    });

    const relayRef = this.relay;
    this.client = {
      core: {
        storage: this.storage,
        relayer: {
          get connected() {
            return relayRef.connected;
          },
          restartTransport: () => this.relay.restartTransport(),
        },
      },
      session: {
        delete: (topic, _reason) => this.deleteSessionLocally(topic, false),
        get: (topic) => this.sessions.get(topic),
        getAll: () => [...this.sessions.values()],
      },
      on: (event, listener) => {
        this.clientEvents.on(event, listener);
      },
      once: (event, listener) => {
        this.clientEvents.once(event, listener);
      },
      off: (event, listener) => {
        this.clientEvents.off(event, listener);
      },
      removeListener: (event, listener) => {
        this.clientEvents.removeListener(event, listener);
      },
    };
  }

  static async init(
    options: UniversalProviderOptions,
  ): Promise<UniversalProvider> {
    const provider = new UniversalProvider(options);
    await provider.initialize();
    return provider;
  }

  get session(): SessionStruct | undefined {
    return this.activeSession;
  }

  set session(value: SessionStruct | undefined) {
    this.activeSession = value;
  }

  on(event: string, listener: EventListener): void {
    this.events.on(event, listener);
  }

  once(event: string, listener: EventListener): void {
    this.events.once(event, listener);
  }

  off(event: string, listener: EventListener): void {
    this.events.off(event, listener);
  }

  removeListener(event: string, listener: EventListener): void {
    this.events.removeListener(event, listener);
  }

  setDefaultChain(chain: string): void {
    if (isValidCaip2(chain)) {
      this.defaultChain = chain;
    }
  }

  /**
   * Starts a WalletConnect v2 pairing, emits `display_uri`, sends `wc_sessionPropose`,
   * handles Type 0 or Type 1 wallet approval, validates `wc_sessionSettle`, and returns the session.
   */
  async connect(options: ConnectOptions): Promise<SessionStruct | undefined> {
    const requiredNamespaces = sanitizeProposalNamespaces(
      options.requiredNamespaces,
    );
    const optionalNamespaces = sanitizeProposalNamespaces(
      options.optionalNamespaces,
    );
    if (
      Object.keys(requiredNamespaces).length === 0 &&
      Object.keys(optionalNamespaces).length === 0
    ) {
      throw new Error("connect() requires at least one namespace");
    }

    let pairingTopic: string;
    let pairingSymKey: string;
    let uri: string | undefined;

    if (
      options.pairingTopic &&
      isHex(options.pairingTopic, 32) &&
      this.keychain.has(options.pairingTopic)
    ) {
      pairingTopic = options.pairingTopic;
      pairingSymKey = this.keychain.get(pairingTopic) as string;
      await this.relay.subscribe(pairingTopic);
    } else {
      pairingSymKey = generateSymKey();
      pairingTopic = topicFromSymKey(pairingSymKey);
      const pairingExpiry = nowSeconds() + FIVE_MINUTES_SEC;
      this.keychain.set(pairingTopic, pairingSymKey);
      await this.persistKeychain();
      await this.relay.subscribe(pairingTopic);
      uri = formatPairingUri({
        topic: pairingTopic,
        symKey: pairingSymKey,
        relayProtocol: "irn",
        expiryTimestamp: pairingExpiry,
      });
    }

    const proposerKeyPair = generateX25519KeyPair();
    this.keychain.set(proposerKeyPair.publicKey, proposerKeyPair.privateKey);
    await this.persistKeychain();

    const proposalId = nextRpcId();
    const expiryTimestamp = nowSeconds() + FIVE_MINUTES_SEC;

    const proposePayload = {
      id: proposalId,
      jsonrpc: "2.0" as const,
      method: "wc_sessionPropose",
      params: {
        requiredNamespaces,
        optionalNamespaces,
        relays: [{ protocol: "irn" }],
        proposer: {
          publicKey: proposerKeyPair.publicKey,
          metadata: this.metadata,
        },
        expiryTimestamp,
      },
    };

    const sessionPromise = new Promise<SessionStruct>((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        this.cleanupPendingProposal(proposalId);
        reject(new Error("Proposal expired"));
      }, this.proposalTimeoutMs);

      const pending: PendingProposal = {
        id: proposalId,
        pairingTopic,
        proposerKeyPair,
        requiredNamespaces,
        optionalNamespaces,
        expiryTimestamp,
        resolve,
        reject,
        timer,
      };
      this.pendingProposalsById.set(proposalId, pending);
      this.pendingProposalsByPairing.set(pairingTopic, pending);
    });

    try {
      const encrypted = encodeEnvelopeType0(
        pairingSymKey,
        JSON.stringify(proposePayload),
      );
      await this.relay.publish(
        pairingTopic,
        encrypted,
        WC_RPC_OPTS.wc_sessionPropose.req,
      );
    } catch (error) {
      this.cleanupPendingProposal(proposalId);
      throw error;
    }

    if (uri) {
      this.events.emit("display_uri", uri);
    }

    return sessionPromise;
  }

  /** Sends an encrypted `wc_sessionRequest` (tag 1108) over the active session and awaits its response. */
  async request<T = unknown>(
    args: RequestArguments,
    chain?: string,
  ): Promise<T> {
    const session = this.activeSession;
    if (!session) {
      throw new Error("Please call connect() before request()");
    }
    if (session.expiry * 1_000 <= Date.now()) {
      await this.handleSessionExpired(session.topic);
      throw new Error("WalletConnect session has expired");
    }

    const symKey = this.keychain.get(session.topic);
    if (!symKey) {
      throw new Error(
        `No matching key. session topic doesn't exist: ${session.topic}`,
      );
    }

    const chainId =
      chain ?? this.defaultChain ?? deriveFirstChainFromSession(session);
    if (!chainId || !isValidCaip2(chainId)) {
      throw new Error(`Invalid or missing CAIP-2 chainId: ${String(chainId)}`);
    }

    const namespacePrefix = chainId.split(":")[0] ?? "";
    const approvedNamespace =
      session.namespaces[chainId] ?? session.namespaces[namespacePrefix];
    if (
      SIGNING_SESSION_METHODS.has(args.method) &&
      approvedNamespace &&
      Array.isArray(approvedNamespace.methods) &&
      approvedNamespace.methods.length > 0 &&
      !approvedNamespace.methods.includes(args.method)
    ) {
      throw new WalletConnectRpcError(
        WC_SDK_ERRORS.INVALID_METHOD.code,
        `Method '${args.method}' is not authorized by this WalletConnect session. Reconnect your wallet to approve it.`,
      );
    }

    // Ensure this session topic is actively subscribed on the relay before publishing so the
    // wallet's encrypted response cannot be missed and hang until requestTimeoutMs.
    await this.relay.subscribe(session.topic);

    const id = nextRpcId();
    const expiryTimestamp =
      nowSeconds() + Math.ceil(this.requestTimeoutMs / 1_000);
    const requestPayload = {
      id,
      jsonrpc: "2.0" as const,
      method: "wc_sessionRequest",
      params: {
        request: {
          method: args.method,
          ...(args.params !== undefined ? { params: args.params } : {}),
          expiryTimestamp,
        },
        chainId,
      },
    };

    const encrypted = encodeEnvelopeType0(
      symKey,
      JSON.stringify(requestPayload),
    );

    const responsePromise = new Promise<T>((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error("Request expired. Please try again."));
      }, this.requestTimeoutMs);

      this.pendingRequests.set(id, {
        topic: session.topic,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
    });

    try {
      await this.relay.publish(
        session.topic,
        encrypted,
        WC_RPC_OPTS.wc_sessionRequest.req,
      );
    } catch (error) {
      const pending = this.pendingRequests.get(id);
      if (pending) {
        globalThis.clearTimeout(pending.timer);
        this.pendingRequests.delete(id);
      }
      throw error;
    }

    return responsePromise;
  }

  /** Publishes `wc_sessionDelete` (tag 1112) to the wallet, then cleans up local state and closes the socket. */
  async disconnect(): Promise<void> {
    const session = this.activeSession;
    if (session) {
      const symKey = this.keychain.get(session.topic);
      if (symKey) {
        const deletePayload = {
          id: nextRpcId(),
          jsonrpc: "2.0" as const,
          method: "wc_sessionDelete",
          params: { ...WC_SDK_ERRORS.USER_DISCONNECTED },
        };
        const encrypted = encodeEnvelopeType0(
          symKey,
          JSON.stringify(deletePayload),
        );
        try {
          await this.relay.publish(
            session.topic,
            encrypted,
            WC_RPC_OPTS.wc_sessionDelete.req,
          );
        } catch {
          // Ensure local state is still cleaned up even if publishing fails.
        }
      }
    }
    await this.cleanup();
  }

  /**
   * Performs local-only cleanup of sessions, keys, timers, and transport.
   * Safe and non-throwing even when completely offline.
   */
  async cleanup(): Promise<void> {
    for (const [id, pending] of this.pendingProposalsById) {
      globalThis.clearTimeout(pending.timer);
      this.pendingProposalsById.delete(id);
      pending.reject(new Error("WalletConnect cleanup cancelled pairing"));
    }
    this.pendingProposalsByPairing.clear();
    this.pendingProposalsBySessionTopic.clear();

    for (const [id, pending] of this.pendingRequests) {
      globalThis.clearTimeout(pending.timer);
      this.pendingRequests.delete(id);
      pending.reject(
        new WalletConnectRpcError(
          WC_SDK_ERRORS.USER_DISCONNECTED.code,
          WC_SDK_ERRORS.USER_DISCONNECTED.message,
        ),
      );
    }

    for (const timer of this.expiryTimers.values()) {
      globalThis.clearTimeout(timer);
    }
    this.expiryTimers.clear();
    this.lastUpdateIdByTopic.clear();

    const topics = [...this.sessions.keys()];
    for (const topic of topics) {
      await this.relay.unsubscribe(topic).catch(() => {});
    }

    this.sessions.clear();
    this.keychain.clear();
    this.activeSession = undefined;
    this.defaultChain = undefined;

    await Promise.all([
      this.storage.removeItem(SESSIONS_KEY).catch(() => {}),
      this.storage.removeItem(KEYCHAIN_KEY).catch(() => {}),
    ]);

    this.relay.clearTopics();
    await this.relay.disconnect().catch(() => {});
  }

  private async initialize(): Promise<void> {
    // Load or create Ed25519 relay identity seed.
    const savedSeedHex = await this.storage.getItem<string>(CLIENT_SEED_KEY);
    if (isHex(savedSeedHex, 32)) {
      this.ed25519KeyPair = generateEd25519KeyPair(hexToBytes(savedSeedHex));
    } else {
      const freshHex = generateSymKey();
      this.ed25519KeyPair = generateEd25519KeyPair(hexToBytes(freshHex));
      await this.storage.setItem(CLIENT_SEED_KEY, freshHex);
    }

    // Restore keychain.
    const savedKeychain =
      await this.storage.getItem<Record<string, string>>(KEYCHAIN_KEY);
    if (isPlainObject(savedKeychain)) {
      for (const [key, value] of Object.entries(savedKeychain)) {
        if (!FORBIDDEN_KEYS.has(key) && isHex(key, 32) && isHex(value, 32)) {
          this.keychain.set(key, value);
        }
      }
    }

    // Restore persisted sessions and evict expired or keyless sessions.
    const savedSessions =
      await this.storage.getItem<SessionStruct[]>(SESSIONS_KEY);
    let evicted = false;
    const nowMs = Date.now();

    if (Array.isArray(savedSessions)) {
      for (const session of savedSessions) {
        if (
          !isPlainObject(session) ||
          !isHex(session.topic, 32) ||
          typeof session.expiry !== "number"
        ) {
          evicted = true;
          continue;
        }
        if (
          session.expiry * 1_000 <= nowMs ||
          !this.keychain.has(session.topic)
        ) {
          this.keychain.delete(session.topic);
          if (
            isPlainObject(session.self) &&
            isHex(session.self.publicKey, 32)
          ) {
            this.keychain.delete(session.self.publicKey);
          }
          evicted = true;
          continue;
        }
        this.sessions.set(session.topic, session);
        this.scheduleSessionExpiry(session);
        this.relay.trackTopic(session.topic);
      }
    }

    if (evicted) {
      await Promise.all([this.persistSessions(), this.persistKeychain()]);
    }

    const firstValid = this.sessions.values().next().value;
    if (firstValid) {
      this.activeSession = firstValid;
      this.defaultChain = deriveFirstChainFromSession(firstValid);
      // Connect and subscribe in background so offline reload stays instant and non-throwing.
      void this.relay.connect().catch(() => {});
    }
  }

  private scheduleSessionExpiry(session: SessionStruct): void {
    const existing = this.expiryTimers.get(session.topic);
    if (existing) globalThis.clearTimeout(existing);

    const remainingMs = session.expiry * 1_000 - Date.now();
    if (remainingMs <= 0) {
      const immediate = globalThis.setTimeout(() => {
        void this.handleSessionExpired(session.topic);
      }, 0);
      this.expiryTimers.set(session.topic, immediate);
      return;
    }

    const waitMs = Math.min(remainingMs, MAX_TIMEOUT_MS);
    const timer = globalThis.setTimeout(() => {
      const current = this.sessions.get(session.topic);
      if (!current) return;
      if (current.expiry * 1_000 <= Date.now()) {
        void this.handleSessionExpired(session.topic);
      } else {
        this.scheduleSessionExpiry(current);
      }
    }, waitMs);
    this.expiryTimers.set(session.topic, timer);
  }

  private async handleSessionExpired(topic: string): Promise<void> {
    if (!this.sessions.has(topic)) return;
    await this.deleteSessionLocally(topic, false);
    this.clientEvents.emit("session_expire", { topic });
  }

  private async deleteSessionLocally(
    topic: string,
    emitDeleteEvent: boolean,
    rpcId = 0,
  ): Promise<void> {
    const timer = this.expiryTimers.get(topic);
    if (timer) {
      globalThis.clearTimeout(timer);
      this.expiryTimers.delete(topic);
    }
    this.lastUpdateIdByTopic.delete(topic);

    for (const [id, pending] of this.pendingRequests) {
      if (pending.topic === topic) {
        globalThis.clearTimeout(pending.timer);
        this.pendingRequests.delete(id);
        pending.reject(
          new WalletConnectRpcError(
            WC_SDK_ERRORS.USER_DISCONNECTED.code,
            WC_SDK_ERRORS.USER_DISCONNECTED.message,
          ),
        );
      }
    }

    const session = this.sessions.get(topic);
    this.sessions.delete(topic);
    this.keychain.delete(topic);
    if (session?.self.publicKey) {
      this.keychain.delete(session.self.publicKey);
    }

    if (this.activeSession?.topic === topic) {
      this.activeSession = undefined;
      this.defaultChain = undefined;
    }

    await this.relay.unsubscribe(topic).catch(() => {});
    await Promise.all([
      this.persistSessions().catch(() => {}),
      this.persistKeychain().catch(() => {}),
    ]);

    if (emitDeleteEvent) {
      this.clientEvents.emit("session_delete", { id: rpcId, topic });
      this.events.emit("session_delete", { id: rpcId, topic });
    }
  }

  private cleanupPendingProposal(proposalId: number): void {
    const pending = this.pendingProposalsById.get(proposalId);
    if (!pending) return;
    globalThis.clearTimeout(pending.timer);
    this.pendingProposalsById.delete(proposalId);
    this.pendingProposalsByPairing.delete(pending.pairingTopic);
    if (pending.sessionTopic) {
      this.pendingProposalsBySessionTopic.delete(pending.sessionTopic);
      this.keychain.delete(pending.sessionTopic);
      void this.relay.unsubscribe(pending.sessionTopic).catch(() => {});
    }
    this.keychain.delete(pending.pairingTopic);
    this.keychain.delete(pending.proposerKeyPair.publicKey);
    void this.relay.unsubscribe(pending.pairingTopic).catch(() => {});
    void this.persistKeychain().catch(() => {});
  }

  private async handleRelayMessage(event: RelayMessageEvent): Promise<void> {
    const { topic, message } = event;
    const pendingPairing = this.pendingProposalsByPairing.get(topic);

    let decodedPayload: string;
    try {
      const decoded = await decodeEnvelope(message, (header) => {
        if (header.type === ENVELOPE_TYPE_0) {
          return this.keychain.get(topic);
        }
        if (header.type === ENVELOPE_TYPE_1 && pendingPairing) {
          return deriveSymKey(
            pendingPairing.proposerKeyPair.privateKey,
            header.senderPublicKey,
          );
        }
        return undefined;
      });
      decodedPayload = decoded.payload;
    } catch {
      // Silently ignore tampered, undecryptable, or unsupported envelopes.
      return;
    }

    let rpc: unknown;
    try {
      rpc = JSON.parse(decodedPayload);
    } catch {
      return;
    }
    if (!isPlainObject(rpc) || rpc.jsonrpc !== "2.0") return;

    const id = typeof rpc.id === "number" ? rpc.id : undefined;
    if (id === undefined) return;

    // JSON-RPC Response (to wc_sessionPropose or wc_sessionRequest).
    if ("result" in rpc || "error" in rpc) {
      if (this.pendingProposalsById.has(id)) {
        await this.handleProposeResponse(topic, id, rpc);
        return;
      }
      if (this.pendingRequests.has(id)) {
        this.handleSessionRequestResponse(topic, id, rpc);
      }
      return;
    }

    // JSON-RPC Request from wallet.
    if (typeof rpc.method !== "string") return;
    await this.handleIncomingRequest(topic, id, rpc.method, rpc.params);
  }

  private async handleProposeResponse(
    topic: string,
    id: number,
    rpc: Record<string, unknown>,
  ): Promise<void> {
    const pending = this.pendingProposalsById.get(id);
    if (!pending || pending.pairingTopic !== topic) return;

    if ("error" in rpc && isPlainObject(rpc.error)) {
      const code = typeof rpc.error.code === "number" ? rpc.error.code : 5000;
      const message =
        typeof rpc.error.message === "string"
          ? rpc.error.message
          : "User rejected.";
      this.cleanupPendingProposal(id);
      pending.reject(new WalletConnectRpcError(code, message, rpc.error.data));
      return;
    }

    const result = rpc.result;
    if (
      !isPlainObject(result) ||
      !isHex(result.responderPublicKey, 32) ||
      !isPlainObject(result.relay) ||
      !isNonEmptyString(result.relay.protocol)
    ) {
      this.cleanupPendingProposal(id);
      pending.reject(
        new WalletConnectRpcError(
          WC_SDK_ERRORS.SESSION_SETTLEMENT_FAILED.code,
          "Invalid session proposal response",
        ),
      );
      return;
    }

    try {
      const sessionSymKey = deriveSymKey(
        pending.proposerKeyPair.privateKey,
        result.responderPublicKey,
      );
      const sessionTopic = topicFromSymKey(sessionSymKey);
      this.keychain.set(sessionTopic, sessionSymKey);
      await this.persistKeychain();

      pending.sessionTopic = sessionTopic;
      pending.responderPublicKey = result.responderPublicKey;
      this.pendingProposalsBySessionTopic.set(sessionTopic, pending);

      await this.relay.subscribe(sessionTopic);
    } catch (error) {
      this.cleanupPendingProposal(id);
      pending.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private handleSessionRequestResponse(
    topic: string,
    id: number,
    rpc: Record<string, unknown>,
  ): void {
    const pending = this.pendingRequests.get(id);
    if (!pending || pending.topic !== topic) return;

    globalThis.clearTimeout(pending.timer);
    this.pendingRequests.delete(id);

    if ("error" in rpc && isPlainObject(rpc.error)) {
      const code = typeof rpc.error.code === "number" ? rpc.error.code : -32000;
      const message =
        typeof rpc.error.message === "string"
          ? rpc.error.message
          : "Wallet request failed";
      pending.reject(new WalletConnectRpcError(code, message, rpc.error.data));
      return;
    }

    pending.resolve(rpc.result);
  }

  private async handleIncomingRequest(
    topic: string,
    id: number,
    method: string,
    params: unknown,
  ): Promise<void> {
    switch (method) {
      case "wc_sessionSettle":
        await this.handleSessionSettle(topic, id, params);
        return;
      case "wc_sessionUpdate":
        await this.handleSessionUpdate(topic, id, params);
        return;
      case "wc_sessionExtend":
        await this.handleSessionExtend(topic, id);
        return;
      case "wc_sessionEvent":
        await this.handleSessionEvent(topic, id, params);
        return;
      case "wc_sessionDelete":
        await this.handleSessionDelete(topic, id);
        return;
      case "wc_sessionPing":
        await this.handleSessionPing(topic, id);
        return;
      default:
        await this.publishRpcError(
          topic,
          id,
          WC_SDK_ERRORS.WC_METHOD_UNSUPPORTED,
          { ttl: FIVE_MINUTES_SEC, prompt: false, tag: 0 },
        );
    }
  }

  private async handleSessionSettle(
    topic: string,
    id: number,
    params: unknown,
  ): Promise<void> {
    const pending = this.pendingProposalsBySessionTopic.get(topic);
    if (!pending) return;

    try {
      if (!isPlainObject(params)) {
        throw new WalletConnectRpcError(
          WC_SDK_ERRORS.INVALID_SESSION_SETTLE_REQUEST.code,
          "Missing wc_sessionSettle params",
        );
      }

      const relay = params.relay;
      if (!isPlainObject(relay) || !isNonEmptyString(relay.protocol)) {
        throw new WalletConnectRpcError(
          WC_SDK_ERRORS.INVALID_SESSION_SETTLE_REQUEST.code,
          "Invalid relay protocol in wc_sessionSettle",
        );
      }

      const controller = params.controller;
      if (
        !isPlainObject(controller) ||
        !isHex(controller.publicKey, 32) ||
        (pending.responderPublicKey &&
          controller.publicKey.toLowerCase() !==
            pending.responderPublicKey.toLowerCase())
      ) {
        throw new WalletConnectRpcError(
          WC_SDK_ERRORS.INVALID_SESSION_SETTLE_REQUEST.code,
          "Invalid controller publicKey in wc_sessionSettle",
        );
      }

      const expiry = params.expiry;
      if (
        typeof expiry !== "number" ||
        !Number.isSafeInteger(expiry) ||
        expiry * 1_000 <= Date.now()
      ) {
        throw new WalletConnectRpcError(
          WC_SDK_ERRORS.INVALID_SESSION_SETTLE_REQUEST.code,
          "Expired or invalid expiry in wc_sessionSettle",
        );
      }

      const namespaces = validateApprovedNamespaces(
        params.namespaces,
        pending.requiredNamespaces,
      );

      const session: SessionStruct = {
        topic,
        relay: {
          protocol: relay.protocol,
          ...(typeof relay.data === "string" ? { data: relay.data } : {}),
        },
        expiry,
        acknowledged: true,
        controller: controller.publicKey,
        namespaces,
        requiredNamespaces: pending.requiredNamespaces,
        optionalNamespaces: pending.optionalNamespaces,
        pairingTopic: pending.pairingTopic,
        self: {
          publicKey: pending.proposerKeyPair.publicKey,
          metadata: this.metadata,
        },
        peer: {
          publicKey: controller.publicKey,
          metadata: sanitizeMetadata(controller.metadata),
        },
      };

      // Clear pending proposal tracking without removing session keys!
      globalThis.clearTimeout(pending.timer);
      this.pendingProposalsById.delete(pending.id);
      this.pendingProposalsByPairing.delete(pending.pairingTopic);
      this.pendingProposalsBySessionTopic.delete(topic);
      this.keychain.delete(pending.pairingTopic);
      void this.relay.unsubscribe(pending.pairingTopic).catch(() => {});

      this.sessions.set(topic, session);
      this.activeSession = session;
      this.defaultChain = deriveFirstChainFromSession(session);
      this.scheduleSessionExpiry(session);

      await Promise.all([this.persistSessions(), this.persistKeychain()]);
      await this.publishRpcResult(
        topic,
        id,
        true,
        WC_RPC_OPTS.wc_sessionSettle.res,
      );

      this.clientEvents.emit("session_connect", { session });
      this.events.emit("connect", { session });
      pending.resolve(session);
    } catch (error) {
      const rpcError =
        error instanceof WalletConnectRpcError
          ? { code: error.code, message: error.message }
          : WC_SDK_ERRORS.INVALID_SESSION_SETTLE_REQUEST;
      await this.publishRpcError(
        topic,
        id,
        rpcError,
        WC_RPC_OPTS.wc_sessionSettle.res,
      );
      this.cleanupPendingProposal(pending.id);
      pending.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private async handleSessionUpdate(
    topic: string,
    id: number,
    params: unknown,
  ): Promise<void> {
    const session = this.sessions.get(topic);
    if (!session) return;

    try {
      const lastId = this.lastUpdateIdByTopic.get(topic);
      if (lastId !== undefined && id < lastId) {
        throw new WalletConnectRpcError(
          WC_SDK_ERRORS.INVALID_UPDATE_REQUEST.code,
          WC_SDK_ERRORS.INVALID_UPDATE_REQUEST.message,
        );
      }
      if (session.peer.publicKey !== session.controller) {
        throw new WalletConnectRpcError(
          WC_SDK_ERRORS.UNAUTHORIZED_UPDATE_REQUEST.code,
          WC_SDK_ERRORS.UNAUTHORIZED_UPDATE_REQUEST.message,
        );
      }
      if (!isPlainObject(params)) {
        throw new WalletConnectRpcError(
          WC_SDK_ERRORS.INVALID_UPDATE_REQUEST.code,
          WC_SDK_ERRORS.INVALID_UPDATE_REQUEST.message,
        );
      }

      const namespaces = validateApprovedNamespaces(
        params.namespaces,
        session.requiredNamespaces,
      );
      this.lastUpdateIdByTopic.set(topic, id);

      const updated: SessionStruct = { ...session, namespaces };
      this.sessions.set(topic, updated);
      if (this.activeSession?.topic === topic) {
        this.activeSession = updated;
      }
      await this.persistSessions();

      await this.publishRpcResult(
        topic,
        id,
        true,
        WC_RPC_OPTS.wc_sessionUpdate.res,
      );

      const payload = { id, topic, params: { namespaces } };
      this.clientEvents.emit("session_update", payload);
      if (this.activeSession?.topic === topic) {
        this.events.emit("session_update", payload);
      }
    } catch (error) {
      const rpcError =
        error instanceof WalletConnectRpcError
          ? { code: error.code, message: error.message }
          : WC_SDK_ERRORS.INVALID_UPDATE_REQUEST;
      await this.publishRpcError(
        topic,
        id,
        rpcError,
        WC_RPC_OPTS.wc_sessionUpdate.res,
      );
    }
  }

  private async handleSessionExtend(topic: string, id: number): Promise<void> {
    const session = this.sessions.get(topic);
    if (!session) return;

    if (session.peer.publicKey !== session.controller) {
      await this.publishRpcError(
        topic,
        id,
        WC_SDK_ERRORS.UNAUTHORIZED_EXTEND_REQUEST,
        WC_RPC_OPTS.wc_sessionExtend.res,
      );
      return;
    }

    const updated: SessionStruct = {
      ...session,
      expiry: nowSeconds() + SEVEN_DAYS_SEC,
    };
    this.sessions.set(topic, updated);
    if (this.activeSession?.topic === topic) {
      this.activeSession = updated;
    }
    this.scheduleSessionExpiry(updated);
    await this.persistSessions();

    await this.publishRpcResult(
      topic,
      id,
      true,
      WC_RPC_OPTS.wc_sessionExtend.res,
    );

    const payload = { id, topic };
    this.clientEvents.emit("session_extend", payload);
    if (this.activeSession?.topic === topic) {
      this.events.emit("session_extend", payload);
    }
  }

  private async handleSessionEvent(
    topic: string,
    id: number,
    params: unknown,
  ): Promise<void> {
    const session = this.sessions.get(topic);
    if (!session) return;

    if (
      !isPlainObject(params) ||
      !isPlainObject(params.event) ||
      !isNonEmptyString(params.event.name) ||
      !isValidCaip2(params.chainId)
    ) {
      await this.publishRpcError(
        topic,
        id,
        WC_SDK_ERRORS.INVALID_EVENT,
        WC_RPC_OPTS.wc_sessionEvent.res,
      );
      return;
    }

    if (session.peer.publicKey !== session.controller) {
      await this.publishRpcError(
        topic,
        id,
        WC_SDK_ERRORS.INVALID_EVENT,
        WC_RPC_OPTS.wc_sessionEvent.res,
      );
      return;
    }

    const eventName = params.event.name;
    const eventData = params.event.data;
    const chainId = params.chainId;

    await this.publishRpcResult(
      topic,
      id,
      true,
      WC_RPC_OPTS.wc_sessionEvent.res,
    );

    const eventPayload = {
      id,
      topic,
      params: {
        event: { name: eventName, data: eventData },
        chainId,
      },
    };
    this.clientEvents.emit("session_event", eventPayload);

    if (this.activeSession?.topic !== topic) return;

    if (eventName === "accountsChanged") {
      if (Array.isArray(eventData)) {
        const addresses = eventData
          .filter((entry): entry is string => typeof entry === "string")
          .map(extractAddress);
        this.events.emit("accountsChanged", addresses);
      }
    } else if (eventName === "chainChanged") {
      const namespace = chainId.split(":")[0] ?? "eip155";
      const ref =
        eventData !== undefined
          ? normalizeChainReference(namespace, eventData)
          : normalizeChainReference(namespace, chainId);
      if (ref) {
        this.defaultChain = `${namespace}:${ref}`;
        this.events.emit("chainChanged", ref);
      }
    } else {
      this.events.emit(eventName, eventData);
    }

    this.events.emit("session_event", eventPayload);
  }

  private async handleSessionDelete(topic: string, id: number): Promise<void> {
    if (!this.sessions.has(topic)) return;
    await this.publishRpcResult(
      topic,
      id,
      true,
      WC_RPC_OPTS.wc_sessionDelete.res,
    );
    await this.deleteSessionLocally(topic, true, id);
  }

  private async handleSessionPing(topic: string, id: number): Promise<void> {
    if (!this.sessions.has(topic)) return;
    await this.publishRpcResult(
      topic,
      id,
      true,
      WC_RPC_OPTS.wc_sessionPing.res,
    );
    const payload = { id, topic };
    this.clientEvents.emit("session_ping", payload);
    if (this.activeSession?.topic === topic) {
      this.events.emit("session_ping", payload);
    }
  }

  private async publishRpcResult(
    topic: string,
    id: number,
    result: unknown,
    opts: { ttl: number; prompt: boolean; tag: number },
  ): Promise<void> {
    const symKey = this.keychain.get(topic);
    if (!symKey) return;
    const encrypted = encodeEnvelopeType0(
      symKey,
      JSON.stringify({ id, jsonrpc: "2.0", result }),
    );
    await this.relay.publish(topic, encrypted, opts).catch(() => {});
  }

  private async publishRpcError(
    topic: string,
    id: number,
    error: { code: number; message: string },
    opts: { ttl: number; prompt: boolean; tag: number },
  ): Promise<void> {
    const symKey = this.keychain.get(topic);
    if (!symKey) return;
    const encrypted = encodeEnvelopeType0(
      symKey,
      JSON.stringify({ id, jsonrpc: "2.0", error }),
    );
    await this.relay.publish(topic, encrypted, opts).catch(() => {});
  }

  private async persistKeychain(): Promise<void> {
    const record: Record<string, string> = {};
    for (const [key, value] of this.keychain) {
      record[key] = value;
    }
    await this.storage.setItem(KEYCHAIN_KEY, record);
  }

  private async persistSessions(): Promise<void> {
    await this.storage.setItem(SESSIONS_KEY, [...this.sessions.values()]);
  }
}

export default UniversalProvider;
