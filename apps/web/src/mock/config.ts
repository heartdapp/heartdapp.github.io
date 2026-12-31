import { type Address, custom, getAddress, SwitchChainError } from "viem";
import { type Config, createConfig, createConnector } from "wagmi";
import { mainnet } from "wagmi/chains";
import { pulsechain } from "../lib/gas";
import type { RpcRequest } from "./chain";

type ChainId = 1 | 369;
export type MockRequest = (request: RpcRequest) => Promise<unknown>;

/** Often enough to see a transaction in its block right away. */
const POLL_MS = 400;

/** A wallet with one account, which approves whatever it is asked. The chains let it send without a key. */
const demoWallet = (
  account: Address,
  requests: Record<ChainId, MockRequest>,
  approve: () => Promise<void>,
) =>
  createConnector((config) => {
    let chainId: ChainId = mainnet.id;
    const resolveChainId = (requested?: number): ChainId => {
      if (requested === undefined) return chainId;
      if (requested === mainnet.id || requested === pulsechain.id)
        return requested;
      throw new SwitchChainError(new Error(`Unknown chain ${requested}`));
    };
    const ask = async (request: RpcRequest, on: ChainId) => {
      switch (request.method) {
        case "eth_accounts":
        case "eth_requestAccounts":
          return [account];
        case "eth_sendTransaction":
          await approve();
      }
      return requests[on](request);
    };
    return {
      id: "demo",
      name: "Demo",
      type: "demo",
      async connect(options) {
        chainId = resolveChainId(options?.chainId);
        const accounts = options?.withCapabilities
          ? [{ address: account, capabilities: {} }]
          : [account];
        // wagmi's type for the accounts depends on `withCapabilities`.
        return { accounts: accounts as never, chainId };
      },
      disconnect: async () => {},
      getAccounts: async () => [account],
      getChainId: async () => chainId,
      isAuthorized: async () => true,
      async getProvider(options) {
        const on =
          options?.chainId === undefined
            ? undefined
            : resolveChainId(options.chainId);
        return {
          request: (request: RpcRequest) => ask(request, on ?? chainId),
        };
      },
      async switchChain({ chainId: next }) {
        const chain = config.chains.find(({ id }) => id === next);
        if (!chain) throw new SwitchChainError(new Error("Unknown chain"));
        chainId = chain.id as ChainId;
        config.emitter.emit("change", { chainId });
        return chain;
      },
      onAccountsChanged() {},
      onChainChanged() {},
      onDisconnect() {},
    };
  });

const mockConfigs = new WeakSet<Config>();

/** Whether something runs on the mock chains. */
export const isMock = (config: Config) => mockConfigs.has(config);

/** The same setup as the real one in lib/wagmi.ts, with the mock chains as its servers and one demo wallet. */
export function createMockConfig(
  account: Address,
  requests: Record<ChainId, MockRequest>,
  approve: () => Promise<void> = async () => {},
): Config {
  const to = (request: MockRequest) => custom({ request }, { retryCount: 0 });
  const config = createConfig({
    chains: [mainnet, pulsechain],
    batch: { multicall: { batchSize: 16_384 } },
    // The chains answer from this device, so what they say is never old.
    cacheTime: 0,
    pollingInterval: POLL_MS,
    transports: {
      [mainnet.id]: to(requests[mainnet.id]),
      [pulsechain.id]: to(requests[pulsechain.id]),
    },
    connectors: [demoWallet(getAddress(account), requests, approve)],
    multiInjectedProviderDiscovery: false,
    storage: null,
    ssr: true,
  }) as Config;
  mockConfigs.add(config);
  return config;
}
