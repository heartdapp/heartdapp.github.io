import { createConfig, http } from "@wagmi/core";
import { mainnet, pulsechain } from "@wagmi/core/chains";
import { SwitchChainError, UserRejectedRequestError } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WALLETCONNECT_METHODS } from "../src/lib/wallet";
import {
  findWalletConnect,
  forgetWalletConnect,
  hasSavedWalletConnect,
  resetWalletConnectDemand,
  startWalletConnect,
  type UniversalSigner,
  walletConnect,
} from "../src/lib/walletconnect";

const ACCOUNT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const OTHER = "0x220866B1A2219f40e72f5c628B65D54268cA3A9D";

function createFakeStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
  };
}

function createFakeSigner(initialSession?: UniversalSigner["session"]) {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const clientListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const kv = new Map<string, unknown>();
  const deleteSession = vi.fn(async () => {});
  const cleanup = vi.fn(async () => {
    signer.session = undefined;
  });
  const setDefaultChain = vi.fn();

  const emit = (event: string, ...args: unknown[]) => {
    for (const listener of [...(listeners.get(event) ?? [])]) {
      listener(...args);
    }
  };

  const emitClient = (event: string, ...args: unknown[]) => {
    for (const listener of [...(clientListeners.get(event) ?? [])]) {
      listener(...args);
    }
  };

  const signer: UniversalSigner & {
    emit: typeof emit;
    emitClient: typeof emitClient;
    kv: typeof kv;
    deleteSession: typeof deleteSession;
    setDefaultChain: typeof setDefaultChain;
  } = {
    session: initialSession,
    events: { setMaxListeners: vi.fn() },
    client: {
      core: {
        storage: {
          getItem: async <T = unknown>(key: string) => kv.get(key) as T,
          setItem: async (key: string, value: unknown) => {
            kv.set(key, value);
          },
        },
        relayer: { connected: true, restartTransport: vi.fn(async () => {}) },
      },
      session: { delete: deleteSession },
      on(event, listener) {
        let set = clientListeners.get(event);
        if (!set) {
          set = new Set();
          clientListeners.set(event, set);
        }
        set.add(listener);
      },
    },
    connect: vi.fn(async () => {
      emit("display_uri", "wc:test-uri@2");
      signer.session = {
        topic: "topic-1",
        namespaces: {
          eip155: {
            chains: ["eip155:1", "eip155:369"],
            accounts: [
              `eip155:1:${ACCOUNT.toLowerCase()}`,
              `eip155:369:${ACCOUNT.toLowerCase()}`,
            ],
          },
        },
      };
      return signer.session;
    }),
    disconnect: vi.fn(async () => {
      signer.session = undefined;
    }),
    setDefaultChain,
    request: vi.fn(
      async ({
        method,
        params,
      }: {
        method: string;
        params?: unknown[] | Record<string, unknown>;
      }) => {
        if (method === "wallet_switchEthereumChain") {
          const [{ chainId }] = params as [{ chainId: string }];
          emit("chainChanged", chainId);
          return null;
        }
        return "0xok";
      },
    ) as unknown as UniversalSigner["request"],
    on(event, listener) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
    },
    cleanup,
    emit,
    emitClient,
    kv,
    deleteSession,
  };

  return signer;
}

function makeConfig(loadSigner: () => Promise<UniversalSigner>) {
  return createConfig({
    chains: [mainnet, pulsechain],
    transports: {
      [mainnet.id]: http("https://ethereum-rpc.publicnode.com"),
      [pulsechain.id]: http("https://rpc.pulsechain.com"),
    },
    connectors: [
      walletConnect({
        projectId: "test-project-id",
        metadata: {
          name: "Heartdapp",
          description: "Heartdapp",
          url: "https://heartdapp.github.io/",
          icons: [],
        },
        loadSigner,
      }),
    ],
  });
}

beforeEach(() => {
  vi.stubGlobal("localStorage", createFakeStorage());
  resetWalletConnectDemand();
  forgetWalletConnect();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("walletConnect connector (UniversalProvider)", () => {
  it("stays off until requested or a session is saved", async () => {
    const loadSigner = vi.fn(async () => createFakeSigner());
    const config = makeConfig(loadSigner);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    expect(await connector.getProvider()).toBeUndefined();
    expect(await connector.isAuthorized()).toBe(false);
    expect(loadSigner).not.toHaveBeenCalled();

    startWalletConnect(config);
    await vi.waitFor(() => expect(loadSigner).toHaveBeenCalledOnce());
    expect(await connector.getProvider()).toBeDefined();
  });

  it("emits display_uri, requests wallet methods, connects, and routes EIP-1193 requests", async () => {
    const signer = createFakeSigner();
    const config = makeConfig(async () => signer);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    const uris: string[] = [];
    connector.emitter.on("message", ({ type, data }) => {
      if (type === "display_uri" && typeof data === "string") uris.push(data);
    });

    const result = await connector.connect();
    expect(uris).toEqual(["wc:test-uri@2"]);
    expect(result).toEqual({ accounts: [ACCOUNT], chainId: 1 });
    expect(hasSavedWalletConnect()).toBe(true);

    expect(signer.connect).toHaveBeenCalledWith(
      expect.objectContaining({
        optionalNamespaces: {
          eip155: expect.objectContaining({
            chains: ["eip155:1", "eip155:369"],
            methods: [...WALLETCONNECT_METHODS],
            rpcMap: {
              1: "https://ethereum-rpc.publicnode.com",
              369: "https://rpc.pulsechain.com",
            },
          }),
        },
      }),
    );

    const provider = (await connector.getProvider()) as {
      request: (args: {
        method: string;
        params?: unknown[];
      }) => Promise<unknown>;
    };
    expect(await provider.request({ method: "eth_chainId" })).toBe("0x1");
    expect(await provider.request({ method: "eth_accounts" })).toEqual([
      ACCOUNT.toLowerCase(),
    ]);
    expect(await provider.request({ method: "eth_blockNumber" })).toBe("0xok");
    expect(signer.request).toHaveBeenCalledWith(
      { method: "eth_blockNumber" },
      "eip155:1",
    );
  });

  it("restores a saved session and persisted chainId", async () => {
    const signer = createFakeSigner({
      topic: "saved-topic",
      namespaces: {
        eip155: {
          chains: ["eip155:1", "eip155:369"],
          accounts: [
            `eip155:1:${ACCOUNT.toLowerCase()}`,
            `eip155:369:${ACCOUNT.toLowerCase()}`,
          ],
        },
      },
    });
    signer.kv.set("wc@2:ethereum_provider:/chainId", 369);
    localStorage.setItem("heartdapp.wc-session", "1");

    const config = makeConfig(async () => signer);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    expect(await connector.isAuthorized()).toBe(true);
    expect(await connector.getChainId()).toBe(369);
    expect(await connector.getAccounts()).toEqual([ACCOUNT]);
  });

  it("switches chains and falls back to wallet_addEthereumChain when unadded", async () => {
    const signer = createFakeSigner();
    const config = makeConfig(async () => signer);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    await connector.connect();

    const switched = await connector.switchChain?.({ chainId: 369 });
    expect(switched?.id).toBe(369);
    expect(await connector.getChainId()).toBe(369);

    vi.mocked(signer.request).mockImplementationOnce(async () => {
      throw new Error("Unrecognized chain ID");
    });
    vi.mocked(signer.request).mockImplementationOnce(async () => null);
    const added = await connector.switchChain?.({ chainId: 1 });
    expect(added?.id).toBe(1);
    expect(signer.request).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: "wallet_addEthereumChain" }),
      "eip155:369",
    );
  });

  it("forwards accountsChanged, chainChanged, and session_delete without duplicates", async () => {
    const signer = createFakeSigner();
    const config = makeConfig(async () => signer);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    await connector.connect();

    const changes: unknown[] = [];
    let disconnects = 0;
    connector.emitter.on("change", (change) => changes.push(change));
    connector.emitter.on("disconnect", () => {
      disconnects += 1;
    });

    signer.emit("accountsChanged", [OTHER.toLowerCase()]);
    signer.emit("chainChanged", "0x171");
    signer.emit("session_delete", { topic: "topic-1" });

    expect(changes).toMatchObject([{ accounts: [OTHER] }, { chainId: 369 }]);
    expect(disconnects).toBe(1);
  });

  it("deletes local session when disconnect hangs offline", async () => {
    vi.useFakeTimers();
    const signer = createFakeSigner();
    vi.mocked(signer.disconnect).mockImplementation(
      () => new Promise<void>(() => {}),
    );
    const config = makeConfig(async () => signer);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    await connector.connect();
    const disconnecting = connector.disconnect();
    await vi.advanceTimersByTimeAsync(2_100);
    await disconnecting;

    expect(signer.deleteSession).toHaveBeenCalledWith("topic-1", {
      code: 6000,
      message: "User disconnected.",
    });
    expect(signer.cleanup).toHaveBeenCalledOnce();
    expect(hasSavedWalletConnect()).toBe(false);
  });

  it("attaches listeners before switching chain in connect({ chainId }) and skips redundant switches (G2-1)", async () => {
    const signer = createFakeSigner();
    // Wallet initially approves only Ethereum even though PulseChain was requested.
    vi.mocked(signer.connect).mockImplementationOnce(async () => {
      signer.session = {
        topic: "topic-g2-1",
        namespaces: {
          eip155: {
            chains: ["eip155:1"],
            accounts: [`eip155:1:${ACCOUNT.toLowerCase()}`],
          },
        },
      };
      return signer.session;
    });
    const config = makeConfig(async () => signer);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    const changes: unknown[] = [];
    connector.emitter.on("change", (change) => changes.push(change));

    const result = await connector.connect({ chainId: 369 });
    expect(result).toEqual({ accounts: [ACCOUNT], chainId: 369 });
    expect(await connector.getChainId()).toBe(369);
    expect(changes).toMatchObject([{ chainId: 369 }]);

    // getProvider({ chainId: 369 }) and switchChain({ chainId: 369 }) are no-ops when already on 369.
    vi.mocked(signer.request).mockClear();
    await connector.getProvider({ chainId: 369 });
    await connector.switchChain?.({ chainId: 369 });
    expect(signer.request).not.toHaveBeenCalled();
  });

  it("does not switch chains in getProvider({ chainId }) before connecting (G2-1)", async () => {
    const signer = createFakeSigner();
    const config = makeConfig(async () => signer);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    startWalletConnect(config);
    await connector.getProvider({ chainId: 369 });
    expect(signer.request).not.toHaveBeenCalled();
  });

  it("updates provider state, default chain, storage, and emitter after wallet_addEthereumChain (G2-2)", async () => {
    const signer = createFakeSigner();
    const config = makeConfig(async () => signer);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    await connector.connect();
    expect(signer.setDefaultChain).toHaveBeenCalledWith("eip155:1");

    const changes: unknown[] = [];
    connector.emitter.on("change", (change) => changes.push(change));

    vi.mocked(signer.request).mockImplementationOnce(async () => {
      throw { code: 4902, message: "Unrecognized chain ID" };
    });
    vi.mocked(signer.request).mockImplementationOnce(async () => null);

    const added = await connector.switchChain?.({ chainId: 369 });
    expect(added?.id).toBe(369);
    expect(await connector.getChainId()).toBe(369);
    expect(signer.setDefaultChain).toHaveBeenLastCalledWith("eip155:369");
    expect(signer.kv.get("wc@2:ethereum_provider:/chainId")).toBe(369);
    expect(changes).toMatchObject([{ chainId: 369 }]);

    // Non-rejection addEthereumChain error throws SwitchChainError, not UserRejectedRequestError.
    vi.mocked(signer.request).mockImplementationOnce(async () => {
      throw { code: 4902, message: "Unrecognized chain ID" };
    });
    vi.mocked(signer.request).mockImplementationOnce(async () => {
      throw new Error("RPC failed");
    });
    await expect(
      connector.switchChain?.({ chainId: 1 }),
    ).rejects.toBeInstanceOf(SwitchChainError);
  });

  it("syncs accounts and chain on session_update (G2-2)", async () => {
    const signer = createFakeSigner();
    const config = makeConfig(async () => signer);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    await connector.connect();
    const changes: unknown[] = [];
    connector.emitter.on("change", (change) => changes.push(change));

    signer.emit("session_update", {
      topic: "topic-1",
      params: {
        namespaces: {
          eip155: {
            accounts: [`eip155:369:${OTHER.toLowerCase()}`],
          },
        },
      },
    });

    expect(await connector.getChainId()).toBe(369);
    expect(await connector.getAccounts()).toEqual([OTHER]);
    expect(signer.setDefaultChain).toHaveBeenLastCalledWith("eip155:369");
    expect(changes).toMatchObject([{ chainId: 369 }, { accounts: [OTHER] }]);
  });

  it("accepts CAIP-2 scoped namespaces, rejects empty EVM sessions, and ignores malformed events (G2-3)", async () => {
    const scopedSigner = createFakeSigner();
    vi.mocked(scopedSigner.connect).mockImplementationOnce(async () => {
      scopedSigner.session = {
        topic: "topic-scoped",
        namespaces: {
          "eip155:1": {
            accounts: [
              `eip155:1:${ACCOUNT.toLowerCase()}`,
              `eip155:1:${ACCOUNT}`,
            ],
          },
        },
      };
      return scopedSigner.session;
    });
    const scopedConfig = makeConfig(async () => scopedSigner);
    const scopedConnector = findWalletConnect(scopedConfig);
    if (!scopedConnector) throw new Error("missing connector");

    const connected = await scopedConnector.connect();
    expect(connected).toEqual({ accounts: [ACCOUNT], chainId: 1 });

    // Malformed chainChanged events must never corrupt chainId or throw in numberToHex.
    for (const bad of ["", "   ", "eip155:", "eip155:-1", -1, 0, 1.5, "0x0"]) {
      expect(() => scopedSigner.emit("chainChanged", bad)).not.toThrow();
    }
    expect(await scopedConnector.getChainId()).toBe(1);

    // Malformed accountsChanged entries are filtered safely without throwing InvalidAddressError.
    expect(() =>
      scopedSigner.emit("accountsChanged", [
        `eip155:1:${OTHER.toLowerCase()}`,
        "eip155:1:",
        "not-an-address",
      ]),
    ).not.toThrow();
    expect(await scopedConnector.getAccounts()).toEqual([OTHER]);

    // Empty EVM accounts (e.g. Solana-only wallet) must disconnect/clean up and throw.
    const emptySigner = createFakeSigner();
    vi.mocked(emptySigner.connect).mockImplementationOnce(async () => {
      emptySigner.session = {
        topic: "topic-empty",
        namespaces: {
          solana: {
            accounts: ["solana:mainnet:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"],
          },
        },
      };
      return emptySigner.session;
    });
    const emptyConfig = makeConfig(async () => emptySigner);
    const emptyConnector = findWalletConnect(emptyConfig);
    if (!emptyConnector) throw new Error("missing connector");

    await expect(emptyConnector.connect()).rejects.toThrow(/no EVM accounts/i);
    expect(emptySigner.deleteSession).toHaveBeenCalledWith("topic-empty", {
      code: 6000,
      message: "User disconnected.",
    });
    expect(emptySigner.cleanup).toHaveBeenCalledOnce();
    expect(hasSavedWalletConnect()).toBe(false);
  });

  it("cleans up on No matching key errors and session_expire so next connect pairs fresh (G2A-2)", async () => {
    const signer = createFakeSigner();
    const config = makeConfig(async () => signer);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    await connector.connect();

    vi.mocked(signer.disconnect).mockRejectedValueOnce(
      new Error("No matching key. session topic doesn't exist: topic-1"),
    );
    signer.deleteSession.mockRejectedValueOnce(
      new Error("No matching key. session topic doesn't exist: topic-1"),
    );

    await connector.disconnect();
    expect(signer.cleanup).toHaveBeenCalledOnce();
    expect(signer.session).toBeUndefined();
    expect(hasSavedWalletConnect()).toBe(false);

    // Reconnecting starts a fresh pairing and emits a new display_uri.
    const uris: string[] = [];
    connector.emitter.on("message", ({ type, data }) => {
      if (type === "display_uri" && typeof data === "string") uris.push(data);
    });
    await connector.connect();
    expect(uris).toEqual(["wc:test-uri@2"]);

    // session_expire clears local session and emits disconnect.
    let disconnects = 0;
    connector.emitter.on("disconnect", () => {
      disconnects += 1;
    });
    signer.emitClient("session_expire", { topic: "topic-1" });
    expect(disconnects).toBe(1);
    expect(signer.session).toBeUndefined();
  });

  it("does not fall back to wallet_addEthereumChain on 4001/5000 rejections or generic RPC errors (G2A-3)", async () => {
    const signer = createFakeSigner();
    const config = makeConfig(async () => signer);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    await connector.connect();

    for (const rejection of [
      { code: 4001, message: "Request cancelled" },
      { code: 5000, message: "Rejected" },
      { cause: { code: 4001, message: "ユーザーにより拒否されました" } },
    ]) {
      vi.mocked(signer.request).mockReset();
      vi.mocked(signer.request).mockRejectedValueOnce(rejection);
      await expect(
        connector.switchChain?.({ chainId: 369 }),
      ).rejects.toBeInstanceOf(UserRejectedRequestError);
      expect(signer.request).toHaveBeenCalledTimes(1);
    }

    vi.mocked(signer.request).mockReset();
    vi.mocked(signer.request).mockRejectedValueOnce({
      code: -32000,
      message: "Relay unavailable",
    });
    await expect(
      connector.switchChain?.({ chainId: 369 }),
    ).rejects.toBeInstanceOf(SwitchChainError);
    expect(signer.request).toHaveBeenCalledTimes(1);
  });

  it("clears SAVED_KEY on failed pairing, guards stale pairings, and validates display_uri (M65)", async () => {
    const signer = createFakeSigner();
    vi.mocked(signer.connect).mockRejectedValueOnce({
      code: 5000,
      message: "User disapproved requested methods",
    });
    const config = makeConfig(async () => signer);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    await expect(connector.connect()).rejects.toBeInstanceOf(
      UserRejectedRequestError,
    );
    expect(hasSavedWalletConnect()).toBe(false);

    // Invalid display_uri schemes or >2048 lengths are dropped.
    const uris: string[] = [];
    connector.emitter.on("message", ({ type, data }) => {
      if (type === "display_uri" && typeof data === "string") uris.push(data);
    });
    vi.mocked(signer.connect).mockImplementationOnce(async () => {
      signer.emit("display_uri", "javascript:alert(1)");
      signer.emit("display_uri", `wc:${"a".repeat(2050)}`);
      signer.emit("display_uri", "wc:valid-uri@2");
      signer.session = {
        topic: "topic-valid",
        namespaces: {
          eip155: { accounts: [`eip155:1:${ACCOUNT.toLowerCase()}`] },
        },
      };
      return signer.session;
    });
    await connector.connect();
    expect(uris).toEqual(["wc:valid-uri@2"]);
  });

  it("prevents stale overlapping pairing attempts from overwriting newer display_uri or clearing SAVED_KEY (M65)", async () => {
    let resolveFirst!: (value: UniversalSigner["session"]) => void;
    const signer = createFakeSigner();
    let calls = 0;
    vi.mocked(signer.connect).mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        signer.emit("display_uri", "wc:stale-1@2");
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      signer.emit("display_uri", "wc:fresh-2@2");
      signer.session = {
        topic: "topic-fresh-2",
        namespaces: {
          eip155: { accounts: [`eip155:1:${ACCOUNT.toLowerCase()}`] },
        },
      };
      return signer.session;
    });
    const config = makeConfig(async () => signer);
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    const uris: string[] = [];
    connector.emitter.on("message", ({ type, data }) => {
      if (type === "display_uri" && typeof data === "string") uris.push(data);
    });

    const first = connector.connect();
    await vi.waitFor(() => expect(uris).toEqual(["wc:stale-1@2"]));

    const second = await connector.connect();
    expect(second).toEqual({ accounts: [ACCOUNT], chainId: 1 });
    expect(uris).toEqual(["wc:stale-1@2", "wc:fresh-2@2"]);

    // Late emission / resolution of attempt #1 is rejected as superseded without clearing SAVED_KEY.
    signer.emit("display_uri", "wc:late-from-stale-1@2");
    resolveFirst(undefined);
    await expect(first).rejects.toThrow(/superseded/i);
    expect(uris).toEqual(["wc:stale-1@2", "wc:fresh-2@2"]);
    expect(hasSavedWalletConnect()).toBe(true);
  });

  it("forgets saved WalletConnect session even when getProvider() hangs offline during disconnect (M66)", async () => {
    vi.useFakeTimers();
    localStorage.setItem("heartdapp.wc-session", "1");
    const config = makeConfig(() => new Promise<UniversalSigner>(() => {}));
    const connector = findWalletConnect(config);
    if (!connector) throw new Error("missing connector");

    const disconnecting = connector.disconnect();
    await vi.advanceTimersByTimeAsync(2_100);
    await disconnecting;

    expect(hasSavedWalletConnect()).toBe(false);
  });
});
