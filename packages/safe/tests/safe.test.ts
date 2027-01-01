import {
  type CreateConnectorFn,
  createConfig,
  createStorage,
  http,
  ProviderNotFoundError,
} from "@wagmi/core";
import { getAddress } from "viem";
import { mainnet } from "viem/chains";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_ALLOWED_DOMAINS,
  ProviderRpcError,
  SAFE_SDK_VERSION,
  SafeAppsProvider,
  SafeCommunicator,
  type SafeInfo,
  type SafeRequest,
  SafeRequestTimeoutError,
  safe,
} from "../src/index.js";

const SAFE_ORIGIN = "https://app.safe.global";
const LOWERCASE_SAFE_ADDRESS = "0x1234567890abcdef1234567890abcdef12345678";
const CHECKSUM_SAFE_ADDRESS = getAddress(LOWERCASE_SAFE_ADDRESS);
const OTHER_ADDRESS = getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdefabcd");
const SAFE_TX_HASH =
  "0x1111111111111111111111111111111111111111111111111111111111111111";
const ONCHAIN_TX_HASH =
  "0x2222222222222222222222222222222222222222222222222222222222222222";

const DEFAULT_SAFE_INFO: SafeInfo = {
  safeAddress: LOWERCASE_SAFE_ADDRESS,
  chainId: 1,
  threshold: 2,
  owners: [OTHER_ADDRESS],
  isReadOnly: false,
};

interface PostedMessage {
  readonly data: SafeRequest;
  readonly targetOrigin: string;
}

interface MockMessageEventInit {
  readonly data: unknown;
  readonly origin: string;
  readonly source: unknown;
}

interface MockIframeOptions {
  readonly inIframe?: boolean;
  readonly referrer?: string;
  readonly ancestorOrigins?: readonly string[];
  readonly onPostMessage?: (
    request: SafeRequest,
    targetOrigin: string,
    reply: (
      payload: Record<string, unknown>,
      override?: { origin?: string; source?: unknown },
    ) => void,
  ) => void;
}

interface MockIframeHarness {
  readonly window: Window;
  readonly parent: Window;
  readonly postedMessages: PostedMessage[];
  readonly listenerCount: () => number;
  readonly dispatchMessage: (init: MockMessageEventInit) => void;
}

function createMockIframe(options: MockIframeOptions = {}): MockIframeHarness {
  const inIframe = options.inIframe ?? true;
  const listeners = new Set<(event: MessageEvent) => void>();
  const postedMessages: PostedMessage[] = [];

  const dispatchMessage = (init: MockMessageEventInit) => {
    const event = {
      data: init.data,
      origin: init.origin,
      source: init.source,
    } as MessageEvent;
    for (const listener of Array.from(listeners)) {
      listener(event);
    }
  };

  const parentObj = {
    postMessage(data: unknown, targetOrigin: string) {
      const request = data as SafeRequest;
      postedMessages.push({ data: request, targetOrigin });
      if (options.onPostMessage) {
        const reply = (
          payload: Record<string, unknown>,
          override?: { origin?: string; source?: unknown },
        ) => {
          queueMicrotask(() => {
            dispatchMessage({
              data: payload,
              origin: override?.origin ?? SAFE_ORIGIN,
              source:
                override && "source" in override ? override.source : parentObj,
            });
          });
        };
        options.onPostMessage(request, targetOrigin, reply);
      }
    },
  } as unknown as Window;

  const mockDocument = {
    referrer: options.referrer ?? "",
  } as unknown as Document;

  const mockLocation = (options.ancestorOrigins !== undefined
    ? { ancestorOrigins: options.ancestorOrigins }
    : {}) as unknown as Location;

  const winObj: Record<string, unknown> = {
    document: mockDocument,
    location: mockLocation,
    dispatchEvent() {
      return true;
    },
    addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
    ) {
      if (type === "message" && typeof listener === "function") {
        listeners.add(listener as (event: MessageEvent) => void);
      }
    },
    removeEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
    ) {
      if (type === "message" && typeof listener === "function") {
        listeners.delete(listener as (event: MessageEvent) => void);
      }
    },
  };

  const mockWindow = winObj as unknown as Window;
  winObj.parent = inIframe ? parentObj : mockWindow;

  vi.stubGlobal("window", mockWindow);
  vi.stubGlobal("document", mockDocument);

  return {
    window: mockWindow,
    parent: parentObj,
    postedMessages,
    listenerCount: () => listeners.size,
    dispatchMessage,
  };
}

function createMemoryStorage() {
  const backing = new Map<string, string>();
  return createStorage({
    storage: {
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, value) => {
        backing.set(key, value);
      },
      removeItem: (key) => {
        backing.delete(key);
      },
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SafeCommunicator protocol & security", () => {
  it("defaults allowedDomains to app.safe.global and round-trips getSafeInfo without '*'", async () => {
    const harness = createMockIframe({
      onPostMessage(request, _targetOrigin, reply) {
        if (request.method === "getSafeInfo") {
          reply({
            id: request.id,
            success: true,
            version: "1.0.0",
            data: DEFAULT_SAFE_INFO,
          });
        }
      },
    });

    const communicator = new SafeCommunicator();
    const response = await communicator.send<SafeInfo>(
      "getSafeInfo",
      undefined,
    );

    expect(DEFAULT_ALLOWED_DOMAINS).toHaveLength(1);
    expect(response.success).toBe(true);
    expect(response.data).toEqual(DEFAULT_SAFE_INFO);
    expect(communicator.parentOrigin).toBe(SAFE_ORIGIN);
    expect(communicator.pendingCount).toBe(0);

    expect(harness.postedMessages).toHaveLength(1);
    const posted = harness.postedMessages[0];
    expect(posted?.targetOrigin).toBe(SAFE_ORIGIN);
    expect(posted?.targetOrigin).not.toBe("*");
    expect(posted?.data.method).toBe("getSafeInfo");
    expect(posted?.data.env.sdkVersion).toBe(SAFE_SDK_VERSION);
    expect(posted?.data.id.length).toBeGreaterThan(0);

    communicator.destroy();
    expect(harness.listenerCount()).toBe(0);
  });

  it("rejects spoofed event.origin values", async () => {
    const spoofedOrigins = [
      "https://evil.example",
      "https://app.safe.global.evil.com",
      "https://evil.app.safe.global",
      "http://app.safe.global",
      "https://appXsafeXglobal",
      "null",
      "",
    ];

    const harness = createMockIframe({
      onPostMessage(request, _targetOrigin, reply) {
        for (const origin of spoofedOrigins) {
          reply(
            {
              id: request.id,
              success: true,
              version: "1.0.0",
              data: DEFAULT_SAFE_INFO,
            },
            { origin },
          );
        }
      },
    });

    const communicator = new SafeCommunicator({ defaultTimeoutMs: 25 });
    await expect(
      communicator.send("getSafeInfo", undefined),
    ).rejects.toBeInstanceOf(SafeRequestTimeoutError);

    expect(communicator.pendingCount).toBe(0);
    expect(communicator.parentOrigin).toBeUndefined();
    communicator.destroy();
    expect(harness.listenerCount()).toBe(0);
  });

  it("rejects messages with wrong event.source even from allowed origin", async () => {
    const harness = createMockIframe({
      onPostMessage(request, _targetOrigin, reply) {
        // Spoofed sibling frame / window itself
        reply(
          {
            id: request.id,
            success: true,
            version: "1.0.0",
            data: DEFAULT_SAFE_INFO,
          },
          { origin: SAFE_ORIGIN, source: {} },
        );
        reply(
          {
            id: request.id,
            success: true,
            version: "1.0.0",
            data: DEFAULT_SAFE_INFO,
          },
          { origin: SAFE_ORIGIN, source: harness.window },
        );
      },
    });

    const communicator = new SafeCommunicator({ defaultTimeoutMs: 25 });
    await expect(
      communicator.send("getSafeInfo", undefined),
    ).rejects.toBeInstanceOf(SafeRequestTimeoutError);

    expect(communicator.pendingCount).toBe(0);
    communicator.destroy();
    expect(harness.listenerCount()).toBe(0);
  });

  it("fails closed when allowedDomains is empty", async () => {
    const harness = createMockIframe();
    const communicator = new SafeCommunicator({ allowedDomains: [] });

    expect(harness.listenerCount()).toBe(0);
    expect(communicator.isAllowedOrigin(SAFE_ORIGIN)).toBe(false);
    await expect(communicator.send("getSafeInfo", undefined)).rejects.toThrow(
      /allowed domain/i,
    );
    expect(harness.postedMessages).toHaveLength(0);
    communicator.destroy();
  });

  it("fails closed when not running inside an iframe", async () => {
    const harness = createMockIframe({ inIframe: false });
    const communicator = new SafeCommunicator();

    expect(harness.listenerCount()).toBe(0);
    await expect(communicator.send("getSafeInfo", undefined)).rejects.toThrow(
      /iframe context/i,
    );
    expect(harness.postedMessages).toHaveLength(0);
    communicator.destroy();
  });

  it("fails closed when window is undefined (SSR)", async () => {
    vi.stubGlobal("window", undefined);
    const communicator = new SafeCommunicator();
    await expect(communicator.send("getSafeInfo", undefined)).rejects.toThrow(
      /iframe context/i,
    );
    communicator.destroy();
  });

  it("fails closed when ancestorOrigins reports an untrusted parent", async () => {
    const harness = createMockIframe({
      ancestorOrigins: ["https://evil.example"],
    });
    const communicator = new SafeCommunicator();

    await expect(communicator.send("getSafeInfo", undefined)).rejects.toThrow(
      /trusted Safe parent origin/i,
    );
    expect(harness.postedMessages).toHaveLength(0);
    communicator.destroy();
  });

  it("uses validated document.referrer for wildcard allowedDomains and fails closed without one", async () => {
    const wildcard = [/^https:\/\/[a-z0-9-]+\.safe\.global$/];

    // Without referrer or ancestorOrigins: fail closed (never uses "*")
    const harnessNoRef = createMockIframe();
    const commNoRef = new SafeCommunicator({ allowedDomains: wildcard });
    await expect(commNoRef.send("getSafeInfo", undefined)).rejects.toThrow(
      /trusted Safe parent origin/i,
    );
    expect(harnessNoRef.postedMessages).toHaveLength(0);
    commNoRef.destroy();

    // With matching referrer: posts to exact referrer origin
    const stagingOrigin = "https://staging.safe.global";
    const harnessWithRef = createMockIframe({
      referrer: `${stagingOrigin}/apps/open?appUrl=https://heartdapp.com`,
      onPostMessage(request, _targetOrigin, reply) {
        reply(
          {
            id: request.id,
            success: true,
            version: "1.0.0",
            data: DEFAULT_SAFE_INFO,
          },
          { origin: stagingOrigin },
        );
      },
    });
    const commWithRef = new SafeCommunicator({ allowedDomains: wildcard });
    const res = await commWithRef.send<SafeInfo>("getSafeInfo", undefined);
    expect(res.data).toEqual(DEFAULT_SAFE_INFO);
    expect(harnessWithRef.postedMessages[0]?.targetOrigin).toBe(stagingOrigin);
    commWithRef.destroy();

    // With matching ancestorOrigins: posts to exact ancestor origin
    const harnessWithAncestor = createMockIframe({
      ancestorOrigins: [stagingOrigin],
      onPostMessage(request, _targetOrigin, reply) {
        reply(
          {
            id: request.id,
            success: true,
            version: "1.0.0",
            data: DEFAULT_SAFE_INFO,
          },
          { origin: stagingOrigin },
        );
      },
    });
    const commWithAncestor = new SafeCommunicator({ allowedDomains: wildcard });
    const ancestorRes = await commWithAncestor.send<SafeInfo>(
      "getSafeInfo",
      undefined,
    );
    expect(ancestorRes.data).toEqual(DEFAULT_SAFE_INFO);
    expect(harnessWithAncestor.postedMessages[0]?.targetOrigin).toBe(
      stagingOrigin,
    );
    commWithAncestor.destroy();
  });

  it("locks verifiedParentOrigin after first valid response across multiple allowedDomains", async () => {
    const secondOrigin = "https://staging.safe.global";
    let callCount = 0;
    const harness = createMockIframe({
      onPostMessage(request, targetOrigin, reply) {
        if (targetOrigin === SAFE_ORIGIN) {
          callCount += 1;
          if (callCount === 1) {
            reply(
              {
                id: request.id,
                success: true,
                version: "1.0.0",
                data: DEFAULT_SAFE_INFO,
              },
              { origin: SAFE_ORIGIN },
            );
          } else {
            // Try replying from the second origin after locking to SAFE_ORIGIN
            reply(
              {
                id: request.id,
                success: true,
                version: "1.0.0",
                data: "0x1",
              },
              { origin: secondOrigin },
            );
          }
        }
      },
    });

    const communicator = new SafeCommunicator({
      allowedDomains: [
        /^https:\/\/app\.safe\.global$/,
        /^https:\/\/staging\.safe\.global$/,
      ],
      defaultTimeoutMs: 25,
    });

    await communicator.send("getSafeInfo", undefined);
    expect(communicator.parentOrigin).toBe(SAFE_ORIGIN);
    // Initial handshake posted to each exact allowed origin (2), never "*"
    expect(harness.postedMessages.map((m) => m.targetOrigin)).toEqual([
      SAFE_ORIGIN,
      secondOrigin,
    ]);

    // Subsequent call posts ONLY to the locked SAFE_ORIGIN and rejects replies from secondOrigin
    await expect(
      communicator.send("rpcCall", { call: "eth_gasPrice", params: [] }),
    ).rejects.toBeInstanceOf(SafeRequestTimeoutError);
    expect(harness.postedMessages.slice(2).map((m) => m.targetOrigin)).toEqual([
      SAFE_ORIGIN,
    ]);

    communicator.destroy();
  });

  it("rejects on success: false, ignores mismatched IDs & v0 protocol, and cleans up on destroy", async () => {
    const harness = createMockIframe({
      onPostMessage(request, _targetOrigin, reply) {
        if (request.method === "sendTransactions") {
          reply({
            id: request.id,
            success: false,
            version: "1.0.0",
            error: "User rejected transaction",
          });
        } else if (request.method === "getChainInfo") {
          // Wrong ID and v0 version should both be ignored
          reply({
            id: "non-matching-id",
            success: true,
            version: "1.0.0",
            data: { chainId: "1" },
          });
          reply({
            id: request.id,
            success: true,
            version: "0.9.0",
            data: { chainId: "1" },
          });
        }
      },
    });

    const communicator = new SafeCommunicator({ defaultTimeoutMs: 25 });

    await expect(
      communicator.send("sendTransactions", { txs: [] }),
    ).rejects.toThrow("User rejected transaction");
    expect(communicator.pendingCount).toBe(0);

    await expect(
      communicator.send("getChainInfo", undefined),
    ).rejects.toBeInstanceOf(SafeRequestTimeoutError);
    expect(communicator.pendingCount).toBe(0);

    // Pending promise is rejected and listener removed when destroyed
    const hanging = communicator.send("getEnvironmentInfo", undefined, {
      timeoutMs: 5_000,
    });
    expect(communicator.pendingCount).toBe(1);
    expect(harness.listenerCount()).toBe(1);

    communicator.destroy();
    await expect(hanging).rejects.toThrow(/destroyed/i);
    expect(communicator.pendingCount).toBe(0);
    expect(harness.listenerCount()).toBe(0);
    expect(communicator.isDestroyed).toBe(true);

    await expect(communicator.send("getSafeInfo", undefined)).rejects.toThrow(
      /destroyed/i,
    );
  });

  it("handles stateful regex flags (/g) and resists external array mutation", () => {
    const domains = [/^https:\/\/app\.safe\.global$/g];
    const communicator = new SafeCommunicator({ allowedDomains: domains });
    domains.push(/^https:\/\/evil\.example$/);

    expect(communicator.isAllowedOrigin(SAFE_ORIGIN)).toBe(true);
    expect(communicator.isAllowedOrigin(SAFE_ORIGIN)).toBe(true);
    expect(communicator.isAllowedOrigin("https://evil.example")).toBe(false);
    communicator.destroy();
  });
});

describe("SafeAppsProvider EIP-1193", () => {
  it("validates Safe address via viem getAddress and handles accounts/chainId/net_version", async () => {
    createMockIframe();
    const communicator = new SafeCommunicator();

    expect(
      () =>
        new SafeAppsProvider(
          { safeAddress: "not-an-address", chainId: 1 },
          communicator,
        ),
    ).toThrow();

    const provider = new SafeAppsProvider(
      { safeAddress: LOWERCASE_SAFE_ADDRESS, chainId: 369 },
      communicator,
    );

    expect(provider.chainId).toBe(369);
    expect(provider.safeAddress).toBe(CHECKSUM_SAFE_ADDRESS);
    expect(await provider.request({ method: "eth_accounts" })).toEqual([
      CHECKSUM_SAFE_ADDRESS,
    ]);
    expect(await provider.request({ method: "eth_requestAccounts" })).toEqual([
      CHECKSUM_SAFE_ADDRESS,
    ]);
    expect(await provider.request({ method: "eth_chainId" })).toBe("0x171");
    expect(await provider.request({ method: "net_version" })).toBe("369");

    provider.destroy();
  });

  it("forwards all standard read RPC methods via Safe rpcCall", async () => {
    const rpcPayloads: { call: string; params: readonly unknown[] }[] = [];

    createMockIframe({
      onPostMessage(request, _targetOrigin, reply) {
        if (request.method === "rpcCall") {
          const payload = request.params as {
            call: string;
            params: readonly unknown[];
          };
          rpcPayloads.push(payload);
          const data =
            payload.call === "eth_getBlockByNumber"
              ? { number: "0x1234", hash: "0xblock" }
              : payload.call === "eth_gasPrice"
                ? "0x3b9aca00"
                : payload.call === "eth_getLogs"
                  ? []
                  : "0x42";
          reply({
            id: request.id,
            success: true,
            version: "1.0.0",
            data,
          });
        }
      },
    });

    const communicator = new SafeCommunicator();
    const provider = new SafeAppsProvider(DEFAULT_SAFE_INFO, communicator);

    expect(
      await provider.request({
        method: "eth_call",
        params: [{ to: OTHER_ADDRESS, data: "0x06fdde03" }],
      }),
    ).toBe("0x42");
    expect(
      await provider.request({
        method: "eth_getBalance",
        params: [CHECKSUM_SAFE_ADDRESS],
      }),
    ).toBe("0x42");
    expect(await provider.request({ method: "eth_blockNumber" })).toBe(
      "0x1234",
    );
    expect(
      await provider.request({
        method: "eth_estimateGas",
        params: [{ to: OTHER_ADDRESS, data: "0x" }],
      }),
    ).toBe("0x42");
    expect(await provider.request({ method: "eth_gasPrice" })).toBe(
      "0x3b9aca00",
    );
    expect(
      await provider.request({
        method: "eth_getCode",
        params: [CHECKSUM_SAFE_ADDRESS],
      }),
    ).toBe("0x42");
    expect(
      await provider.request({
        method: "eth_getStorageAt",
        params: [CHECKSUM_SAFE_ADDRESS, 5],
      }),
    ).toBe("0x42");
    expect(
      await provider.request({
        method: "eth_getLogs",
        params: [{ address: CHECKSUM_SAFE_ADDRESS }],
      }),
    ).toEqual([]);
    expect(
      await provider.request({
        method: "eth_getBlockByNumber",
        params: [100],
      }),
    ).toEqual({ number: "0x1234", hash: "0xblock" });
    expect(
      await provider.request({
        method: "eth_getBlockByHash",
        params: ["0xblock"],
      }),
    ).toBe("0x42");
    expect(
      await provider.request({
        method: "eth_getTransactionCount",
        params: [CHECKSUM_SAFE_ADDRESS],
      }),
    ).toBe("0x42");

    expect(rpcPayloads).toEqual([
      {
        call: "eth_call",
        params: [{ to: OTHER_ADDRESS, data: "0x06fdde03" }, "latest"],
      },
      {
        call: "eth_getBalance",
        params: [LOWERCASE_SAFE_ADDRESS, "latest"],
      },
      {
        call: "eth_getBlockByNumber",
        params: ["latest", false],
      },
      {
        call: "eth_estimateGas",
        params: [{ to: OTHER_ADDRESS, data: "0x" }],
      },
      {
        call: "eth_gasPrice",
        params: [],
      },
      {
        call: "eth_getCode",
        params: [LOWERCASE_SAFE_ADDRESS, "latest"],
      },
      {
        call: "eth_getStorageAt",
        params: [LOWERCASE_SAFE_ADDRESS, "0x5", "latest"],
      },
      {
        call: "eth_getLogs",
        params: [{ address: CHECKSUM_SAFE_ADDRESS }],
      },
      {
        call: "eth_getBlockByNumber",
        params: ["0x64", false],
      },
      {
        call: "eth_getBlockByHash",
        params: ["0xblock", false],
      },
      {
        call: "eth_getTransactionCount",
        params: [LOWERCASE_SAFE_ADDRESS, "latest"],
      },
    ]);

    provider.destroy();
  });

  it("handles eth_sendTransaction, eth_getTransactionByHash, and eth_getTransactionReceipt", async () => {
    let executed = false;

    const harness = createMockIframe({
      onPostMessage(request, _targetOrigin, reply) {
        if (request.method === "sendTransactions") {
          reply({
            id: request.id,
            success: true,
            version: "1.0.0",
            data: { safeTxHash: SAFE_TX_HASH },
          });
        } else if (request.method === "getTxBySafeTxHash") {
          reply({
            id: request.id,
            success: true,
            version: "1.0.0",
            data: executed
              ? { txHash: ONCHAIN_TX_HASH, txStatus: "SUCCESS" }
              : { txHash: null, txStatus: "AWAITING_CONFIRMATIONS" },
          });
        } else if (request.method === "rpcCall") {
          const payload = request.params as {
            call: string;
            params: readonly unknown[];
          };
          if (payload.call === "eth_getTransactionByHash") {
            reply({
              id: request.id,
              success: true,
              version: "1.0.0",
              data: { hash: ONCHAIN_TX_HASH, from: CHECKSUM_SAFE_ADDRESS },
            });
          } else if (payload.call === "eth_getTransactionReceipt") {
            reply({
              id: request.id,
              success: true,
              version: "1.0.0",
              data: {
                transactionHash: ONCHAIN_TX_HASH,
                status: "0x1",
                blockHash: "0xabc",
                blockNumber: "0x10",
                gasUsed: "0x5208",
                logs: [],
              },
            });
          }
        }
      },
    });

    const communicator = new SafeCommunicator();
    const provider = new SafeAppsProvider(DEFAULT_SAFE_INFO, communicator);

    const txHash = await provider.request({
      method: "eth_sendTransaction",
      params: [
        {
          to: OTHER_ADDRESS,
          value: undefined,
          data: undefined,
          gas: "0x5208",
        },
      ],
    });
    expect(txHash).toBe(SAFE_TX_HASH);

    // Verify sendTransactions normalized payload (hex gas -> decimal safeTxGas)
    expect(harness.postedMessages[0]?.data.params).toEqual({
      txs: [
        {
          to: OTHER_ADDRESS,
          value: "0",
          data: "0x",
          gas: 21_000,
        },
      ],
      params: { safeTxGas: 21_000 },
    });

    // While queued, returns synthetic pending tx keyed by safeTxHash
    const pendingTx = await provider.request({
      method: "eth_getTransactionByHash",
      params: [SAFE_TX_HASH],
    });
    expect(pendingTx).toMatchObject({
      from: CHECKSUM_SAFE_ADDRESS,
      hash: SAFE_TX_HASH,
      to: OTHER_ADDRESS,
      blockNumber: null,
    });

    // Once executed, resolves safeTxHash -> onchain hash and preserves requested hash
    executed = true;
    const minedTx = await provider.request({
      method: "eth_getTransactionByHash",
      params: [SAFE_TX_HASH],
    });
    expect(minedTx).toMatchObject({ hash: SAFE_TX_HASH });

    const receipt = await provider.request({
      method: "eth_getTransactionReceipt",
      params: [SAFE_TX_HASH],
    });
    expect(receipt).toMatchObject({
      transactionHash: SAFE_TX_HASH,
      status: "0x1",
    });

    provider.destroy();
  });

  it("handles signing methods and validates address & payload invariants", async () => {
    createMockIframe({
      onPostMessage(request, _targetOrigin, reply) {
        if (
          request.method === "signMessage" ||
          request.method === "signTypedMessage"
        ) {
          reply({
            id: request.id,
            success: true,
            version: "1.0.0",
            data: { signature: "0xdeadbeef" },
          });
        }
      },
    });

    const communicator = new SafeCommunicator();
    const provider = new SafeAppsProvider(DEFAULT_SAFE_INFO, communicator);

    expect(
      await provider.request({
        method: "personal_sign",
        params: ["0x68656c6c6f", LOWERCASE_SAFE_ADDRESS],
      }),
    ).toBe("0xdeadbeef");

    expect(
      await provider.request({
        method: "eth_sign",
        params: [CHECKSUM_SAFE_ADDRESS, "0x1234"],
      }),
    ).toBe("0xdeadbeef");

    const typedData = {
      domain: { name: "Heartdapp", chainId: 1 },
      types: { Mail: [{ name: "contents", type: "string" }] },
      message: { contents: "hello" },
      primaryType: "Mail",
    };

    expect(
      await provider.request({
        method: "eth_signTypedData",
        params: [CHECKSUM_SAFE_ADDRESS, typedData],
      }),
    ).toBe("0xdeadbeef");

    expect(
      await provider.request({
        method: "eth_signTypedData_v4",
        params: [CHECKSUM_SAFE_ADDRESS, JSON.stringify(typedData)],
      }),
    ).toBe("0xdeadbeef");

    // Wrong signer address rejected
    await expect(
      provider.request({
        method: "personal_sign",
        params: ["0x68656c6c6f", OTHER_ADDRESS],
      }),
    ).rejects.toBeInstanceOf(ProviderRpcError);

    // Non-hex eth_sign hash rejected
    await expect(
      provider.request({
        method: "eth_sign",
        params: [CHECKSUM_SAFE_ADDRESS, "not-hex"],
      }),
    ).rejects.toBeInstanceOf(ProviderRpcError);

    provider.destroy();
  });

  it("handles EIP-5792 wallet_getCapabilities, wallet_sendCalls, wallet_getCallsStatus, and wallet_showCallsStatus", async () => {
    let statusResponse: Record<string, unknown> = {
      txStatus: "AWAITING_CONFIRMATIONS",
      txHash: null,
    };

    createMockIframe({
      onPostMessage(request, _targetOrigin, reply) {
        if (request.method === "sendTransactions") {
          reply({
            id: request.id,
            success: true,
            version: "1.0.0",
            data: { safeTxHash: SAFE_TX_HASH },
          });
        } else if (request.method === "getTxBySafeTxHash") {
          reply({
            id: request.id,
            success: true,
            version: "1.0.0",
            data: statusResponse,
          });
        } else if (request.method === "rpcCall") {
          reply({
            id: request.id,
            success: true,
            version: "1.0.0",
            data: {
              logs: [],
              blockHash: "0xblock",
              blockNumber: "0x20",
              gasUsed: "0x7530",
              transactionHash: ONCHAIN_TX_HASH,
            },
          });
        }
      },
    });

    const communicator = new SafeCommunicator();
    const provider = new SafeAppsProvider(DEFAULT_SAFE_INFO, communicator);

    expect(
      await provider.request({ method: "wallet_getCapabilities" }),
    ).toEqual({
      "0x1": {
        atomicBatch: {
          supported: true,
        },
      },
    });

    const sendCallsResult = await provider.request({
      method: "wallet_sendCalls",
      params: [
        {
          version: "1.0",
          from: LOWERCASE_SAFE_ADDRESS,
          chainId: "0x1",
          calls: [
            { to: OTHER_ADDRESS, data: "0x1234", value: "0x0" },
            { to: OTHER_ADDRESS },
          ],
        },
      ],
    });
    expect(sendCallsResult).toEqual({ id: SAFE_TX_HASH });

    // Queued batch status
    expect(
      await provider.request({
        method: "wallet_getCallsStatus",
        params: [SAFE_TX_HASH],
      }),
    ).toEqual({
      version: "1.0",
      id: SAFE_TX_HASH,
      chainId: "0x1",
      status: 100,
    });

    // Executed multiSend batch status
    statusResponse = {
      txStatus: "SUCCESS",
      txHash: ONCHAIN_TX_HASH,
      txData: {
        dataDecoded: {
          method: "multiSend",
          parameters: [{ valueDecoded: [{}, {}] }],
        },
      },
    };
    const executedStatus = await provider.request({
      method: "wallet_getCallsStatus",
      params: [SAFE_TX_HASH],
    });
    expect(executedStatus).toEqual({
      version: "1.0",
      id: SAFE_TX_HASH,
      chainId: "0x1",
      status: 200,
      receipts: [
        {
          logs: [],
          status: "0x1",
          blockHash: "0xblock",
          blockNumber: "0x20",
          gasUsed: "0x7530",
          transactionHash: ONCHAIN_TX_HASH,
        },
        {
          logs: [],
          status: "0x1",
          blockHash: "0xblock",
          blockNumber: "0x20",
          gasUsed: "0x7530",
          transactionHash: ONCHAIN_TX_HASH,
        },
      ],
    });

    // Cancelled and failed batch statuses
    statusResponse = { txStatus: "CANCELLED", txHash: null };
    expect(
      await provider.request({
        method: "wallet_getCallsStatus",
        params: [SAFE_TX_HASH],
      }),
    ).toMatchObject({ status: 400 });

    statusResponse = { txStatus: "FAILED", txHash: null };
    expect(
      await provider.request({
        method: "wallet_getCallsStatus",
        params: [SAFE_TX_HASH],
      }),
    ).toMatchObject({ status: 500 });

    // wallet_showCallsStatus is unsupported
    await expect(
      provider.request({
        method: "wallet_showCallsStatus",
        params: [SAFE_TX_HASH],
      }),
    ).rejects.toThrow(/not supported/i);

    // Wrong chain rejected
    await expect(
      provider.request({
        method: "wallet_sendCalls",
        params: [
          {
            version: "1.0",
            from: CHECKSUM_SAFE_ADDRESS,
            chainId: "0x171",
            calls: [{ to: OTHER_ADDRESS }],
          },
        ],
      }),
    ).rejects.toThrow(/not on chain/i);

    // Unknown method throws ProviderRpcError 4200
    await expect(
      provider.request({ method: "eth_unsupportedMethod" }),
    ).rejects.toMatchObject({ code: 4200 });

    provider.destroy();
  });

  it("supports EIP-1193 event listeners (on / removeListener / connect / disconnect)", async () => {
    const harness = createMockIframe();
    const communicator = new SafeCommunicator();
    const provider = new SafeAppsProvider(DEFAULT_SAFE_INFO, communicator);

    const onConnect = vi.fn();
    const onDisconnect = vi.fn();

    provider.on("connect", onConnect);
    provider.on("disconnect", onDisconnect);

    await provider.connect();
    expect(onConnect).toHaveBeenCalledWith({ chainId: "0x1" });

    provider.removeListener("connect", onConnect);
    await provider.connect();
    expect(onConnect).toHaveBeenCalledTimes(1);

    await provider.disconnect();
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(harness.listenerCount()).toBe(0);
  });
});

describe("wagmi safe() connector", () => {
  it("satisfies wagmi CreateConnectorFn and exposes Safe metadata", () => {
    const connectorFn: CreateConnectorFn = safe();
    expect(safe.type).toBe("safe");
    expect(typeof connectorFn).toBe("function");

    const wagmiConfig = createConfig({
      chains: [mainnet],
      connectors: [connectorFn],
      transports: { [mainnet.id]: http() },
      ssr: true,
    });

    const connector = wagmiConfig.connectors[0];
    expect(connector?.id).toBe("safe");
    expect(connector?.name).toBe("Safe");
    expect(connector?.type).toBe("safe");
  });

  it("fails closed outside an iframe context", async () => {
    createMockIframe({ inIframe: false });

    const wagmiConfig = createConfig({
      chains: [mainnet],
      connectors: [safe()],
      transports: { [mainnet.id]: http() },
      ssr: true,
    });

    const connector = wagmiConfig.connectors[0];
    expect(connector).toBeDefined();
    if (!connector) return;

    await connector.setup?.();
    expect(await connector.getProvider()).toBeUndefined();
    expect(await connector.isAuthorized()).toBe(false);
    await expect(connector.connect()).rejects.toBeInstanceOf(
      ProviderNotFoundError,
    );
  });

  it("connects inside a Safe iframe, returns checksummed accounts, and cleans up on disconnect", async () => {
    const harness = createMockIframe({
      onPostMessage(request, _targetOrigin, reply) {
        if (request.method === "getSafeInfo") {
          reply({
            id: request.id,
            success: true,
            version: "1.0.0",
            data: DEFAULT_SAFE_INFO,
          });
        }
      },
    });

    const storage = createMemoryStorage();
    const wagmiConfig = createConfig({
      chains: [mainnet],
      connectors: [
        safe({
          allowedDomains: [/^https:\/\/app\.safe\.global$/],
          shimDisconnect: true,
          unstable_getInfoTimeout: 100,
        }),
      ],
      storage,
      transports: { [mainnet.id]: http() },
      ssr: true,
    });

    const connector = wagmiConfig.connectors[0];
    expect(connector).toBeDefined();
    if (!connector) return;

    expect(await connector.isAuthorized()).toBe(true);

    const connected = await connector.connect();
    expect(connected).toEqual({
      accounts: [CHECKSUM_SAFE_ADDRESS],
      chainId: 1,
    });
    expect(await connector.getAccounts()).toEqual([CHECKSUM_SAFE_ADDRESS]);
    expect(await connector.getChainId()).toBe(1);
    expect(harness.listenerCount()).toBe(1);

    // Supports withCapabilities: true
    const withCaps = await connector.connect({ withCapabilities: true });
    expect(withCaps).toEqual({
      accounts: [{ address: CHECKSUM_SAFE_ADDRESS, capabilities: {} }],
      chainId: 1,
    });

    // No-op handlers do not throw
    connector.onAccountsChanged([CHECKSUM_SAFE_ADDRESS]);
    connector.onChainChanged("0x1");

    // In-flight RPC rejects and message listener is cleaned up on disconnect
    const activeProvider = (await connector.getProvider()) as SafeAppsProvider;
    const inflightRpc = activeProvider.request({ method: "eth_gasPrice" });
    await connector.disconnect();
    await expect(inflightRpc).rejects.toThrow(/destroyed/i);
    expect(harness.listenerCount()).toBe(0);
    expect(await connector.isAuthorized()).toBe(false);

    // Reconnecting clears shimDisconnect and establishes a fresh provider
    const reconnected = await connector.connect();
    expect(reconnected).toEqual({
      accounts: [CHECKSUM_SAFE_ADDRESS],
      chainId: 1,
    });
    expect(await connector.isAuthorized()).toBe(true);
    expect(harness.listenerCount()).toBe(1);

    // Emitting disconnect on the provider relays to wagmi emitter
    const onDisconnectEmit = vi.fn();
    connector.emitter.on("disconnect", onDisconnectEmit);
    const provider = (await connector.getProvider()) as SafeAppsProvider;
    await provider.disconnect();
    expect(onDisconnectEmit).toHaveBeenCalledTimes(1);
    expect(harness.listenerCount()).toBe(0);
  });

  it("cleans up message listener when getSafeInfo times out", async () => {
    const harness = createMockIframe();

    const wagmiConfig = createConfig({
      chains: [mainnet],
      connectors: [safe({ unstable_getInfoTimeout: 20 })],
      transports: { [mainnet.id]: http() },
      ssr: true,
    });

    const connector = wagmiConfig.connectors[0];
    expect(connector).toBeDefined();
    if (!connector) return;

    await expect(connector.getProvider()).rejects.toBeInstanceOf(
      SafeRequestTimeoutError,
    );
    expect(harness.listenerCount()).toBe(0);
    expect(await connector.isAuthorized()).toBe(false);
    expect(harness.listenerCount()).toBe(0);
  });
});
