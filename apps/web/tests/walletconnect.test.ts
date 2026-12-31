import { createConfig, http } from "@wagmi/core";
import { mainnet, pulsechain } from "@wagmi/core/chains";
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
  const kv = new Map<string, unknown>();
  const deleteSession = vi.fn(async () => {});
  const cleanup = vi.fn(async () => {});

  const emit = (event: string, ...args: unknown[]) => {
    for (const listener of [...(listeners.get(event) ?? [])]) {
      listener(...args);
    }
  };

  const signer: UniversalSigner & {
    emit: typeof emit;
    kv: typeof kv;
    deleteSession: typeof deleteSession;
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
});
