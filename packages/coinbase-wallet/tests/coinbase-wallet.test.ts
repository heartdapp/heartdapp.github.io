import { type CreateConnectorFn, createConfig, http } from "@wagmi/core";
import { type Chain, SwitchChainError, UserRejectedRequestError } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CoinbaseSmartWalletProvider,
  type CoinbaseWalletParameters,
  CommunicatorRpcError,
  coinbaseWallet,
  DEFAULT_KEYS_URL,
  decrypt,
  decryptContent,
  deriveSharedSecret,
  encrypt,
  encryptContent,
  exportKeyToHexString,
  generateKeyPair,
  hexStringToUint8Array,
  importKeyFromHexString,
  PopupCommunicator,
  PROVIDER_ERROR_CODES,
  ProviderRpcError,
  parseTrustedKeysUrl,
  type StorageLike,
  TRUSTED_KEYS_ORIGIN,
  USER_REJECTED_ERROR_CODE,
  uint8ArrayToHex,
} from "../src/index.js";

const TEST_ACCOUNT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const TEST_ACCOUNT_2 = "0x1111111111111111111111111111111111111111";

const ETHEREUM_CHAIN: Chain = {
  id: 1,
  name: "Ethereum",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://ethereum.example"] } },
  blockExplorers: {
    default: { name: "Etherscan", url: "https://etherscan.io" },
  },
};

const PULSECHAIN: Chain = {
  id: 369,
  name: "PulseChain",
  nativeCurrency: { name: "Pulse", symbol: "PLS", decimals: 18 },
  rpcUrls: { default: { http: ["https://pulsechain.example"] } },
  blockExplorers: {
    default: { name: "PulseScan", url: "https://scan.pulsechain.com" },
  },
};

const BASE_CHAIN: Chain = {
  id: 8453,
  name: "Base",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://base.example"] } },
  blockExplorers: {
    default: { name: "BaseScan", url: "https://basescan.org" },
  },
};

class MockStorage implements StorageLike {
  readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }
}

interface SimulatedPopup {
  closed: boolean;
  openedUrl: string;
  focusedCount: number;
  receivedMessages: Array<{ data: unknown; targetOrigin: string }>;
  postMessage: (data: unknown, targetOrigin: string) => void;
  focus: () => void;
  close: () => void;
}

interface MockBrowserEnv {
  windowObj: Record<string, unknown>;
  messageListeners: Set<(event: MessageEvent) => void>;
  openCalls: Array<{ url: string; name: string; features: string }>;
  dispatchMessage: (data: unknown, origin: string, source: unknown) => void;
  restore: () => void;
}

function installMockBrowser(
  onOpen: (popup: SimulatedPopup, env: MockBrowserEnv) => void = () => {},
  options: { blockPopup?: boolean } = {},
): MockBrowserEnv {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const messageListeners = new Set<(event: MessageEvent) => void>();
  const openCalls: Array<{ url: string; name: string; features: string }> = [];

  const env: MockBrowserEnv = {
    windowObj: {},
    messageListeners,
    openCalls,
    dispatchMessage(data: unknown, origin: string, source: unknown) {
      const event = {
        data,
        origin,
        source,
      } as unknown as MessageEvent;
      for (const listener of [...messageListeners]) {
        listener(event);
      }
    },
    restore() {
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
    },
  };

  env.windowObj = {
    location: {
      origin: "https://heartdapp.example",
      toString: () => "https://heartdapp.example/",
    },
    innerWidth: 1280,
    innerHeight: 800,
    screenX: 0,
    screenY: 0,
    addEventListener(type: string, listener: (event: MessageEvent) => void) {
      if (type === "message") {
        messageListeners.add(listener);
      }
    },
    removeEventListener(type: string, listener: (event: MessageEvent) => void) {
      if (type === "message") {
        messageListeners.delete(listener);
      }
    },
    dispatchEvent() {
      return true;
    },
    open(url: string, name: string, features: string) {
      openCalls.push({ url, name, features });
      if (options.blockPopup) return null;

      const popup: SimulatedPopup = {
        closed: false,
        openedUrl: url,
        focusedCount: 0,
        receivedMessages: [],
        postMessage(data: unknown, targetOrigin: string) {
          popup.receivedMessages.push({ data, targetOrigin });
        },
        focus() {
          popup.focusedCount += 1;
        },
        close() {
          popup.closed = true;
        },
      };
      onOpen(popup, env);
      return popup as unknown as Window;
    },
  };

  (globalThis as { window?: unknown }).window = env.windowObj;
  return env;
}

interface SimulatedWalletOptions {
  accounts?: string[];
  chains?: Record<string, string>;
  capabilities?: Record<string, Record<string, unknown>>;
  tamperHandshakeCiphertext?: boolean;
  tamperRpcCiphertext?: boolean;
  onRpc?: (
    action: { method: string; params?: unknown },
    chainId: number,
  ) =>
    | { value: unknown; data?: Record<string, unknown> }
    | { error: { code: number; message: string; data?: unknown } };
}

/**
 * Simulates the real `https://keys.coinbase.com/connect` popup side using WebCrypto P-256 ECDH + AES-256-GCM.
 */
async function createSimulatedKeysPopup(options: SimulatedWalletOptions = {}) {
  const walletKeyPair = await generateKeyPair();
  const walletPublicKeyHex = await exportKeyToHexString(
    "public",
    walletKeyPair.publicKey,
  );
  let activePopup: SimulatedPopup | null = null;
  let lastConfigAck: unknown = null;
  const decryptedRequests: Array<{
    action: { method: string; params?: unknown };
    chainId: number;
  }> = [];

  const env = installMockBrowser((popup, browserEnv) => {
    activePopup = popup;

    const origPostMessage = popup.postMessage;
    popup.postMessage = (data: unknown, targetOrigin: string) => {
      origPostMessage(data, targetOrigin);
      const msg = data as Record<string, unknown>;

      // Config acknowledgment for PopupLoaded
      if (msg.requestId === "popup-loaded-1") {
        lastConfigAck = msg;
        return;
      }

      const content = msg.content as Record<string, unknown> | undefined;
      if (
        !content ||
        typeof msg.id !== "string" ||
        typeof msg.sender !== "string"
      ) {
        return;
      }

      void (async () => {
        const dappPublicKey = await importKeyFromHexString(
          "public",
          msg.sender as string,
        );
        const sharedSecret = await deriveSharedSecret(
          walletKeyPair.privateKey,
          dappPublicKey,
        );

        if ("handshake" in content) {
          const accounts = options.accounts ?? [TEST_ACCOUNT];
          const encrypted = await encryptContent(
            {
              result: { value: accounts },
              data: {
                chains: options.chains ?? {
                  "1": "https://ethereum.example",
                  "369": "https://pulsechain.example",
                },
                capabilities: options.capabilities ?? {
                  "0x1": { atomicBatch: { supported: true } },
                  "0x171": { atomicBatch: { supported: false } },
                },
              },
            },
            sharedSecret,
          );

          if (options.tamperHandshakeCiphertext) {
            const bytes = new Uint8Array(encrypted.cipherText);
            bytes[0] = (bytes[0] ?? 0) ^ 0xff;
          }

          browserEnv.dispatchMessage(
            {
              id: crypto.randomUUID(),
              requestId: msg.id,
              sender: walletPublicKeyHex,
              content: { encrypted },
              timestamp: new Date(),
            },
            TRUSTED_KEYS_ORIGIN,
            popup,
          );
          return;
        }

        if ("encrypted" in content) {
          const decrypted = await decryptContent<{
            action: { method: string; params?: unknown };
            chainId: number;
          }>(
            content.encrypted as { iv: Uint8Array; cipherText: ArrayBuffer },
            sharedSecret,
          );
          decryptedRequests.push(decrypted);

          const handled = options.onRpc
            ? options.onRpc(decrypted.action, decrypted.chainId)
            : { value: `signed:${decrypted.action.method}` };

          const payload =
            "error" in handled
              ? { result: { error: handled.error } }
              : {
                  result: { value: handled.value },
                  ...(handled.data ? { data: handled.data } : {}),
                };

          const encrypted = await encryptContent(payload, sharedSecret);
          if (options.tamperRpcCiphertext) {
            const bytes = new Uint8Array(encrypted.cipherText);
            bytes[0] = (bytes[0] ?? 0) ^ 0x01;
          }

          browserEnv.dispatchMessage(
            {
              id: crypto.randomUUID(),
              requestId: msg.id,
              sender: walletPublicKeyHex,
              content: { encrypted },
              timestamp: new Date(),
            },
            TRUSTED_KEYS_ORIGIN,
            popup,
          );
        }
      })();
    };

    queueMicrotask(() => {
      browserEnv.dispatchMessage(
        { id: "popup-loaded-1", event: "PopupLoaded" },
        TRUSTED_KEYS_ORIGIN,
        popup,
      );
    });
  });

  return {
    env,
    walletKeyPair,
    walletPublicKeyHex,
    decryptedRequests,
    getPopup: () => activePopup,
    getConfigAck: () => lastConfigAck,
  };
}

let activeBrowserEnv: MockBrowserEnv | null = null;

afterEach(() => {
  activeBrowserEnv?.restore();
  activeBrowserEnv = null;
  vi.restoreAllMocks();
});

describe("crypto (WebCrypto P-256 ECDH + AES-256-GCM)", () => {
  it("completes full P-256 ECDH key exchange, SPKI/PKCS8 hex round-trip, and AES-256-GCM encryption", async () => {
    const dappKeys = await generateKeyPair();
    const walletKeys = await generateKeyPair();

    const dappPubHex = await exportKeyToHexString("public", dappKeys.publicKey);
    const dappPrivHex = await exportKeyToHexString(
      "private",
      dappKeys.privateKey,
    );
    const walletPubHex = await exportKeyToHexString(
      "public",
      walletKeys.publicKey,
    );

    const restoredDappPub = await importKeyFromHexString("public", dappPubHex);
    const restoredDappPriv = await importKeyFromHexString(
      "private",
      dappPrivHex,
    );
    const restoredWalletPub = await importKeyFromHexString(
      "public",
      walletPubHex,
    );

    const dappShared = await deriveSharedSecret(
      restoredDappPriv,
      restoredWalletPub,
    );
    const walletShared = await deriveSharedSecret(
      walletKeys.privateKey,
      restoredDappPub,
    );

    const payload = {
      action: {
        method: "personal_sign",
        params: ["0x68656c6c6f", TEST_ACCOUNT],
      },
      chainId: 1,
    };

    const encrypted1 = await encryptContent(payload, dappShared);
    const encrypted2 = await encryptContent(payload, dappShared);

    expect(encrypted1.iv.byteLength).toBe(12);
    expect(encrypted2.iv.byteLength).toBe(12);
    expect(uint8ArrayToHex(encrypted1.iv)).not.toBe(
      uint8ArrayToHex(encrypted2.iv),
    );
    expect(uint8ArrayToHex(new Uint8Array(encrypted1.cipherText))).not.toBe(
      uint8ArrayToHex(new Uint8Array(encrypted2.cipherText)),
    );

    const decrypted = await decryptContent<typeof payload>(
      encrypted1,
      walletShared,
    );
    expect(decrypted).toEqual(payload);
  });

  it("rejects tampered AES-GCM ciphertext, tampered IV, invalid IV length, and wrong key", async () => {
    const a = await generateKeyPair();
    const b = await generateKeyPair();
    const c = await generateKeyPair();

    const sharedAB = await deriveSharedSecret(a.privateKey, b.publicKey);
    const sharedAC = await deriveSharedSecret(a.privateKey, c.publicKey);

    const encrypted = await encrypt(sharedAB, JSON.stringify({ ok: true }));

    // Tampered ciphertext bit flip
    const tamperedCipher = new Uint8Array(encrypted.cipherText.slice(0));
    tamperedCipher[0] = (tamperedCipher[0] ?? 0) ^ 0xff;
    await expect(
      decrypt(sharedAB, { iv: encrypted.iv, cipherText: tamperedCipher }),
    ).rejects.toThrow();

    // Tampered IV bit flip
    const tamperedIv = new Uint8Array(encrypted.iv);
    tamperedIv[0] = (tamperedIv[0] ?? 0) ^ 0x01;
    await expect(
      decrypt(sharedAB, { iv: tamperedIv, cipherText: encrypted.cipherText }),
    ).rejects.toThrow();

    // Wrong IV length
    await expect(
      decrypt(sharedAB, {
        iv: new Uint8Array(16),
        cipherText: encrypted.cipherText,
      }),
    ).rejects.toThrow(/IV length/i);

    // Wrong shared secret
    await expect(decrypt(sharedAC, encrypted)).rejects.toThrow();
  });

  it("rejects malformed hex strings and serializes Error properties cleanly", async () => {
    expect(() => hexStringToUint8Array("")).toThrow();
    expect(() => hexStringToUint8Array("abc")).toThrow();
    expect(() => hexStringToUint8Array("zzzz")).toThrow();

    const a = await generateKeyPair();
    const b = await generateKeyPair();
    const secret = await deriveSharedSecret(a.privateKey, b.publicKey);
    const rpcErr = new ProviderRpcError(4001, "Rejected");
    const enc = await encryptContent({ error: rpcErr }, secret);
    const dec = await decryptContent<{
      error: { code: number; message: string };
    }>(enc, secret);
    expect(dec).toEqual({ error: { code: 4001, message: "Rejected" } });
  });
});

describe("PopupCommunicator security invariants", () => {
  it("pins keysUrl strictly to https://keys.coinbase.com", () => {
    expect(parseTrustedKeysUrl(DEFAULT_KEYS_URL).origin).toBe(
      TRUSTED_KEYS_ORIGIN,
    );
    expect(parseTrustedKeysUrl("https://keys.coinbase.com/connect").href).toBe(
      "https://keys.coinbase.com/connect",
    );

    const untrusted = [
      "https://evil.example/connect",
      "https://keys.coinbase.com.evil.com/connect",
      "http://keys.coinbase.com/connect",
      "https://user:pass@keys.coinbase.com/connect",
      "javascript:alert(1)",
      "not-a-url",
    ];
    for (const url of untrusted) {
      expect(() => parseTrustedKeysUrl(url)).toThrow();
    }
  });

  it("performs zero popups, listeners, or network fetches on instantiation", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    activeBrowserEnv = installMockBrowser();

    const communicator = new PopupCommunicator({
      metadata: { appName: "Heartdapp", appLogoUrl: null, appChainIds: [1] },
    });
    expect(communicator).toBeDefined();
    expect(activeBrowserEnv.openCalls).toHaveLength(0);
    expect(activeBrowserEnv.messageListeners.size).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects messages from spoofed origins, wrong event.source, and mismatched requestIds", async () => {
    const popupRef: { current: SimulatedPopup | null } = { current: null };
    activeBrowserEnv = installMockBrowser((popup, env) => {
      popupRef.current = popup;
      queueMicrotask(() => {
        // Spoofed PopupLoaded from wrong origins and wrong source must be ignored
        env.dispatchMessage(
          { id: "spoof-1", event: "PopupLoaded" },
          "https://evil.example",
          popup,
        );
        env.dispatchMessage(
          { id: "spoof-2", event: "PopupLoaded" },
          "https://keys.coinbase.com.evil.com",
          popup,
        );
        env.dispatchMessage(
          { id: "spoof-3", event: "PopupLoaded" },
          "http://keys.coinbase.com",
          popup,
        );
        env.dispatchMessage(
          { id: "spoof-4", event: "PopupLoaded" },
          TRUSTED_KEYS_ORIGIN,
          { otherWindow: true },
        );
        // Legitimate PopupLoaded from pinned origin and exact popup window
        env.dispatchMessage(
          { id: "real-load", event: "PopupLoaded" },
          TRUSTED_KEYS_ORIGIN,
          popup,
        );
      });
    });

    const communicator = new PopupCommunicator({
      metadata: { appName: "Heartdapp", appLogoUrl: null, appChainIds: [1] },
      preference: { options: "all", telemetry: true },
      popupPollIntervalMs: 20,
    });

    const responsePromise = communicator.postRequestAndWaitForResponse<{
      requestId: string;
      data: string;
    }>({
      id: "req-42",
      data: "hello",
    });

    // Wait for popup loaded + request posted
    await vi.waitFor(() => {
      expect(popupRef.current?.receivedMessages.length).toBeGreaterThanOrEqual(
        2,
      );
    });

    // Verify config ack forced telemetry: false and options: "smartWalletOnly"
    const configAck = popupRef.current?.receivedMessages[0];
    expect(configAck?.targetOrigin).toBe(TRUSTED_KEYS_ORIGIN);
    expect(configAck?.data).toMatchObject({
      requestId: "real-load",
      data: {
        preference: { options: "smartWalletOnly", telemetry: false },
      },
    });

    // Dispatch spoofed responses with matching requestId
    activeBrowserEnv.dispatchMessage(
      { requestId: "req-42", data: "evil-origin" },
      "https://evil.example",
      popupRef.current,
    );
    activeBrowserEnv.dispatchMessage(
      { requestId: "req-42", data: "evil-subdomain" },
      "https://keys.coinbase.com.evil.com",
      popupRef.current,
    );
    activeBrowserEnv.dispatchMessage(
      { requestId: "req-42", data: "wrong-source" },
      TRUSTED_KEYS_ORIGIN,
      { fakeSource: true },
    );
    activeBrowserEnv.dispatchMessage(
      { requestId: "req-42", data: "null-source" },
      TRUSTED_KEYS_ORIGIN,
      null,
    );
    // Valid origin & source, wrong correlation ID
    activeBrowserEnv.dispatchMessage(
      { requestId: "req-999", data: "wrong-id" },
      TRUSTED_KEYS_ORIGIN,
      popupRef.current,
    );

    // Now send the real correlated response
    activeBrowserEnv.dispatchMessage(
      { requestId: "req-42", data: "legitimate" },
      TRUSTED_KEYS_ORIGIN,
      popupRef.current,
    );

    const response = await responsePromise;
    expect(response).toEqual({ requestId: "req-42", data: "legitimate" });

    communicator.disconnect();
    expect(activeBrowserEnv.messageListeners.size).toBe(0);
  });

  it("rejects with code 4001 and cleans up listeners when popup is closed by user", async () => {
    const popupRef: { current: SimulatedPopup | null } = { current: null };
    activeBrowserEnv = installMockBrowser((popup, env) => {
      popupRef.current = popup;
      queueMicrotask(() => {
        env.dispatchMessage(
          { id: "loaded-1", event: "PopupLoaded" },
          TRUSTED_KEYS_ORIGIN,
          popup,
        );
      });
    });

    const communicator = new PopupCommunicator({
      metadata: { appName: "Heartdapp", appLogoUrl: null, appChainIds: [1] },
      popupPollIntervalMs: 15,
    });

    const pending = communicator.postRequestAndWaitForResponse({
      id: "req-close",
    });

    await vi.waitFor(() => {
      expect(popupRef.current?.receivedMessages.length).toBeGreaterThanOrEqual(
        2,
      );
    });
    expect(activeBrowserEnv.messageListeners.size).toBeGreaterThan(0);

    // Simulate user closing the popup window directly
    if (popupRef.current) {
      popupRef.current.closed = true;
    }

    await expect(pending).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof CommunicatorRpcError &&
        error.code === USER_REJECTED_ERROR_CODE
      );
    });

    expect(activeBrowserEnv.messageListeners.size).toBe(0);
  });

  it("rejects with code 4001 on PopupUnload and cleans up listeners", async () => {
    const popupRef: { current: SimulatedPopup | null } = { current: null };
    activeBrowserEnv = installMockBrowser((popup, env) => {
      popupRef.current = popup;
      queueMicrotask(() => {
        env.dispatchMessage(
          { id: "loaded-1", event: "PopupLoaded" },
          TRUSTED_KEYS_ORIGIN,
          popup,
        );
      });
    });

    const communicator = new PopupCommunicator({
      metadata: { appName: "Heartdapp", appLogoUrl: null, appChainIds: [1] },
      popupPollIntervalMs: 1000,
    });

    const pending = communicator.postRequestAndWaitForResponse({
      id: "req-unload",
    });

    await vi.waitFor(() => {
      expect(popupRef.current?.receivedMessages.length).toBeGreaterThanOrEqual(
        2,
      );
    });

    activeBrowserEnv.dispatchMessage(
      { event: "PopupUnload" },
      TRUSTED_KEYS_ORIGIN,
      popupRef.current,
    );

    await expect(pending).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof CommunicatorRpcError &&
        error.code === USER_REJECTED_ERROR_CODE,
    );
    expect(activeBrowserEnv.messageListeners.size).toBe(0);
  });

  it("handles blocked popups cleanly without leaking listeners", async () => {
    activeBrowserEnv = installMockBrowser(undefined, { blockPopup: true });
    const communicator = new PopupCommunicator({
      metadata: { appName: "Heartdapp", appLogoUrl: null, appChainIds: [1] },
    });

    await expect(communicator.waitForPopupLoaded()).rejects.toThrow(/blocked/i);
    expect(activeBrowserEnv.messageListeners.size).toBe(0);
  });
});

describe("CoinbaseSmartWalletProvider", () => {
  it("completes handshake, stores only non-sensitive state, handles local & encrypted RPC, and wipes on disconnect", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const sim = await createSimulatedKeysPopup({
      onRpc(action) {
        if (action.method === "personal_sign") {
          return { value: "0xdeadbeef" };
        }
        if (action.method === "wallet_switchEthereumChain") {
          return { value: null };
        }
        if (action.method === "wallet_addEthereumChain") {
          return { value: null };
        }
        return { value: null };
      },
    });
    activeBrowserEnv = sim.env;

    const storage = new MockStorage();
    const provider = new CoinbaseSmartWalletProvider({
      appName: "Heartdapp",
      appChainIds: [1, 369],
      storage,
      popupPollIntervalMs: 50,
    });

    // Zero popups or fetches before user interaction
    expect(sim.env.openCalls).toHaveLength(0);
    expect(await provider.request({ method: "eth_accounts" })).toEqual([]);
    expect(await provider.request({ method: "eth_chainId" })).toBe("0x1");
    expect(sim.env.openCalls).toHaveLength(0);

    // Unauthorized RPC before connect fails with 4100
    await expect(
      provider.request({
        method: "personal_sign",
        params: ["0x01", TEST_ACCOUNT],
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ProviderRpcError &&
        err.code === PROVIDER_ERROR_CODES.unauthorized,
    );

    const connectEvents: unknown[] = [];
    const accountEvents: string[][] = [];
    const chainEvents: string[] = [];
    const disconnectEvents: unknown[] = [];
    provider.on("connect", (info) => connectEvents.push(info));
    provider.on("accountsChanged", (accts) => accountEvents.push(accts));
    provider.on("chainChanged", (chainId) => chainEvents.push(chainId));
    provider.on("disconnect", (err) => disconnectEvents.push(err));

    const accounts = await provider.request<string[]>({
      method: "eth_requestAccounts",
    });
    expect(accounts).toEqual([TEST_ACCOUNT]);
    expect(connectEvents).toEqual([{ chainId: "0x1" }]);
    expect(accountEvents).toEqual([[TEST_ACCOUNT]]);

    // Verify popup URL is pinned to keys.coinbase.com and telemetry is false
    expect(sim.env.openCalls).toHaveLength(1);
    expect(sim.env.openCalls[0]?.url.startsWith(`${DEFAULT_KEYS_URL}?`)).toBe(
      true,
    );
    expect(sim.getConfigAck()).toMatchObject({
      data: {
        preference: { options: "smartWalletOnly", telemetry: false },
      },
    });

    // Verify storage holds ONLY non-sensitive state (never private keys)
    const storedKeys = [...storage.map.keys()];
    expect(storedKeys).toContain("heartdapp:cbw:accounts");
    expect(storedKeys).toContain("heartdapp:cbw:activeChain");
    expect(storedKeys).toContain("heartdapp:cbw:peerPublicKey");
    expect(storedKeys.some((key) => /private/i.test(key))).toBe(false);
    expect(storage.getItem("heartdapp:cbw:peerPublicKey")).toBe(
      sim.walletPublicKeyHex,
    );

    // Local chain switch (369 was advertised in handshake data.chains -> no encrypted RPC needed)
    await expect(
      provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: "0x171" }],
      }),
    ).resolves.toBeNull();
    expect(await provider.request({ method: "eth_chainId" })).toBe("0x171");
    expect(chainEvents).toEqual(["0x171"]);
    expect(sim.decryptedRequests).toHaveLength(0);

    // Encrypted RPC forwarding (personal_sign)
    const sig = await provider.request<string>({
      method: "personal_sign",
      params: ["0x68656c6c6f", TEST_ACCOUNT],
    });
    expect(sig).toBe("0xdeadbeef");
    expect(sim.decryptedRequests).toHaveLength(1);
    expect(sim.decryptedRequests[0]).toEqual({
      action: {
        method: "personal_sign",
        params: ["0x68656c6c6f", TEST_ACCOUNT],
      },
      chainId: 369,
    });

    // Uncached chain switch forwards encrypted RPC and updates chainId
    await expect(
      provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: "0x2105" }],
      }),
    ).resolves.toBeNull();
    expect(await provider.request({ method: "eth_chainId" })).toBe("0x2105");
    expect(chainEvents).toEqual(["0x171", "0x2105"]);

    // wallet_addEthereumChain forwards encrypted RPC and updates chainId
    await expect(
      provider.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: "0xa",
            chainName: "Optimism",
            rpcUrls: ["https://optimism.example"],
          },
        ],
      }),
    ).resolves.toBeNull();
    expect(await provider.request({ method: "eth_chainId" })).toBe("0xa");

    // wallet_getCapabilities supports optional chain filter
    const caps = await provider.request({
      method: "wallet_getCapabilities",
      params: [TEST_ACCOUNT, ["0x1"]],
    });
    expect(caps).toEqual({ "0x1": { atomicBatch: { supported: true } } });

    // Rehydration in a fresh provider instance (simulating page reload with non-sensitive storage)
    const reloaded = new CoinbaseSmartWalletProvider({
      appName: "Heartdapp",
      appChainIds: [1, 369],
      storage,
      popupPollIntervalMs: 50,
    });
    expect(await reloaded.request({ method: "eth_accounts" })).toEqual([
      TEST_ACCOUNT,
    ]);
    expect(await reloaded.request({ method: "eth_chainId" })).toBe("0xa");
    const sigAfterReload = await reloaded.request<string>({
      method: "personal_sign",
      params: ["0x1234", TEST_ACCOUNT],
    });
    expect(sigAfterReload).toBe("0xdeadbeef");
    reloaded.close();

    // Disconnect wipes all stored keys & session and emits disconnect
    await provider.disconnect();
    expect(storage.map.size).toBe(0);
    expect(await provider.request({ method: "eth_accounts" })).toEqual([]);
    expect(await provider.request({ method: "eth_chainId" })).toBe("0x1");
    expect(disconnectEvents).toHaveLength(1);
    expect(sim.env.messageListeners.size).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects tampered AES-GCM ciphertext during handshake without persisting session", async () => {
    const sim = await createSimulatedKeysPopup({
      tamperHandshakeCiphertext: true,
    });
    activeBrowserEnv = sim.env;

    const storage = new MockStorage();
    const provider = new CoinbaseSmartWalletProvider({
      appName: "Heartdapp",
      storage,
      popupPollIntervalMs: 50,
    });

    await expect(
      provider.request({ method: "eth_requestAccounts" }),
    ).rejects.toThrow();

    expect(storage.map.size).toBe(0);
    expect(await provider.request({ method: "eth_accounts" })).toEqual([]);
    provider.close();
  });

  it("rejects tampered AES-GCM ciphertext during encrypted RPC forwarding", async () => {
    const sim = await createSimulatedKeysPopup({
      tamperRpcCiphertext: true,
    });
    activeBrowserEnv = sim.env;

    const storage = new MockStorage();
    const provider = new CoinbaseSmartWalletProvider({
      appName: "Heartdapp",
      storage,
      popupPollIntervalMs: 50,
    });

    await provider.request({ method: "eth_requestAccounts" });
    await expect(
      provider.request({
        method: "personal_sign",
        params: ["0x68656c6c6f", TEST_ACCOUNT],
      }),
    ).rejects.toThrow();

    await provider.disconnect();
  });

  it("rejects unsupported methods and works safely during SSR (window undefined)", async () => {
    const originalWindow = (globalThis as { window?: unknown }).window;
    delete (globalThis as { window?: unknown }).window;
    try {
      const provider = new CoinbaseSmartWalletProvider({
        appName: "Heartdapp",
        appChainIds: [369],
        storage: new MockStorage(),
      });
      expect(await provider.request({ method: "eth_accounts" })).toEqual([]);
      expect(await provider.request({ method: "eth_chainId" })).toBe("0x171");
      await expect(
        provider.request({ method: "eth_sign", params: [] }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ProviderRpcError &&
          err.code === PROVIDER_ERROR_CODES.unsupportedMethod,
      );
      await expect(
        provider.request({ method: "eth_requestAccounts" }),
      ).rejects.toThrow(/browser window/i);
    } finally {
      if (originalWindow !== undefined) {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
    }
  });
});

describe("coinbaseWallet wagmi connector", () => {
  it("exposes exact wagmi metadata and validates untrusted keysUrl up front", () => {
    const params: CoinbaseWalletParameters = {
      appName: "Heartdapp",
      preference: { options: "all", telemetry: false },
    };
    const connectorFn: CreateConnectorFn = coinbaseWallet(params);
    expect(coinbaseWallet.type).toBe("coinbaseWallet");

    const wagmiConfig = createConfig({
      chains: [ETHEREUM_CHAIN, PULSECHAIN],
      connectors: [connectorFn],
      transports: {
        [ETHEREUM_CHAIN.id]: http(),
        [PULSECHAIN.id]: http(),
      },
    });

    const connector = wagmiConfig.connectors[0];
    expect(connector).toBeDefined();
    expect(connector?.id).toBe("coinbaseWalletSDK");
    expect(connector?.name).toBe("Coinbase Wallet");
    expect(connector?.type).toBe("coinbaseWallet");
    expect(connector?.rdns).toBe("com.coinbase.wallet");

    expect(() =>
      coinbaseWallet({ keysUrl: "https://evil.example/connect" }),
    ).toThrow(/Untrusted/);
    expect(() =>
      coinbaseWallet({
        preference: { keysUrl: "https://keys.coinbase.com.evil.com/connect" },
      }),
    ).toThrow(/Untrusted/);
  });

  it("runs full wagmi lifecycle: connect, getAccounts, getChainId, switchChain (with 4902 addChain fallback), and disconnect", async () => {
    const sim = await createSimulatedKeysPopup({
      accounts: [TEST_ACCOUNT.toLowerCase()],
      chains: { "1": "https://ethereum.example" },
      onRpc(action) {
        if (action.method === "wallet_switchEthereumChain") {
          const params = action.params as Array<{ chainId: string }>;
          if (params[0]?.chainId === "0x171") {
            return {
              error: { code: 4902, message: "Unrecognized chain ID." },
            };
          }
          return { value: null };
        }
        if (action.method === "wallet_addEthereumChain") {
          return { value: null };
        }
        return { value: null };
      },
    });
    activeBrowserEnv = sim.env;

    const storage = new MockStorage();
    const wagmiConfig = createConfig({
      chains: [ETHEREUM_CHAIN, PULSECHAIN, BASE_CHAIN],
      connectors: [
        coinbaseWallet({
          appName: "Heartdapp",
          preference: { options: "all", telemetry: false },
          storage,
          popupPollIntervalMs: 25,
        }),
      ],
      transports: {
        [ETHEREUM_CHAIN.id]: http(),
        [PULSECHAIN.id]: http(),
        [BASE_CHAIN.id]: http(),
      },
    });

    const connector = wagmiConfig.connectors[0];
    if (!connector) throw new Error("Missing connector");

    expect(await connector.isAuthorized()).toBe(false);
    expect(await connector.getAccounts()).toEqual([]);
    expect(await connector.getChainId()).toBe(1);
    expect(sim.env.openCalls).toHaveLength(0);

    // Connect
    const connected = await connector.connect();
    expect(connected).toEqual({
      accounts: [TEST_ACCOUNT],
      chainId: 1,
    });
    expect(await connector.isAuthorized()).toBe(true);
    expect(await connector.getAccounts()).toEqual([TEST_ACCOUNT]);
    expect(await connector.getChainId()).toBe(1);

    // Re-connect with withCapabilities returns capability entries
    const withCaps = await connector.connect({ withCapabilities: true });
    expect(withCaps).toEqual({
      accounts: [{ address: TEST_ACCOUNT, capabilities: {} }],
      chainId: 1,
    });

    // Switch to PulseChain triggers 4902 -> automatic wallet_addEthereumChain fallback
    const switchedToPulse = await connector.switchChain?.({
      chainId: PULSECHAIN.id,
    });
    expect(switchedToPulse?.id).toBe(PULSECHAIN.id);
    expect(await connector.getChainId()).toBe(PULSECHAIN.id);
    expect(sim.decryptedRequests.map((entry) => entry.action.method)).toEqual([
      "wallet_switchEthereumChain",
      "wallet_addEthereumChain",
    ]);

    // Switch to Base succeeds directly
    const switchedToBase = await connector.switchChain?.({
      chainId: BASE_CHAIN.id,
    });
    expect(switchedToBase?.id).toBe(BASE_CHAIN.id);
    expect(await connector.getChainId()).toBe(BASE_CHAIN.id);

    // Switch to unconfigured chain throws SwitchChainError
    await expect(
      connector.switchChain?.({ chainId: 999_999 }),
    ).rejects.toBeInstanceOf(SwitchChainError);

    // AccountsChanged / chainChanged events emit through wagmi emitter
    const emitted: Array<{ type: string; data?: unknown }> = [];
    const onChange = (data: unknown) => emitted.push({ type: "change", data });
    const onDisc = () => emitted.push({ type: "disconnect" });
    connector.emitter.on("change", onChange);
    connector.emitter.on("disconnect", onDisc);

    const provider =
      (await connector.getProvider()) as CoinbaseSmartWalletProvider;
    provider.emit("accountsChanged", [TEST_ACCOUNT_2]);
    provider.emit("chainChanged", "0x1");
    expect(emitted).toContainEqual({
      type: "change",
      data: { accounts: [TEST_ACCOUNT_2], uid: connector.uid },
    });
    expect(emitted).toContainEqual({
      type: "change",
      data: { chainId: 1, uid: connector.uid },
    });

    // Empty accountsChanged triggers wagmi disconnect emission
    provider.emit("accountsChanged", []);
    expect(emitted).toContainEqual({ type: "disconnect", data: undefined });

    // Disconnect cleans up storage, provider, and listeners
    await connector.disconnect();
    expect(await connector.isAuthorized()).toBe(false);
    expect(await connector.getAccounts()).toEqual([]);
    expect(storage.map.size).toBe(0);
    expect(sim.env.messageListeners.size).toBe(0);
  });

  it("maps popup close during connect to viem UserRejectedRequestError (code 4001)", async () => {
    const popupRef: { current: SimulatedPopup | null } = { current: null };
    activeBrowserEnv = installMockBrowser((popup, env) => {
      popupRef.current = popup;
      queueMicrotask(() => {
        env.dispatchMessage(
          { id: "loaded-reject", event: "PopupLoaded" },
          TRUSTED_KEYS_ORIGIN,
          popup,
        );
      });
    });

    const wagmiConfig = createConfig({
      chains: [ETHEREUM_CHAIN],
      connectors: [
        coinbaseWallet({
          appName: "Heartdapp",
          storage: new MockStorage(),
          popupPollIntervalMs: 15,
        }),
      ],
      transports: { [ETHEREUM_CHAIN.id]: http() },
    });

    const connector = wagmiConfig.connectors[0];
    if (!connector) throw new Error("Missing connector");

    const connectPromise = connector.connect();

    await vi.waitFor(() => {
      expect(popupRef.current?.receivedMessages.length).toBeGreaterThanOrEqual(
        2,
      );
    });

    if (popupRef.current) {
      popupRef.current.closed = true;
    }

    await expect(connectPromise).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UserRejectedRequestError &&
        error.code === USER_REJECTED_ERROR_CODE,
    );
    expect(activeBrowserEnv.messageListeners.size).toBe(0);
  });
});
