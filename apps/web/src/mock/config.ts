import { type Address, custom, getAddress, SwitchChainError } from "viem";
import { type Config, createConfig, createConnector } from "wagmi";
import { mainnet, pulsechain } from "wagmi/chains";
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
        chainId = options?.chainId === pulsechain.id ? pulsechain.id : chainId;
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
          options?.chainId === pulsechain.id
            ? pulsechain.id
            : options?.chainId === mainnet.id
              ? mainnet.id
              : undefined;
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

/** Whether something runs on the mock chains. */
export const isMock = (config: Config) =>
  config.connectors.some(({ type }) => type === "demo");

/** The same setup as the real one in lib/wagmi.ts, with the mock chains as its servers and one demo wallet. */
export function createMockConfig(
  account: Address,
  requests: Record<ChainId, MockRequest>,
  approve: () => Promise<void> = async () => {},
): Config {
  const to = (request: MockRequest) => custom({ request }, { retryCount: 0 });
  return createConfig({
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
}
