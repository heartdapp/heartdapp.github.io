import { hashMessage } from "./crypto.js";

export const DEFAULT_RELAY_URL = "wss://relay.walletconnect.org";
const DEFAULT_RPC_TIMEOUT_MS = 15_000;
const DEFAULT_BASE_RECONNECT_DELAY_MS = 500;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 30_000;
const MAX_DEDUP_ENTRIES = 2_000;
const MAX_INCOMING_MESSAGE_CHARS = 1_048_576;

const BLOCKED_TELEMETRY_HOSTS = new Set([
  "pulse.walletconnect.org",
  "verify.walletconnect.org",
  "verify.walletconnect.com",
  "echo.walletconnect.com",
]);

export type EventListener = (...args: unknown[]) => void;

/** Lightweight, zero-dependency event emitter compatible with browsers and Node. */
export class SimpleEventEmitter {
  private readonly listeners = new Map<string, Set<EventListener>>();
  private maxListeners = 10;

  setMaxListeners(n: number): this {
    this.maxListeners = n;
    return this;
  }

  getMaxListeners(): number {
    return this.maxListeners;
  }

  on(event: string, listener: EventListener): this {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return this;
  }

  once(event: string, listener: EventListener): this {
    const wrapped: EventListener = (...args) => {
      this.off(event, wrapped);
      listener(...args);
    };
    return this.on(event, wrapped);
  }

  off(event: string, listener: EventListener): this {
    const set = this.listeners.get(event);
    if (set) {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(event);
    }
    return this;
  }

  removeListener(event: string, listener: EventListener): this {
    return this.off(event, listener);
  }

  removeAllListeners(event?: string): this {
    if (event === undefined) {
      this.listeners.clear();
    } else {
      this.listeners.delete(event);
    }
    return this;
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }

  emit(event: string, ...args: unknown[]): boolean {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return false;
    for (const listener of [...set]) {
      listener(...args);
    }
    return true;
  }
}

export class WalletConnectRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "WalletConnectRpcError";
    this.code = code;
    if (data !== undefined) {
      this.data = data;
    }
  }
}

export interface WebSocketMessageEventLike {
  data: unknown;
}

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: WebSocketMessageEventLike) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type WebSocketConstructor = new (url: string) => WebSocketLike;

export interface PublishOptions {
  ttl: number;
  tag?: number;
  prompt?: boolean;
}

export interface RelayMessageEvent {
  topic: string;
  message: string;
  publishedAt: number;
  tag?: number;
  subscriptionId: string;
}

export interface RelayClientOptions {
  projectId: string;
  relayUrl?: string;
  getAuthJwt: (aud: string) => string | Promise<string>;
  WebSocket?: WebSocketConstructor;
  rpcTimeoutMs?: number;
  baseReconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const WS_OPEN = 1;

let lastRpcId = 0;

/** Generates a unique, monotonically increasing WalletConnect JSON-RPC ID. */
export function nextRpcId(): number {
  const candidate = Date.now() * 1_000 + Math.floor(Math.random() * 1_000);
  lastRpcId = candidate > lastRpcId ? candidate : lastRpcId + 1;
  return lastRpcId;
}

/**
 * Validates that a WalletConnect relay URL uses `wss://`, has no embedded credentials,
 * and does not point to blocked telemetry/verify endpoints.
 */
export function validateRelayUrl(rawUrl: string): {
  baseUrl: URL;
  aud: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid WalletConnect relay URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "wss:") {
    throw new Error(
      `WalletConnect relay URL must use wss:// protocol, received: ${parsed.protocol}`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error("WalletConnect relay URL must not contain credentials");
  }
  if (BLOCKED_TELEMETRY_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `Refusing to connect to blocked WalletConnect endpoint: ${parsed.hostname}`,
    );
  }
  const cleanPath =
    parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
  const aud = `${parsed.origin}${cleanPath}`;
  const baseUrl = new URL(`${aud}/`);
  return { baseUrl, aud };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Native WebSocket JSON-RPC 2.0 WalletConnect v2 IRN Relay client.
 * Handles `irn_subscribe`, `irn_unsubscribe`, `irn_publish`, `irn_subscription` acks,
 * message deduplication, and exponential-backoff reconnection with topic resubscription.
 */
export class RelayClient {
  readonly events = new SimpleEventEmitter();

  private readonly projectId: string;
  private readonly baseUrl: URL;
  private readonly aud: string;
  private readonly getAuthJwt: (aud: string) => string | Promise<string>;
  private readonly WebSocketImpl: WebSocketConstructor | undefined;
  private readonly rpcTimeoutMs: number;
  private readonly baseReconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;

  private ws: WebSocketLike | undefined;
  private connectPromise: Promise<void> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectAttempt = 0;
  private explicitlyClosed = false;

  /** Map of active topic -> current relay subscription ID (undefined while pending resubscribe). */
  private readonly activeTopics = new Map<string, string | undefined>();
  private readonly pendingRpcs = new Map<number | string, PendingRpc>();
  private readonly seenMessages = new Set<string>();

  constructor(options: RelayClientOptions) {
    if (!options.projectId || typeof options.projectId !== "string") {
      throw new Error("WalletConnect projectId must be a non-empty string");
    }
    const { baseUrl, aud } = validateRelayUrl(
      options.relayUrl ?? DEFAULT_RELAY_URL,
    );
    this.projectId = options.projectId;
    this.baseUrl = baseUrl;
    this.aud = aud;
    this.getAuthJwt = options.getAuthJwt;
    this.WebSocketImpl = options.WebSocket;
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    this.baseReconnectDelayMs =
      options.baseReconnectDelayMs ?? DEFAULT_BASE_RECONNECT_DELAY_MS;
    this.maxReconnectDelayMs =
      options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS;
  }

  get connected(): boolean {
    return this.ws?.readyState === WS_OPEN;
  }

  get relayUrl(): string {
    return this.aud;
  }

  on(event: string, listener: EventListener): this {
    this.events.on(event, listener);
    return this;
  }

  once(event: string, listener: EventListener): this {
    this.events.once(event, listener);
    return this;
  }

  off(event: string, listener: EventListener): this {
    this.events.off(event, listener);
    return this;
  }

  removeListener(event: string, listener: EventListener): this {
    this.events.removeListener(event, listener);
    return this;
  }

  /** Registers a topic to be subscribed automatically once the relay connects or reconnects. */
  trackTopic(topic: string): void {
    if (!this.activeTopics.has(topic)) {
      this.activeTopics.set(topic, undefined);
    }
  }

  /** Opens the WebSocket connection to the relay and resubscribes tracked topics. */
  async connect(): Promise<void> {
    if (this.connected) return;
    if (this.connectPromise) return this.connectPromise;

    this.explicitlyClosed = false;
    this.clearReconnectTimer();

    const promise = this.openSocket().finally(() => {
      if (this.connectPromise === promise) {
        this.connectPromise = undefined;
      }
    });
    this.connectPromise = promise;
    return promise;
  }

  /** Cleanly closes the WebSocket connection and cancels reconnect attempts. */
  async disconnect(): Promise<void> {
    this.explicitlyClosed = true;
    this.clearReconnectTimer();
    this.reconnectAttempt = 0;
    this.rejectAllPending(new Error("Relay disconnected"));
    this.closeCurrentSocket();
  }

  /** Closes the current transport and reconnects, resubscribing all active topics. */
  async restartTransport(): Promise<void> {
    this.clearReconnectTimer();
    this.reconnectAttempt = 0;
    this.rejectAllPending(new Error("Relay transport restarting"));
    this.closeCurrentSocket();
    for (const topic of this.activeTopics.keys()) {
      this.activeTopics.set(topic, undefined);
    }
    this.explicitlyClosed = false;
    await this.connect();
  }

  /** Subscribes to a topic on the relay (`irn_subscribe`). */
  async subscribe(topic: string): Promise<string> {
    const existingId = this.activeTopics.get(topic);
    if (this.connected && typeof existingId === "string") {
      return existingId;
    }

    await this.connect();

    const afterConnectId = this.activeTopics.get(topic);
    if (typeof afterConnectId === "string") {
      return afterConnectId;
    }

    this.activeTopics.set(topic, undefined);
    try {
      const subId = await this.sendRpc<string>("irn_subscribe", { topic });
      if (typeof subId !== "string" || !subId) {
        throw new Error("Relay returned invalid subscription ID");
      }
      if (this.activeTopics.has(topic)) {
        this.activeTopics.set(topic, subId);
      }
      return subId;
    } catch (error) {
      this.activeTopics.delete(topic);
      throw error;
    }
  }

  /** Unsubscribes from a topic on the relay (`irn_unsubscribe`). Safe to call offline. */
  async unsubscribe(topic: string, id?: string): Promise<void> {
    const subId = id ?? this.activeTopics.get(topic);
    this.activeTopics.delete(topic);
    this.clearSeenForTopic(topic);

    if (!this.connected || !subId) return;
    await this.sendRpc("irn_unsubscribe", { id: subId, topic }).catch(() => {});
  }

  /** Publishes an encrypted envelope to a topic (`irn_publish`). */
  async publish(
    topic: string,
    message: string,
    opts: PublishOptions,
  ): Promise<void> {
    await this.connect();
    this.markMessageSeen(topic, message);

    const params: Record<string, unknown> = {
      topic,
      message,
      ttl: opts.ttl,
    };
    if (opts.prompt !== undefined) params.prompt = opts.prompt;
    if (opts.tag !== undefined) params.tag = opts.tag;

    await this.sendRpc("irn_publish", params);
  }

  /** Clears all locally tracked topics without sending RPCs (used by offline cleanup). */
  clearTopics(): void {
    this.activeTopics.clear();
    this.seenMessages.clear();
  }

  private resolveWebSocketCtor(): WebSocketConstructor {
    const ctor =
      this.WebSocketImpl ??
      (globalThis.WebSocket as unknown as WebSocketConstructor | undefined);
    if (!ctor) {
      throw new Error("WebSocket implementation is not available");
    }
    return ctor;
  }

  private async openSocket(): Promise<void> {
    const jwt = await this.getAuthJwt(this.aud);
    const url = new URL(this.baseUrl.toString());
    url.searchParams.set("auth", jwt);
    url.searchParams.set("projectId", this.projectId);

    const WebSocketCtor = this.resolveWebSocketCtor();
    this.closeCurrentSocket();

    const ws = new WebSocketCtor(url.toString());
    this.ws = ws;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = globalThis.setTimeout(() => {
        if (settled) return;
        settled = true;
        this.detachSocketHandlers(ws);
        try {
          ws.close();
        } catch {
          // Ignore close failures on timed-out socket.
        }
        if (this.ws === ws) this.ws = undefined;
        reject(new Error(`Timed out connecting to relay ${this.aud}`));
      }, this.rpcTimeoutMs);

      ws.onopen = () => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(timer);
        if (this.explicitlyClosed || this.ws !== ws) {
          this.detachSocketHandlers(ws);
          try {
            ws.close();
          } catch {
            // Ignore close errors.
          }
          reject(new Error("Relay connection cancelled"));
          return;
        }
        this.reconnectAttempt = 0;
        resolve();
      };

      ws.onerror = () => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(timer);
        this.detachSocketHandlers(ws);
        if (this.ws === ws) this.ws = undefined;
        reject(new Error(`WebSocket error connecting to relay ${this.aud}`));
      };

      ws.onclose = () => {
        if (!settled) {
          settled = true;
          globalThis.clearTimeout(timer);
          this.detachSocketHandlers(ws);
          if (this.ws === ws) this.ws = undefined;
          reject(new Error(`WebSocket closed before opening to ${this.aud}`));
          return;
        }
        this.handleSocketClose(ws);
      };

      ws.onmessage = (event) => {
        this.handleSocketMessage(ws, event);
      };
    });

    // Attach steady-state error listener after open.
    ws.onerror = () => {
      this.events.emit("error", new Error("Relay WebSocket transport error"));
    };

    await this.resubscribeActiveTopics();
    if (!this.explicitlyClosed && this.ws === ws && this.connected) {
      this.events.emit("connect");
    }
  }

  private async resubscribeActiveTopics(): Promise<void> {
    const topics = [...this.activeTopics.keys()];
    if (topics.length === 0) return;

    for (const topic of topics) {
      this.activeTopics.set(topic, undefined);
    }

    await Promise.all(
      topics.map(async (topic) => {
        if (!this.activeTopics.has(topic) || !this.connected) return;
        try {
          const subId = await this.sendRpc<string>("irn_subscribe", { topic });
          if (typeof subId === "string" && this.activeTopics.has(topic)) {
            this.activeTopics.set(topic, subId);
          }
        } catch {
          // Will be retried on next reconnect if transport fails.
        }
      }),
    );
  }

  private handleSocketClose(ws: WebSocketLike): void {
    if (this.ws !== ws) return;
    this.detachSocketHandlers(ws);
    this.ws = undefined;
    for (const topic of this.activeTopics.keys()) {
      this.activeTopics.set(topic, undefined);
    }
    this.rejectAllPending(new Error("Relay connection closed"));
    this.events.emit("disconnect");

    if (!this.explicitlyClosed && this.activeTopics.size > 0) {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.explicitlyClosed) return;
    const delay = Math.min(
      this.baseReconnectDelayMs * 2 ** this.reconnectAttempt,
      this.maxReconnectDelayMs,
    );
    this.reconnectAttempt += 1;

    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.explicitlyClosed || this.activeTopics.size === 0) return;
      void this.connect().catch(() => {
        if (!this.explicitlyClosed && this.activeTopics.size > 0) {
          this.scheduleReconnect();
        }
      });
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private closeCurrentSocket(): void {
    const ws = this.ws;
    this.ws = undefined;
    if (!ws) return;
    this.detachSocketHandlers(ws);
    try {
      ws.close(1000, "client disconnect");
    } catch {
      // Ignore errors closing an already-closed socket.
    }
  }

  private detachSocketHandlers(ws: WebSocketLike): void {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
  }

  private sendRpc<T = unknown>(
    method: string,
    params: Record<string, unknown>,
  ): Promise<T> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WS_OPEN) {
      return Promise.reject(new Error("Relay WebSocket is not connected"));
    }

    const id = nextRpcId();
    const payload = JSON.stringify({
      id,
      jsonrpc: "2.0",
      method,
      params,
    });

    return new Promise<T>((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        this.pendingRpcs.delete(id);
        reject(new Error(`Relay RPC '${method}' timed out`));
      }, this.rpcTimeoutMs);

      this.pendingRpcs.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      try {
        ws.send(payload);
      } catch (error) {
        globalThis.clearTimeout(timer);
        this.pendingRpcs.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private handleSocketMessage(
    ws: WebSocketLike,
    event: WebSocketMessageEventLike,
  ): void {
    if (this.ws !== ws) return;
    if (typeof event.data !== "string") return;
    if (event.data.length > MAX_INCOMING_MESSAGE_CHARS) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!isPlainRecord(parsed)) return;

    // JSON-RPC 2.0 Response to one of our outgoing relay calls.
    if (
      (typeof parsed.id === "number" || typeof parsed.id === "string") &&
      ("result" in parsed || "error" in parsed) &&
      !("method" in parsed)
    ) {
      const pending = this.pendingRpcs.get(parsed.id);
      if (!pending) return;
      this.pendingRpcs.delete(parsed.id);
      globalThis.clearTimeout(pending.timer);

      if ("error" in parsed && isPlainRecord(parsed.error)) {
        const code =
          typeof parsed.error.code === "number" ? parsed.error.code : -32000;
        const message =
          typeof parsed.error.message === "string"
            ? parsed.error.message
            : "Relay RPC error";
        pending.reject(
          new WalletConnectRpcError(code, message, parsed.error.data),
        );
      } else {
        pending.resolve(parsed.result);
      }
      return;
    }

    // Incoming relay subscription push (`irn_subscription`).
    if (
      typeof parsed.method === "string" &&
      parsed.method.endsWith("_subscription") &&
      (typeof parsed.id === "number" || typeof parsed.id === "string") &&
      isPlainRecord(parsed.params)
    ) {
      const subscriptionId =
        typeof parsed.params.id === "string" ? parsed.params.id : "";
      const data = isPlainRecord(parsed.params.data)
        ? parsed.params.data
        : undefined;

      // Always acknowledge valid subscription pushes so the relay stops redelivering.
      try {
        if (ws.readyState === WS_OPEN) {
          ws.send(
            JSON.stringify({
              id: parsed.id,
              jsonrpc: "2.0",
              result: true,
            }),
          );
        }
      } catch {
        // Ignore send failures on closing socket.
      }

      if (!data) return;
      const topic = typeof data.topic === "string" ? data.topic : "";
      const message = typeof data.message === "string" ? data.message : "";
      if (!topic || !message) return;

      // Ignore messages for topics we are not actively subscribed to.
      if (!this.activeTopics.has(topic)) return;

      // Deduplicate by message hash per topic.
      if (this.hasSeenMessage(topic, message)) return;
      this.markMessageSeen(topic, message);

      const publishedAt =
        typeof data.publishedAt === "number" ? data.publishedAt : Date.now();
      const tag = typeof data.tag === "number" ? data.tag : undefined;

      const relayEvent: RelayMessageEvent = {
        topic,
        message,
        publishedAt,
        ...(tag !== undefined ? { tag } : {}),
        subscriptionId,
      };
      this.events.emit("message", relayEvent);
    }
  }

  private hasSeenMessage(topic: string, message: string): boolean {
    return this.seenMessages.has(`${topic}:${hashMessage(message)}`);
  }

  private markMessageSeen(topic: string, message: string): void {
    const key = `${topic}:${hashMessage(message)}`;
    if (this.seenMessages.has(key)) return;
    if (this.seenMessages.size >= MAX_DEDUP_ENTRIES) {
      const oldest = this.seenMessages.values().next().value;
      if (oldest !== undefined) this.seenMessages.delete(oldest);
    }
    this.seenMessages.add(key);
  }

  private clearSeenForTopic(topic: string): void {
    const prefix = `${topic}:`;
    for (const key of this.seenMessages) {
      if (key.startsWith(prefix)) this.seenMessages.delete(key);
    }
  }

  private rejectAllPending(error: Error): void {
    for (const [id, pending] of this.pendingRpcs) {
      globalThis.clearTimeout(pending.timer);
      this.pendingRpcs.delete(id);
      pending.reject(error);
    }
  }
}
