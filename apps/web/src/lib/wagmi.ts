import { coinbaseWallet } from "@heartdapp/coinbase-wallet";
import { safe } from "@heartdapp/safe";
import { localStoragePersistence } from "@heartdapp/smart-rpc";
import { asViemTransport } from "@heartdapp/smart-rpc/ethereum";
import { type CreateConnectorFn, createConfig } from "wagmi";
import { mainnet } from "wagmi/chains";
import { injected } from "wagmi/connectors/injected";
import {
  CANONICAL_SITE_URL,
  ETHEREUM_MAINNET_ENDPOINTS,
  PULSECHAIN_MAINNET_ENDPOINTS,
} from "./endpoints";
import { pulsechain as basePulsechain } from "./gas";
import { canSend } from "./wallet";
import { walletConnect } from "./walletconnect";

const APP_NAME = "Heartdapp";

// Public by design: it ships in the page. Without it, only installed wallets, Coinbase and Safe work.
const projectId = import.meta.env.PUBLIC_WALLETCONNECT_PROJECT_ID;

const browser = typeof window === "undefined" ? undefined : window;

/**
 * EIP-1193 methods permitted on Live connectors while LIVE_SENDS is false.
 * Default-deny blocks signing, sending, and permission-granting methods at the connector boundary.
 */
export const READ_ONLY_RPC_METHODS = new Set<string>([
  "eth_accounts",
  "eth_requestAccounts",
  "eth_chainId",
  "net_version",
  "web3_clientVersion",
  "wallet_switchEthereumChain",
  "wallet_addEthereumChain",
  "wallet_getPermissions",
  "wallet_revokePermissions",
  "wallet_getCapabilities",
  "wallet_getCallsStatus",
  "wallet_showCallsStatus",
  "eth_blockNumber",
  "eth_call",
  "eth_estimateGas",
  "eth_feeHistory",
  "eth_gasPrice",
  "eth_getBalance",
  "eth_getBlockByHash",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_getLogs",
  "eth_getStorageAt",
  "eth_getTransactionByHash",
  "eth_getTransactionCount",
  "eth_getTransactionReceipt",
  "eth_maxPriorityFeePerGas",
]);

/** Whether an EIP-1193 method call is allowed in Live read-only mode. */
export function isReadOnlyRpcMethod(
  method: unknown,
  params?: unknown,
): boolean {
  if (typeof method !== "string") return false;
  if (READ_ONLY_RPC_METHODS.has(method)) return true;
  if (method === "wallet_requestPermissions") {
    if (!Array.isArray(params) || params.length !== 1) return false;
    const [requested] = params;
    if (!requested || typeof requested !== "object") return false;
    const keys = Object.keys(requested);
    return keys.length > 0 && keys.every((key) => key === "eth_accounts");
  }
  return false;
}

const guardedProviders = new WeakMap<object, object>();
const guardedProxySet = new WeakSet<object>();

/** Wraps an EIP-1193 provider so non-read-only RPC methods fail closed while Live is read-only. */
export function guardReadOnlyProvider<T>(
  provider: T,
  isAllowed: () => boolean,
): T {
  if (!provider || typeof provider !== "object") return provider;
  if (guardedProxySet.has(provider)) return provider;
  const cached = guardedProviders.get(provider);
  if (cached) return cached as T;

  const deny = () => new Error("Live is read-only");
  const target = provider as object;
  // Proxy a mutable prototype-preserving facade instead of `provider` directly so frozen
  // EIP-6963 providers (`Object.freeze(provider)`) never trigger JS Proxy [[Get]] invariant TypeErrors.
  const facade = Object.create(Object.getPrototypeOf(target)) as object;

  const proxy = new Proxy(facade, {
    get(_, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop === "request" && typeof value === "function") {
        return (args: { method?: unknown; params?: unknown }) => {
          if (
            !isAllowed() &&
            !isReadOnlyRpcMethod(args?.method, args?.params)
          ) {
            return Promise.reject(deny());
          }
          return value.call(target, args);
        };
      }
      if (prop === "send" && typeof value === "function") {
        return (first: unknown, second?: unknown) => {
          if (!isAllowed()) {
            const method =
              typeof first === "string"
                ? first
                : first && typeof first === "object"
                  ? (first as { method?: unknown }).method
                  : undefined;
            const params =
              typeof first === "string"
                ? second
                : first && typeof first === "object"
                  ? (first as { params?: unknown }).params
                  : undefined;
            if (!isReadOnlyRpcMethod(method, params)) {
              return Promise.reject(deny());
            }
          }
          return value.call(target, first, second);
        };
      }
      if (prop === "sendAsync" && typeof value === "function") {
        return (
          payload: unknown,
          callback?: (error: Error | null, response?: unknown) => void,
        ) => {
          if (!isAllowed()) {
            const items = Array.isArray(payload) ? payload : [payload];
            const ok = items.every(
              (item) =>
                item &&
                typeof item === "object" &&
                isReadOnlyRpcMethod(
                  (item as { method?: unknown }).method,
                  (item as { params?: unknown }).params,
                ),
            );
            if (!ok) {
              const error = deny();
              if (typeof callback === "function") {
                callback(error, null);
                return;
              }
              return Promise.reject(error);
            }
          }
          return value.call(target, payload, callback);
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(_, prop, value) {
      return Reflect.set(target, prop, value, target);
    },
    has(_, prop) {
      return Reflect.has(target, prop);
    },
    ownKeys() {
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(_, prop) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, prop);
      if (!descriptor) return undefined;
      return { ...descriptor, configurable: true };
    },
  });
  guardedProviders.set(target, proxy);
  guardedProxySet.add(proxy);
  return proxy as T;
}

function readOnlyConnector(
  connectorFn: CreateConnectorFn,
  isAllowed: () => boolean,
): CreateConnectorFn {
  return (connectorConfig) => {
    const inner = connectorFn(connectorConfig);
    return {
      ...inner,
      async getProvider(parameters) {
        const provider = await inner.getProvider(parameters);
        return guardReadOnlyProvider(provider, isAllowed);
      },
    };
  };
}

/** Ethereum mainnet with our audited endpoints for WalletConnect and `wallet_addEthereumChain`. */
const ethereum = {
  ...mainnet,
  rpcUrls: {
    ...mainnet.rpcUrls,
    default: { http: [...ETHEREUM_MAINNET_ENDPOINTS] },
  },
} as const;

/** PulseChain mainnet synced with our audited endpoints from `@heartdapp/smart-rpc`. */
const pulsechain = {
  ...basePulsechain,
  rpcUrls: {
    ...basePulsechain.rpcUrls,
    default: { http: [...PULSECHAIN_MAINNET_ENDPOINTS] },
  },
} as const;

const rpc = (chain: string) =>
  asViemTransport(
    browser
      ? { persist: localStoragePersistence(`heartdapp.rpc.${chain}`) }
      : {},
  );

function walletConnectors() {
  if (!projectId) {
    if (browser && import.meta.env.DEV) {
      console.warn(
        "Set PUBLIC_WALLETCONNECT_PROJECT_ID in apps/web/.env to show WalletConnect.",
      );
    }
    return [];
  }

  const url = browser
    ? new URL(import.meta.env.BASE_URL, browser.location.origin).href
    : `${CANONICAL_SITE_URL}/`;

  return [
    walletConnect({
      projectId,
      metadata: {
        name: APP_NAME,
        description: APP_NAME,
        url,
        icons: [],
        // Lets the wallet app send people back here after they approve.
        redirect: { native: url, universal: url },
      },
    }),
  ];
}

const allowLiveSends = () => canSend(config);

const liveConnectors: CreateConnectorFn[] = [
  ...(browser && browser.parent !== browser
    ? [safe({ allowedDomains: [/^https:\/\/app\.safe\.global$/] })]
    : []),
  injected(),
  coinbaseWallet({
    appName: APP_NAME,
    preference: { options: "all", telemetry: false },
  }),
  ...walletConnectors(),
].map((connectorFn) => readOnlyConnector(connectorFn, allowLiveSends));

export const config = createConfig({
  chains: [ethereum, pulsechain],
  // Reads made at the same time go out as one request. The default limit splits long lists into many.
  batch: { multicall: { batchSize: 16_384 } },
  // Endpoints and capabilities come from @heartdapp/smart-rpc; astro.config.ts shares the same list via endpoints.ts.
  transports: {
    [ethereum.id]: rpc("ethereum"),
    [pulsechain.id]: rpc("pulsechain"),
  },
  // wagmi adds installed EIP-6963 wallets itself; all connectors are guarded below.
  connectors: liveConnectors,
  ssr: true,
});

const guardedConnectors = new WeakSet<object>();

function guardConnectorInstance(
  connector: (typeof config.connectors)[number],
): void {
  if (guardedConnectors.has(connector)) return;
  guardedConnectors.add(connector);
  const original = connector.getProvider.bind(connector);
  connector.getProvider = async (parameters) =>
    guardReadOnlyProvider(await original(parameters), allowLiveSends);
}

for (const connector of config.connectors) guardConnectorInstance(connector);
config._internal.connectors.subscribe((connectors) => {
  for (const connector of connectors) guardConnectorInstance(connector);
});
