import { x25519 } from "@noble/curves/ed25519";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decodeBase58Btc,
  decodeBase64,
  decodeDidKey,
  decodeEnvelope,
  decodeRelayJwt,
  deriveSymKey,
  ENVELOPE_TYPE_0,
  ENVELOPE_TYPE_1,
  encodeBase58Btc,
  encodeBase64,
  encodeDidKey,
  encodeEnvelopeType0,
  encodeEnvelopeType1,
  formatPairingUri,
  generateEd25519KeyPair,
  generateSymKey,
  generateX25519KeyPair,
  IndexedDbStorage,
  inspectEnvelope,
  MemoryStorage,
  nextRpcId,
  parsePairingUri,
  RelayClient,
  type SessionStruct,
  signRelayJwt,
  topicFromSymKey,
  UniversalProvider,
  validateRelayUrl,
  verifyRelayJwt,
  WalletConnectRpcError,
  type WebSocketConstructor,
  type WebSocketLike,
  type WebSocketMessageEventLike,
} from "../src/index.js";

const ACCOUNT_A = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";
const ACCOUNT_B = "0x220866b1a2219f40e72f5c628b65d54268ca3a9d";
const DAPP_METADATA = {
  name: "Heartdapp",
  description: "Heartdapp web client",
  url: "https://heartdapp.github.io/",
  icons: ["https://heartdapp.github.io/icon.png"],
};
const WALLET_METADATA = {
  name: "SimWallet",
  description: "Simulated WC v2 wallet",
  url: "https://wallet.example/",
  icons: [],
};

interface PublishedRecord {
  topic: string;
  message: string;
  ttl: number;
  tag?: number;
  prompt?: boolean;
}

interface SimulatedSocket extends WebSocketLike {
  readonly url: string;
  readonly clientId: number;
  deliver(payload: string): void;
  simulateDrop(): void;
}

/**
 * In-memory WalletConnect v2 IRN Relay simulator that faithfully models:
 * - Auth JWT query parameter inspection
 * - `irn_subscribe`, `irn_unsubscribe`, `irn_publish`
 * - `irn_subscription` fan-out, offline topic queueing, and ack tracking
 */
class SimulatedRelayServer {
  readonly sockets = new Set<SimulatedSocket>();
  readonly connectionUrls: string[] = [];
  readonly published: PublishedRecord[] = [];
  readonly ackedSubscriptionRpcIds: Array<number | string> = [];
  failNextConnect = false;

  private nextClientId = 1;
  private nextSubId = 1;
  private nextPushId = 900_000;
  private readonly subscriptionsBySocket = new Map<
    SimulatedSocket,
    Map<string, string>
  >();
  private readonly queuedByTopic = new Map<string, PublishedRecord[]>();

  createWebSocketConstructor(): WebSocketConstructor {
    return class MockWebSocket implements SimulatedSocket {
      readonly url: string;
      readonly clientId: number;
      readyState = 0;
      onopen: ((event: unknown) => void) | null = null;
      onmessage: ((event: WebSocketMessageEventLike) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      onclose: ((event: unknown) => void) | null = null;

      constructor(url: string) {
        this.url = url;
        this.clientId = server.nextClientId++;
        server.connectionUrls.push(url);
        server.sockets.add(this);
        server.subscriptionsBySocket.set(this, new Map());

        queueMicrotask(() => {
          if (this.readyState !== 0) return;
          if (server.failNextConnect) {
            server.failNextConnect = false;
            this.readyState = 3;
            server.sockets.delete(this);
            server.subscriptionsBySocket.delete(this);
            this.onerror?.(new Error("Simulated connect failure"));
            this.onclose?.({ code: 1006 });
            return;
          }
          this.readyState = 1;
          this.onopen?.({});
        });
      }

      send(raw: string): void {
        if (this.readyState !== 1) {
          throw new Error("MockWebSocket is not open");
        }
        server.handleClientFrame(this, raw);
      }

      close(): void {
        if (this.readyState === 3) return;
        this.readyState = 3;
        server.sockets.delete(this);
        server.subscriptionsBySocket.delete(this);
        this.onclose?.({ code: 1000 });
      }

      deliver(payload: string): void {
        if (this.readyState !== 1) return;
        this.onmessage?.({ data: payload });
      }

      simulateDrop(): void {
        if (this.readyState === 3) return;
        this.readyState = 3;
        server.sockets.delete(this);
        server.subscriptionsBySocket.delete(this);
        this.onclose?.({ code: 1006 });
      }
    } as unknown as WebSocketConstructor;
  }

  /** Pushes an arbitrary message directly to all subscribers of a topic (e.g., from a simulated wallet). */
  publishFromWallet(
    topic: string,
    message: string,
    opts: { ttl?: number; tag?: number; prompt?: boolean } = {},
  ): void {
    const record: PublishedRecord = {
      topic,
      message,
      ttl: opts.ttl ?? 300,
      ...(opts.tag !== undefined ? { tag: opts.tag } : {}),
      ...(opts.prompt !== undefined ? { prompt: opts.prompt } : {}),
    };
    this.fanOut(record, undefined);
  }

  /** Sends a raw JSON-RPC frame to all currently open sockets. */
  broadcastRaw(frame: string): void {
    for (const sock of [...this.sockets]) {
      sock.deliver(frame);
    }
  }

  getActiveTopics(): string[] {
    const topics = new Set<string>();
    for (const map of this.subscriptionsBySocket.values()) {
      for (const topic of map.keys()) topics.add(topic);
    }
    return [...topics];
  }

  private handleClientFrame(socket: SimulatedSocket, raw: string): void {
    const msg = JSON.parse(raw) as {
      id: number | string;
      jsonrpc: string;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
    };

    if (!msg.method) {
      if (msg.result === true) {
        this.ackedSubscriptionRpcIds.push(msg.id);
      }
      return;
    }

    const subs = this.subscriptionsBySocket.get(socket);
    if (!subs) return;

    if (msg.method === "irn_subscribe") {
      const topic = String(msg.params?.topic ?? "");
      const subId = `sub_${this.nextSubId++}`;
      subs.set(topic, subId);
      socket.deliver(
        JSON.stringify({ id: msg.id, jsonrpc: "2.0", result: subId }),
      );

      // Deliver queued messages published prior to subscription (matches WC IRN relay).
      const queued = this.queuedByTopic.get(topic);
      if (queued && queued.length > 0) {
        this.queuedByTopic.delete(topic);
        for (const item of queued) {
          this.pushToSocket(socket, subId, item);
        }
      }
      return;
    }

    if (msg.method === "irn_unsubscribe") {
      const topic = String(msg.params?.topic ?? "");
      subs.delete(topic);
      socket.deliver(
        JSON.stringify({ id: msg.id, jsonrpc: "2.0", result: true }),
      );
      return;
    }

    if (msg.method === "irn_publish") {
      const record: PublishedRecord = {
        topic: String(msg.params?.topic ?? ""),
        message: String(msg.params?.message ?? ""),
        ttl: Number(msg.params?.ttl ?? 300),
        ...(typeof msg.params?.tag === "number" ? { tag: msg.params.tag } : {}),
        ...(typeof msg.params?.prompt === "boolean"
          ? { prompt: msg.params.prompt }
          : {}),
      };
      this.published.push(record);
      socket.deliver(
        JSON.stringify({ id: msg.id, jsonrpc: "2.0", result: true }),
      );
      this.fanOut(record, socket);
    }
  }

  private fanOut(
    record: PublishedRecord,
    sender: SimulatedSocket | undefined,
  ): void {
    let delivered = false;
    for (const [sock, subs] of this.subscriptionsBySocket) {
      if (sock === sender) continue;
      const subId = subs.get(record.topic);
      if (subId) {
        this.pushToSocket(sock, subId, record);
        delivered = true;
      }
    }
    if (!delivered && sender === undefined) {
      const queue = this.queuedByTopic.get(record.topic) ?? [];
      queue.push(record);
      this.queuedByTopic.set(record.topic, queue);
    }
  }

  private pushToSocket(
    socket: SimulatedSocket,
    subId: string,
    record: PublishedRecord,
  ): void {
    const pushId = this.nextPushId++;
    socket.deliver(
      JSON.stringify({
        id: pushId,
        jsonrpc: "2.0",
        method: "irn_subscription",
        params: {
          id: subId,
          data: {
            topic: record.topic,
            message: record.message,
            publishedAt: Date.now(),
            ...(record.tag !== undefined ? { tag: record.tag } : {}),
          },
        },
      }),
    );
  }
}

let server: SimulatedRelayServer;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("crypto (WalletConnect v2 wire specification)", () => {
  it("matches official @walletconnect/relay-auth Ed25519 did:key and JWT golden vector byte-for-byte", () => {
    const seed = new Uint8Array(32).fill(7);
    const kp = generateEd25519KeyPair(seed);
    const did = encodeDidKey(kp.publicKey);
    expect(did).toBe(
      "did:key:z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z",
    );
    expect(decodeDidKey(did)).toEqual(kp.publicKey);

    const jwt = signRelayJwt(
      kp,
      "wss://relay.walletconnect.org",
      "deadbeef".repeat(8),
      86_400,
      1_700_000_000,
    );
    expect(jwt).toBe(
      "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJkaWQ6a2V5Ono2TWt2RHFHVDU0Y1hlc1lHdkFCcEYxVWFwVk53akNxUmNhZmk0UHg2VGh2NVQzWiIsInN1YiI6ImRlYWRiZWVmZGVhZGJlZWZkZWFkYmVlZmRlYWRiZWVmZGVhZGJlZWZkZWFkYmVlZmRlYWRiZWVmZGVhZGJlZWYiLCJhdWQiOiJ3c3M6Ly9yZWxheS53YWxsZXRjb25uZWN0Lm9yZyIsImlhdCI6MTcwMDAwMDAwMCwiZXhwIjoxNzAwMDg2NDAwfQ.bvwSAiDry2GPwBgJRbsxXhd3YU8sB0a6vS8E6Ppw8v7vmixr6bbr1Cv_fSy6N9PmfUC4J9MDTt0xKupvp3IPAg",
    );

    const decoded = decodeRelayJwt(jwt);
    expect(decoded.header).toEqual({ alg: "EdDSA", typ: "JWT" });
    expect(decoded.payload).toEqual({
      iss: did,
      sub: "deadbeef".repeat(8),
      aud: "wss://relay.walletconnect.org",
      iat: 1_700_000_000,
      exp: 1_700_086_400,
    });
    expect(verifyRelayJwt(jwt)).toBe(true);

    // Tampering with payload or signature must fail verification.
    const parts = jwt.split(".");
    const tamperedSig = `${parts[0]}.${parts[1]}.${parts[2]?.slice(0, -1)}A`;
    expect(verifyRelayJwt(tamperedSig)).toBe(false);
    expect(verifyRelayJwt("not.a.jwt")).toBe(false);
  });

  it("matches official @walletconnect/utils X25519 + HKDF-SHA256 symKey, topic, envelopes, and URI vectors", async () => {
    const privA = "01".repeat(32);
    const privB = "02".repeat(32);
    const pubA = bytesToHex(x25519.getPublicKey(hexToBytes(privA)));
    const pubB = bytesToHex(x25519.getPublicKey(hexToBytes(privB)));

    const symAB = deriveSymKey(privA, pubB);
    const symBA = deriveSymKey(privB, pubA);
    expect(symAB).toBe(symBA);
    expect(symAB).toBe(
      "cfe64b3a58371451aa931b549552ee76ba01b9e87e196eb7fe91ad4594913244",
    );

    const topic = topicFromSymKey(symAB);
    expect(topic).toBe(
      "7ea0d8e3085cce12bf0ce3d9f6e832632dce2a10232d8b950c3ff9fee3fd9732",
    );

    // Type 0 golden vector
    const ivHex = "03".repeat(12);
    const enc0 = encodeEnvelopeType0(symAB, '{"hello":"world"}', ivHex);
    expect(enc0).toBe(
      "AAMDAwMDAwMDAwMDAyGMueR81HzUDYZqzz4PLwYv8mkTlygXb5lneHw//cjfvA==",
    );
    expect(inspectEnvelope(enc0)).toEqual({ type: ENVELOPE_TYPE_0 });
    expect(await decodeEnvelope(enc0, () => symAB)).toEqual({
      type: ENVELOPE_TYPE_0,
      payload: '{"hello":"world"}',
    });

    // Type 1 golden vector
    const enc1 = encodeEnvelopeType1(symAB, pubA, '{"hello":"world"}', ivHex);
    expect(enc1).toBe(
      "AaTgkpK2UcJ4uXcsVp9fqbsT2Qa0araMnfncK0QJ+KIJAwMDAwMDAwMDAwMDIYy55HzUfNQNhmrPPg8vBi/yaROXKBdvmWd4fD/9yN+8",
    );
    expect(inspectEnvelope(enc1)).toEqual({
      type: ENVELOPE_TYPE_1,
      senderPublicKey: pubA,
    });
    expect(
      await decodeEnvelope(enc1, (header) =>
        header.type === ENVELOPE_TYPE_1
          ? deriveSymKey(privB, header.senderPublicKey)
          : undefined,
      ),
    ).toEqual({
      type: ENVELOPE_TYPE_1,
      senderPublicKey: pubA,
      payload: '{"hello":"world"}',
    });

    // Pairing URI golden vector
    const uri = formatPairingUri({
      topic,
      symKey: symAB,
      relayProtocol: "irn",
      expiryTimestamp: 1_700_000_300,
    });
    expect(uri).toBe(
      `wc:${topic}@2?expiryTimestamp=1700000300&relay-protocol=irn&symKey=${symAB}`,
    );
    expect(parsePairingUri(uri)).toEqual({
      protocol: "wc",
      topic,
      version: 2,
      symKey: symAB,
      relayProtocol: "irn",
      expiryTimestamp: 1_700_000_300,
    });
  });

  it("rejects tampered ciphertext/IV/tag, wrong keys, low-order X25519 keys, and Type 2 plaintext", async () => {
    const symKey = generateSymKey();
    const otherKey = generateSymKey();
    const enc0 = encodeEnvelopeType0(symKey, '{"secret":"message-🚀"}');
    const decoded = await decodeEnvelope(enc0, () => symKey);
    expect(decoded.payload).toBe('{"secret":"message-🚀"}');

    // Wrong symmetric key fails authentication.
    await expect(decodeEnvelope(enc0, () => otherKey)).rejects.toThrow();

    // Flipping any byte (IV, ciphertext, or Poly1305 tag) fails authentication.
    const raw = decodeBase64(enc0);
    for (const idx of [1, 13, raw.length - 1]) {
      const mutated = Uint8Array.from(raw);
      mutated[idx] = (mutated[idx] ?? 0) ^ 0x01;
      await expect(
        decodeEnvelope(encodeBase64(mutated), () => symKey),
      ).rejects.toThrow();
    }

    // Type 2 unencrypted envelope must be rejected.
    const type2 = encodeBase64(new Uint8Array([2, 123, 125]));
    expect(() => inspectEnvelope(type2)).toThrow(/Unsupported envelope type/);
    await expect(decodeEnvelope(type2, () => symKey)).rejects.toThrow(
      /Unsupported envelope type/,
    );

    // Low-order X25519 peer public keys must be rejected.
    const kp = generateX25519KeyPair();
    expect(() => deriveSymKey(kp.privateKey, "00".repeat(32))).toThrow();
    expect(() => deriveSymKey(kp.privateKey, `01${"00".repeat(31)}`)).toThrow();

    // Base58 round-trip with leading zero bytes.
    const leadingZeroBytes = new Uint8Array([0, 0, 1, 2, 255]);
    expect(decodeBase58Btc(encodeBase58Btc(leadingZeroBytes))).toEqual(
      leadingZeroBytes,
    );
  });
});

describe("storage", () => {
  it("isolates MemoryStorage values and falls back cleanly in IndexedDbStorage without touching localStorage", async () => {
    const localStorageSpy = {
      getItem: vi.fn(),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };
    vi.stubGlobal("localStorage", localStorageSpy);

    const mem = new MemoryStorage();
    const obj = { nested: { a: 1 } };
    await mem.setItem("k1", obj);
    obj.nested.a = 999;
    expect(await mem.getItem("k1")).toEqual({ nested: { a: 1 } });
    expect(await mem.getKeys()).toEqual(["k1"]);
    await mem.removeItem("k1");
    expect(await mem.getItem("k1")).toBeUndefined();

    // IndexedDbStorage in Node (no indexedDB) transparently uses memory fallback.
    const idb = new IndexedDbStorage();
    await idb.setItem("session-key", { ok: true });
    expect(await idb.getItem("session-key")).toEqual({ ok: true });
    expect(await idb.getKeys()).toEqual(["session-key"]);
    await idb.removeItem("session-key");
    expect(await idb.getItem("session-key")).toBeUndefined();

    expect(localStorageSpy.getItem).not.toHaveBeenCalled();
    expect(localStorageSpy.setItem).not.toHaveBeenCalled();
    expect(localStorageSpy.removeItem).not.toHaveBeenCalled();
  });
});

describe("relay", () => {
  it("strictly validates wss:// URLs and blocks telemetry/verify endpoints", () => {
    expect(validateRelayUrl("wss://relay.walletconnect.org").aud).toBe(
      "wss://relay.walletconnect.org",
    );
    expect(() => validateRelayUrl("ws://relay.walletconnect.org")).toThrow(
      /wss:\/\//,
    );
    expect(() => validateRelayUrl("https://relay.walletconnect.org")).toThrow(
      /wss:\/\//,
    );
    expect(() =>
      validateRelayUrl("wss://user:pass@relay.walletconnect.org"),
    ).toThrow(/credentials/i);
    for (const blocked of [
      "wss://pulse.walletconnect.org",
      "wss://verify.walletconnect.org",
      "wss://verify.walletconnect.com",
      "wss://echo.walletconnect.com",
    ]) {
      expect(() => validateRelayUrl(blocked)).toThrow(/blocked/i);
    }
  });

  it("authenticates with Ed25519 JWT, deduplicates messages, and auto-reconnects with resubscription", async () => {
    server = new SimulatedRelayServer();
    const kp = generateEd25519KeyPair();
    const sub = generateSymKey();

    const relay = new RelayClient({
      projectId: "proj-123",
      WebSocket: server.createWebSocketConstructor(),
      getAuthJwt: (aud) => signRelayJwt(kp, aud, sub, 3600),
      baseReconnectDelayMs: 20,
    });

    const received: string[] = [];
    relay.on("message", (event) => {
      received.push((event as { message: string }).message);
    });

    const topic = topicFromSymKey(generateSymKey());
    const subId = await relay.subscribe(topic);
    expect(subId).toMatch(/^sub_/);

    // Inspect exact WS URL and verify the JWT.
    expect(server.connectionUrls).toHaveLength(1);
    const parsedUrl = new URL(server.connectionUrls[0] as string);
    expect(parsedUrl.origin).toBe("wss://relay.walletconnect.org");
    expect(parsedUrl.searchParams.get("projectId")).toBe("proj-123");
    const authJwt = parsedUrl.searchParams.get("auth") ?? "";
    expect(verifyRelayJwt(authJwt)).toBe(true);
    expect(decodeRelayJwt(authJwt).payload.aud).toBe(
      "wss://relay.walletconnect.org",
    );

    // Duplicate delivery on the same topic is acked both times but emitted once.
    server.publishFromWallet(topic, "dup-payload", { tag: 1108 });
    server.publishFromWallet(topic, "dup-payload", { tag: 1108 });
    // Unknown topic is ignored.
    const sock = [...server.sockets][0] as SimulatedSocket;
    sock.deliver(
      JSON.stringify({
        id: 777777,
        jsonrpc: "2.0",
        method: "irn_subscription",
        params: {
          id: "other-sub",
          data: { topic: "ff".repeat(32), message: "unsubscribed" },
        },
      }),
    );

    expect(received).toEqual(["dup-payload"]);
    expect(server.ackedSubscriptionRpcIds.length).toBeGreaterThanOrEqual(3);

    // Drop the socket and verify automatic reconnect + topic resubscription.
    sock.simulateDrop();
    expect(relay.connected).toBe(false);

    await vi.waitFor(() => {
      expect(relay.connected).toBe(true);
      expect(server.getActiveTopics()).toContain(topic);
    });
    expect(server.connectionUrls).toHaveLength(2);

    server.publishFromWallet(topic, "after-reconnect", { tag: 1108 });
    expect(received).toEqual(["dup-payload", "after-reconnect"]);

    await relay.disconnect();
    expect(relay.connected).toBe(false);
  });
});

describe("UniversalProvider end-to-end with simulated Relay and Wallet", () => {
  async function pairWithSimulatedWallet(opts: {
    storage?: MemoryStorage;
    approvalEnvelopeType?: 0 | 1;
    sessionExpiryOffsetSec?: number;
    requestTimeoutMs?: number;
  }) {
    const storage = opts.storage ?? new MemoryStorage();
    const walletKeys = generateX25519KeyPair();
    const approvalType = opts.approvalEnvelopeType ?? ENVELOPE_TYPE_1;

    const provider = await UniversalProvider.init({
      projectId: "test-project-id",
      metadata: DAPP_METADATA,
      storage,
      WebSocket: server.createWebSocketConstructor(),
      disableProviderPing: true,
      telemetryEnabled: false,
      requestTimeoutMs: opts.requestTimeoutMs ?? 5_000,
    });
    provider.events.setMaxListeners(Number.POSITIVE_INFINITY);

    let capturedUri = "";
    let sessionSymKey = "";
    let sessionTopic = "";

    provider.on("display_uri", (uri) => {
      capturedUri = String(uri);
      void (async () => {
        const parsed = parsePairingUri(capturedUri);
        const proposeMsg = server.published.find(
          (item) => item.topic === parsed.topic && item.tag === 1100,
        );
        expect(proposeMsg).toBeDefined();
        expect(proposeMsg?.ttl).toBe(300);

        const decodedPropose = await decodeEnvelope(
          proposeMsg?.message as string,
          () => parsed.symKey,
        );
        const proposeRpc = JSON.parse(decodedPropose.payload) as {
          id: number;
          method: string;
          params: {
            optionalNamespaces: Record<
              string,
              {
                chains?: string[];
                methods: string[];
                events: string[];
                rpcMap?: unknown;
              }
            >;
            proposer: { publicKey: string };
          };
        };
        expect(proposeRpc.method).toBe("wc_sessionPropose");
        // UniversalProvider rpcMap must NOT leak over the wire.
        expect(
          proposeRpc.params.optionalNamespaces.eip155?.rpcMap,
        ).toBeUndefined();

        const proposerPubKey = proposeRpc.params.proposer.publicKey;
        sessionSymKey = deriveSymKey(walletKeys.privateKey, proposerPubKey);
        sessionTopic = topicFromSymKey(sessionSymKey);

        // Send wc_sessionPropose approval (Type 1 or Type 0).
        const approvePayload = JSON.stringify({
          id: proposeRpc.id,
          jsonrpc: "2.0",
          result: {
            relay: { protocol: "irn" },
            responderPublicKey: walletKeys.publicKey,
          },
        });
        const approveEnvelope =
          approvalType === ENVELOPE_TYPE_1
            ? encodeEnvelopeType1(
                sessionSymKey,
                walletKeys.publicKey,
                approvePayload,
              )
            : encodeEnvelopeType0(parsed.symKey, approvePayload);

        server.publishFromWallet(parsed.topic, approveEnvelope, {
          ttl: 300,
          tag: 1101,
        });

        // Send wc_sessionSettle on derived sessionTopic (queued if before dApp subscribes).
        const expiry =
          Math.floor(Date.now() / 1_000) +
          (opts.sessionExpiryOffsetSec ?? 604_800);
        const settlePayload = JSON.stringify({
          id: nextRpcId(),
          jsonrpc: "2.0",
          method: "wc_sessionSettle",
          params: {
            relay: { protocol: "irn" },
            controller: {
              publicKey: walletKeys.publicKey,
              metadata: WALLET_METADATA,
            },
            namespaces: {
              eip155: {
                chains: ["eip155:1", "eip155:369"],
                accounts: [`eip155:1:${ACCOUNT_A}`, `eip155:369:${ACCOUNT_A}`],
                methods: [
                  "eth_accounts",
                  "wallet_switchEthereumChain",
                  "personal_sign",
                ],
                events: ["accountsChanged", "chainChanged"],
              },
            },
            expiry,
          },
        });
        server.publishFromWallet(
          sessionTopic,
          encodeEnvelopeType0(sessionSymKey, settlePayload),
          { ttl: 300, tag: 1102 },
        );
      })();
    });

    const session = await provider.connect({
      optionalNamespaces: {
        eip155: {
          chains: ["eip155:1", "eip155:369"],
          methods: [
            "eth_accounts",
            "wallet_switchEthereumChain",
            "personal_sign",
          ],
          events: ["accountsChanged", "chainChanged"],
          rpcMap: {
            1: "https://rpc.example/1",
            369: "https://rpc.example/369",
          },
        },
      },
    });

    return {
      provider,
      storage,
      session: session as SessionStruct,
      uri: capturedUri,
      walletKeys,
      sessionSymKey,
      sessionTopic,
    };
  }

  it("completes full WC v2 lifecycle (Type 1 approval -> settle -> request -> update -> extend -> event -> ping -> delete)", async () => {
    server = new SimulatedRelayServer();
    const { provider, session, uri, sessionSymKey, sessionTopic } =
      await pairWithSimulatedWallet({
        approvalEnvelopeType: ENVELOPE_TYPE_1,
      });

    expect(uri).toMatch(/^wc:[0-9a-f]{64}@2\?/);
    expect(session.topic).toBe(sessionTopic);
    expect(session.namespaces.eip155?.accounts).toEqual([
      `eip155:1:${ACCOUNT_A}`,
      `eip155:369:${ACCOUNT_A}`,
    ]);
    expect(provider.session?.topic).toBe(sessionTopic);
    expect(provider.client.core.relayer.connected).toBe(true);

    // Verify wc_sessionSettle ack (tag 1103) was sent.
    const settleAck = server.published.find(
      (item) => item.topic === sessionTopic && item.tag === 1103,
    );
    expect(settleAck).toBeDefined();
    const decodedAck = await decodeEnvelope(
      settleAck?.message as string,
      () => sessionSymKey,
    );
    expect(JSON.parse(decodedAck.payload)).toMatchObject({
      jsonrpc: "2.0",
      result: true,
    });

    // 1. Outbound wc_sessionRequest (tag 1108 -> response tag 1109).
    const reqPromise = provider.request<string>(
      { method: "personal_sign", params: ["0xdeadbeef", ACCOUNT_A] },
      "eip155:1",
    );
    await vi.waitFor(() => {
      expect(
        server.published.some(
          (item) => item.topic === sessionTopic && item.tag === 1108,
        ),
      ).toBe(true);
    });
    const sentReq = server.published.find(
      (item) => item.topic === sessionTopic && item.tag === 1108,
    );
    const decodedReq = JSON.parse(
      (await decodeEnvelope(sentReq?.message as string, () => sessionSymKey))
        .payload,
    ) as {
      id: number;
      method: string;
      params: {
        request: { method: string; params: unknown[] };
        chainId: string;
      };
    };
    expect(decodedReq.method).toBe("wc_sessionRequest");
    expect(decodedReq.params.chainId).toBe("eip155:1");
    expect(decodedReq.params.request.method).toBe("personal_sign");

    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        JSON.stringify({
          id: decodedReq.id,
          jsonrpc: "2.0",
          result: "0xsig1234",
        }),
      ),
      { ttl: 900, tag: 1109 },
    );
    expect(await reqPromise).toBe("0xsig1234");

    // 2. Outbound wc_sessionRequest returning JSON-RPC error preserves error.code.
    const errReqPromise = provider.request(
      { method: "wallet_switchEthereumChain", params: [{ chainId: "0x171" }] },
      "eip155:1",
    );
    await vi.waitFor(() => {
      expect(
        server.published.filter(
          (item) => item.topic === sessionTopic && item.tag === 1108,
        ),
      ).toHaveLength(2);
    });
    const secondReq = server.published.filter(
      (item) => item.topic === sessionTopic && item.tag === 1108,
    )[1];
    const decodedSecond = JSON.parse(
      (await decodeEnvelope(secondReq?.message as string, () => sessionSymKey))
        .payload,
    ) as { id: number };
    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        JSON.stringify({
          id: decodedSecond.id,
          jsonrpc: "2.0",
          error: { code: 4902, message: "Unrecognized chain ID" },
        }),
      ),
      { ttl: 900, tag: 1109 },
    );
    await expect(errReqPromise).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof WalletConnectRpcError &&
        error.code === 4902 &&
        error.message === "Unrecognized chain ID",
    );

    // 3. Incoming wc_sessionUpdate (tag 1104 -> ack tag 1105).
    const updates: unknown[] = [];
    provider.on("session_update", (payload) => updates.push(payload));
    const updateId = nextRpcId();
    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        JSON.stringify({
          id: updateId,
          jsonrpc: "2.0",
          method: "wc_sessionUpdate",
          params: {
            namespaces: {
              eip155: {
                chains: ["eip155:369"],
                accounts: [`eip155:369:${ACCOUNT_B}`],
                methods: ["eth_accounts", "wallet_switchEthereumChain"],
                events: ["accountsChanged", "chainChanged"],
              },
            },
          },
        }),
      ),
      { ttl: 86_400, tag: 1104 },
    );
    await vi.waitFor(() => expect(updates).toHaveLength(1));
    expect(provider.session?.namespaces.eip155?.accounts).toEqual([
      `eip155:369:${ACCOUNT_B}`,
    ]);
    expect(
      server.published.some(
        (item) => item.topic === sessionTopic && item.tag === 1105,
      ),
    ).toBe(true);

    // Out-of-sync older wc_sessionUpdate must be discarded without reverting namespaces.
    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        JSON.stringify({
          id: updateId - 5000,
          jsonrpc: "2.0",
          method: "wc_sessionUpdate",
          params: {
            namespaces: {
              eip155: {
                accounts: [`eip155:1:${ACCOUNT_A}`],
                methods: ["eth_accounts"],
                events: [],
              },
            },
          },
        }),
      ),
      { ttl: 86_400, tag: 1104 },
    );
    await vi.waitFor(() =>
      expect(
        server.published.filter(
          (item) => item.topic === sessionTopic && item.tag === 1105,
        ),
      ).toHaveLength(2),
    );
    expect(provider.session?.namespaces.eip155?.accounts).toEqual([
      `eip155:369:${ACCOUNT_B}`,
    ]);

    // 4. Incoming wc_sessionExtend (tag 1106 -> ack tag 1107).
    const prevExpiry = provider.session?.expiry ?? 0;
    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        JSON.stringify({
          id: nextRpcId(),
          jsonrpc: "2.0",
          method: "wc_sessionExtend",
          params: {},
        }),
      ),
      { ttl: 86_400, tag: 1106 },
    );
    await vi.waitFor(() =>
      expect(
        server.published.some(
          (item) => item.topic === sessionTopic && item.tag === 1107,
        ),
      ).toBe(true),
    );
    expect((provider.session?.expiry ?? 0) >= prevExpiry).toBe(true);

    // 5. Incoming wc_sessionEvent (tag 1110 -> ack tag 1111) for accountsChanged & chainChanged.
    const accountsEvents: unknown[] = [];
    const chainEvents: unknown[] = [];
    const sessionEvents: unknown[] = [];
    provider.on("accountsChanged", (v) => accountsEvents.push(v));
    provider.on("chainChanged", (v) => chainEvents.push(v));
    provider.on("session_event", (v) => sessionEvents.push(v));

    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        JSON.stringify({
          id: nextRpcId(),
          jsonrpc: "2.0",
          method: "wc_sessionEvent",
          params: {
            event: {
              name: "accountsChanged",
              data: [`eip155:369:${ACCOUNT_B}`],
            },
            chainId: "eip155:369",
          },
        }),
      ),
      { ttl: 300, tag: 1110 },
    );
    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        JSON.stringify({
          id: nextRpcId(),
          jsonrpc: "2.0",
          method: "wc_sessionEvent",
          params: {
            event: { name: "chainChanged", data: 369 },
            chainId: "eip155:369",
          },
        }),
      ),
      { ttl: 300, tag: 1110 },
    );

    await vi.waitFor(() => expect(sessionEvents).toHaveLength(2));
    expect(accountsEvents).toEqual([[ACCOUNT_B]]);
    expect(chainEvents).toEqual(["369"]);
    expect(
      server.published.filter(
        (item) => item.topic === sessionTopic && item.tag === 1111,
      ),
    ).toHaveLength(2);

    // 6. Incoming wc_sessionPing (tag 1114 -> ack tag 1115).
    const pings: unknown[] = [];
    provider.on("session_ping", (p) => pings.push(p));
    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        JSON.stringify({
          id: nextRpcId(),
          jsonrpc: "2.0",
          method: "wc_sessionPing",
          params: {},
        }),
      ),
      { ttl: 86_400, tag: 1114 },
    );
    await vi.waitFor(() => expect(pings).toHaveLength(1));
    expect(
      server.published.some(
        (item) => item.topic === sessionTopic && item.tag === 1115,
      ),
    ).toBe(true);

    // 7. Incoming wc_sessionDelete (tag 1112 -> ack tag 1113 + session_delete event).
    const deletes: unknown[] = [];
    provider.on("session_delete", (d) => deletes.push(d));
    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        JSON.stringify({
          id: nextRpcId(),
          jsonrpc: "2.0",
          method: "wc_sessionDelete",
          params: { code: 6000, message: "User disconnected." },
        }),
      ),
      { ttl: 86_400, tag: 1112 },
    );
    await vi.waitFor(() => expect(deletes).toHaveLength(1));
    expect(provider.session).toBeUndefined();
    expect(
      server.published.some(
        (item) => item.topic === sessionTopic && item.tag === 1113,
      ),
    ).toBe(true);

    await provider.cleanup();
  });

  it("supports Type 0 wallet approval and persists/recovers session across reload", async () => {
    server = new SimulatedRelayServer();
    const storage = new MemoryStorage();

    const {
      provider: firstProvider,
      session,
      sessionSymKey,
      sessionTopic,
    } = await pairWithSimulatedWallet({
      storage,
      approvalEnvelopeType: ENVELOPE_TYPE_0,
    });
    await firstProvider.client.core.storage.setItem(
      "wc@2:ethereum_provider:/chainId",
      369,
    );

    // Simulate closing the tab without calling disconnect().
    for (const sock of [...server.sockets]) sock.close();

    // Reload: initialize a brand-new provider backed by the same storage.
    const reloaded = await UniversalProvider.init({
      projectId: "test-project-id",
      metadata: DAPP_METADATA,
      storage,
      WebSocket: server.createWebSocketConstructor(),
    });

    expect(reloaded.session?.topic).toBe(session.topic);
    expect(
      await reloaded.client.core.storage.getItem<number>(
        "wc@2:ethereum_provider:/chainId",
      ),
    ).toBe(369);

    await vi.waitFor(() => {
      expect(reloaded.client.core.relayer.connected).toBe(true);
      expect(server.getActiveTopics()).toContain(sessionTopic);
    });

    // Send a request on the reloaded session and receive the wallet's response.
    reloaded.setDefaultChain("eip155:369");
    const req = reloaded.request<string>({ method: "eth_blockNumber" });
    await vi.waitFor(() =>
      expect(
        server.published.some(
          (item) => item.topic === sessionTopic && item.tag === 1108,
        ),
      ).toBe(true),
    );
    const published = server.published.find(
      (item) => item.topic === sessionTopic && item.tag === 1108,
    );
    const decoded = JSON.parse(
      (await decodeEnvelope(published?.message as string, () => sessionSymKey))
        .payload,
    ) as { id: number; params: { chainId: string } };
    expect(decoded.params.chainId).toBe("eip155:369");

    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        JSON.stringify({ id: decoded.id, jsonrpc: "2.0", result: "0x12345" }),
      ),
      { ttl: 900, tag: 1109 },
    );
    expect(await req).toBe("0x12345");

    // restartTransport() opens a fresh WebSocket and resubscribes the active session topic.
    const urlsBeforeRestart = server.connectionUrls.length;
    await reloaded.client.core.relayer.restartTransport();
    expect(reloaded.client.core.relayer.connected).toBe(true);
    expect(server.connectionUrls.length).toBe(urlsBeforeRestart + 1);
    expect(server.getActiveTopics()).toContain(sessionTopic);

    // Outbound disconnect() publishes wc_sessionDelete (tag 1112) and clears storage.
    await reloaded.disconnect();
    expect(reloaded.session).toBeUndefined();
    expect(
      server.published.some(
        (item) => item.topic === sessionTopic && item.tag === 1112,
      ),
    ).toBe(true);
    expect(reloaded.client.core.relayer.connected).toBe(false);

    // Reloading again sees no session.
    const afterDisconnect = await UniversalProvider.init({
      projectId: "test-project-id",
      metadata: DAPP_METADATA,
      storage,
      WebSocket: server.createWebSocketConstructor(),
    });
    expect(afterDisconnect.session).toBeUndefined();
  });

  it("evicts expired sessions on reload and emits client session_expire on timer expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T00:00:00Z"));
    server = new SimulatedRelayServer();
    const storage = new MemoryStorage();

    // Pair with a session that expires in 10 seconds.
    const { provider, sessionTopic } = await pairWithSimulatedWallet({
      storage,
      sessionExpiryOffsetSec: 10,
    });
    expect(provider.session?.topic).toBe(sessionTopic);

    const expiredEvents: unknown[] = [];
    provider.client.on("session_expire", (payload) =>
      expiredEvents.push(payload),
    );

    // Advance 11 seconds -> expiry timer fires and emits session_expire.
    await vi.advanceTimersByTimeAsync(11_000);
    expect(expiredEvents).toEqual([{ topic: sessionTopic }]);
    expect(provider.session).toBeUndefined();

    // Also test pre-existing expired session directly in storage on init().
    const staleTopic = topicFromSymKey(generateSymKey());
    await storage.setItem("heartdapp:wc2:keychain", {
      [staleTopic]: generateSymKey(),
    });
    await storage.setItem("heartdapp:wc2:sessions", [
      {
        topic: staleTopic,
        relay: { protocol: "irn" },
        expiry: Math.floor(Date.now() / 1_000) - 60,
        acknowledged: true,
        controller: "aa".repeat(32),
        namespaces: {
          eip155: {
            accounts: [`eip155:1:${ACCOUNT_A}`],
            methods: ["eth_accounts"],
            events: [],
          },
        },
        requiredNamespaces: {},
        optionalNamespaces: {},
        pairingTopic: "bb".repeat(32),
        self: { publicKey: "cc".repeat(32), metadata: DAPP_METADATA },
        peer: { publicKey: "aa".repeat(32), metadata: WALLET_METADATA },
      },
    ]);

    const reloaded = await UniversalProvider.init({
      projectId: "test-project-id",
      metadata: DAPP_METADATA,
      storage,
      WebSocket: server.createWebSocketConstructor(),
    });
    expect(reloaded.session).toBeUndefined();
    expect(await storage.getItem("heartdapp:wc2:sessions")).toEqual([]);
    expect(await storage.getItem("heartdapp:wc2:keychain")).toEqual({});
  });

  it("cleans up locally when offline via cleanup() and client.session.delete()", async () => {
    server = new SimulatedRelayServer();
    const storage = new MemoryStorage();
    const { provider, sessionTopic } = await pairWithSimulatedWallet({
      storage,
    });

    // Drop relay and make future reconnects fail (simulating offline device).
    server.failNextConnect = true;
    for (const sock of [...server.sockets]) sock.simulateDrop();
    expect(provider.client.core.relayer.connected).toBe(false);

    await provider.client.session.delete(sessionTopic, {
      code: 6000,
      message: "User disconnected.",
    });
    await provider.cleanup();

    expect(provider.session).toBeUndefined();
    expect(provider.client.session.getAll()).toEqual([]);

    const reloaded = await UniversalProvider.init({
      projectId: "test-project-id",
      metadata: DAPP_METADATA,
      storage,
      WebSocket: server.createWebSocketConstructor(),
    });
    expect(reloaded.session).toBeUndefined();
  });

  it("rejects wallet disapproval, malformed settle payloads, tampered messages, and invalid events", async () => {
    server = new SimulatedRelayServer();

    // 1. Wallet rejects proposal with code 5000.
    const rejectProvider = await UniversalProvider.init({
      projectId: "test-project-id",
      metadata: DAPP_METADATA,
      storage: new MemoryStorage(),
      WebSocket: server.createWebSocketConstructor(),
    });
    rejectProvider.on("display_uri", (uri) => {
      void (async () => {
        const parsed = parsePairingUri(String(uri));
        const propose = server.published.find((p) => p.topic === parsed.topic);
        const rpc = JSON.parse(
          (
            await decodeEnvelope(
              propose?.message as string,
              () => parsed.symKey,
            )
          ).payload,
        ) as { id: number };
        server.publishFromWallet(
          parsed.topic,
          encodeEnvelopeType0(
            parsed.symKey,
            JSON.stringify({
              id: rpc.id,
              jsonrpc: "2.0",
              error: { code: 5000, message: "User rejected." },
            }),
          ),
          { tag: 1120 },
        );
      })();
    });
    await expect(
      rejectProvider.connect({
        optionalNamespaces: {
          eip155: {
            chains: ["eip155:1"],
            methods: ["eth_accounts"],
            events: [],
          },
        },
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof WalletConnectRpcError && err.code === 5000,
    );
    await rejectProvider.cleanup();

    // 2. Malformed wc_sessionSettle (expired timestamp / wrong controller key) is rejected.
    const badSettleProvider = await UniversalProvider.init({
      projectId: "test-project-id",
      metadata: DAPP_METADATA,
      storage: new MemoryStorage(),
      WebSocket: server.createWebSocketConstructor(),
    });
    const walletKeys = generateX25519KeyPair();
    badSettleProvider.on("display_uri", (uri) => {
      void (async () => {
        const parsed = parsePairingUri(String(uri));
        const propose = server.published.find((p) => p.topic === parsed.topic);
        const rpc = JSON.parse(
          (
            await decodeEnvelope(
              propose?.message as string,
              () => parsed.symKey,
            )
          ).payload,
        ) as { id: number; params: { proposer: { publicKey: string } } };
        const sessionSymKey = deriveSymKey(
          walletKeys.privateKey,
          rpc.params.proposer.publicKey,
        );
        const sessionTopic = topicFromSymKey(sessionSymKey);

        server.publishFromWallet(
          parsed.topic,
          encodeEnvelopeType1(
            sessionSymKey,
            walletKeys.publicKey,
            JSON.stringify({
              id: rpc.id,
              jsonrpc: "2.0",
              result: {
                relay: { protocol: "irn" },
                responderPublicKey: walletKeys.publicKey,
              },
            }),
          ),
          { tag: 1101 },
        );
        server.publishFromWallet(
          sessionTopic,
          encodeEnvelopeType0(
            sessionSymKey,
            JSON.stringify({
              id: nextRpcId(),
              jsonrpc: "2.0",
              method: "wc_sessionSettle",
              params: {
                relay: { protocol: "irn" },
                controller: {
                  publicKey: "ff".repeat(32), // mismatched controller!
                  metadata: WALLET_METADATA,
                },
                namespaces: {
                  eip155: {
                    accounts: [`eip155:1:${ACCOUNT_A}`],
                    methods: ["eth_accounts"],
                    events: [],
                  },
                },
                expiry: Math.floor(Date.now() / 1_000) + 3600,
              },
            }),
          ),
          { tag: 1102 },
        );
      })();
    });
    await expect(
      badSettleProvider.connect({
        optionalNamespaces: {
          eip155: {
            chains: ["eip155:1"],
            methods: ["eth_accounts"],
            events: [],
          },
        },
      }),
    ).rejects.toThrow(/controller/i);
    await badSettleProvider.cleanup();

    // 3. Active session ignores tampered ciphertext, non-JSON, Type 2 plaintext, and malformed events.
    const { provider, sessionTopic, sessionSymKey } =
      await pairWithSimulatedWallet({});
    const observedEvents: unknown[] = [];
    const observedChains: unknown[] = [];
    provider.on("session_event", (e) => observedEvents.push(e));
    provider.on("chainChanged", (c) => observedChains.push(c));

    // Tampered envelope & plaintext Type 2 envelope
    server.publishFromWallet(sessionTopic, "not-valid-base64!!!");
    server.publishFromWallet(
      sessionTopic,
      encodeBase64(new Uint8Array([2, 123, 125])),
    );
    // Valid encryption containing garbage non-JSON
    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(sessionSymKey, "<<<not json>>>"),
    );
    // Malformed wc_sessionEvent (invalid CAIP-2 chainId)
    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        JSON.stringify({
          id: nextRpcId(),
          jsonrpc: "2.0",
          method: "wc_sessionEvent",
          params: { event: { name: "chainChanged", data: 1 }, chainId: "bad" },
        }),
      ),
    );
    // Valid wc_sessionEvent with malformed chainChanged data ("invalid-chain")
    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        JSON.stringify({
          id: nextRpcId(),
          jsonrpc: "2.0",
          method: "wc_sessionEvent",
          params: {
            event: { name: "chainChanged", data: "invalid-chain" },
            chainId: "eip155:1",
          },
        }),
      ),
    );

    await vi.waitFor(() => expect(observedEvents).toHaveLength(1));
    expect(observedChains).toEqual([]);
    expect(provider.session?.topic).toBe(sessionTopic);

    // Request timeout rejects cleanly when wallet does not answer.
    const timeoutProvider = await UniversalProvider.init({
      projectId: "test-project-id",
      metadata: DAPP_METADATA,
      storage: new MemoryStorage(),
      WebSocket: server.createWebSocketConstructor(),
      requestTimeoutMs: 40,
    });
    const pairResult = await pairWithSimulatedWallet({ requestTimeoutMs: 40 });
    await expect(
      pairResult.provider.request({
        method: "personal_sign",
        params: ["0x00"],
      }),
    ).rejects.toThrow(/expired/i);

    // Prototype-polluting namespace key in wc_sessionUpdate is rejected without polluting Object.prototype.
    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        `{"id":${nextRpcId()},"jsonrpc":"2.0","method":"wc_sessionUpdate","params":{"namespaces":{"__proto__":{"accounts":["eip155:1:${ACCOUNT_A}"],"methods":["eth_accounts"],"events":[]}}}}`,
      ),
      { tag: 1104 },
    );
    await vi.waitFor(() =>
      expect(
        server.published.some(
          (item) => item.topic === sessionTopic && item.tag === 1105,
        ),
      ).toBe(true),
    );
    expect(({} as Record<string, unknown>).accounts).toBeUndefined();

    await timeoutProvider.cleanup();
    await pairResult.provider.cleanup();
    await provider.cleanup();
  });

  it("fails fast on unauthorized session methods and resubscribes session topic before publishing requests", async () => {
    server = new SimulatedRelayServer();
    const { provider, session, sessionTopic, sessionSymKey } =
      await pairWithSimulatedWallet({});

    // 1. Calling a method not authorized by the session (e.g. eth_sendTransaction on a read-only
    // session) rejects immediately instead of hanging until requestTimeoutMs.
    await expect(
      provider.request(
        { method: "eth_sendTransaction", params: [{}] },
        "eip155:1",
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof WalletConnectRpcError && error.code === 1001,
    );

    // 2. If the relay subscription for sessionTopic was lost after a dropped socket, request()
    // ensures sessionTopic is re-subscribed before publishing so the response is never missed.
    for (const sock of [...server.sockets]) {
      sock.simulateDrop();
    }
    const publishedBefore = server.published.filter(
      (item) => item.topic === sessionTopic && item.tag === 1108,
    ).length;

    const reqPromise = provider.request<string>(
      { method: "personal_sign", params: ["0xbeef", ACCOUNT_A] },
      "eip155:1",
    );
    await vi.waitFor(() => {
      expect(
        server.published.filter(
          (item) => item.topic === sessionTopic && item.tag === 1108,
        ).length,
      ).toBe(publishedBefore + 1);
    });
    expect(server.getActiveTopics()).toContain(session.topic);

    const latestReq = server.published
      .filter((item) => item.topic === sessionTopic && item.tag === 1108)
      .at(-1);
    const decoded = JSON.parse(
      (await decodeEnvelope(latestReq?.message as string, () => sessionSymKey))
        .payload,
    ) as { id: number };
    server.publishFromWallet(
      sessionTopic,
      encodeEnvelopeType0(
        sessionSymKey,
        JSON.stringify({ id: decoded.id, jsonrpc: "2.0", result: "0xresub" }),
      ),
      { ttl: 900, tag: 1109 },
    );

    expect(await reqPromise).toBe("0xresub");
    await provider.cleanup();
  });
});
