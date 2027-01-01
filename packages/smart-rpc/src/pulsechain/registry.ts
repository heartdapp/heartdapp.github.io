import type { EthereumEndpointConfig } from "../ethereum/evm.js";

export interface PulseChainPublicRpcEndpoint extends EthereumEndpointConfig {
  readonly id: string;
  readonly provider: string;
  /** Where the operator or the public chain registry lists this URL. Empty when neither does. */
  readonly sourceUrls: readonly string[];
  readonly reviewedAt: string;
  /** For `createWebSocketPool`; never added to the HTTP pool. */
  readonly webSocketUrl?: string;
}

const CHAIN_REGISTRY =
  "https://github.com/ethereum-lists/chains/blob/master/_data/chains/eip155-369.json";
const REVIEWED_AT = "2026-12-30";

const FILTER_METHODS = [
  "eth_newFilter",
  "eth_newBlockFilter",
  "eth_newPendingTransactionFilter",
  "eth_getFilterChanges",
  "eth_getFilterLogs",
  "eth_uninstallFilter",
] as const;

/**
 * Keyless PulseChain mainnet RPCs. Capabilities were measured live on the review date: 20-call
 * batches, state 127 and 1,000 blocks back and at block 17,300,000, every block tag, logs, filters,
 * debug and trace. No operator publishes a request rate, so none is asserted.
 */
export const PULSECHAIN_MAINNET_REGISTRY: readonly PulseChainPublicRpcEndpoint[] =
  [
    {
      id: "pulsechain-official",
      provider: "PulseChain",
      url: "https://rpc.pulsechain.com",
      sourceUrls: ["https://pulsechain.com/", CHAIN_REGISTRY],
      reviewedAt: REVIEWED_AT,
      unsupportedMethods: FILTER_METHODS,
      capabilities: {
        // The only keyless archive node. Its "pending" block was about 1,800 blocks old.
        archive: true,
        blockTags: ["latest", "safe", "finalized", "earliest"],
        debug: false,
        trace: true,
        batch: true,
        maxBatchSize: 20,
      },
    },
    {
      id: "pulsechain-publicnode",
      provider: "PublicNode",
      url: "https://pulsechain-rpc.publicnode.com",
      webSocketUrl: "wss://pulsechain-rpc.publicnode.com",
      sourceUrls: ["https://pulsechain-rpc.publicnode.com/", CHAIN_REGISTRY],
      reviewedAt: REVIEWED_AT,
      capabilities: {
        archive: false,
        pinning: true,
        debug: false,
        trace: false,
        batch: true,
        maxBatchSize: 20,
      },
    },
    {
      id: "pulsechain-pulsonic",
      provider: "Pulsonic",
      url: "https://builder.pulsonic.cloud/rpc",
      sourceUrls: [CHAIN_REGISTRY],
      reviewedAt: REVIEWED_AT,
      unsupportedMethods: [...FILTER_METHODS, "eth_getBlockReceipts"],
      capabilities: {
        archive: false,
        pinning: true,
        debug: false,
        trace: false,
        batch: true,
        maxBatchSize: 20,
      },
    },
    {
      // Not in the public chain registry, and the operator publishes no website.
      id: "pulsechain-pulsechainrpc",
      provider: "pulsechainrpc.com",
      url: "https://rpc.pulsechainrpc.com",
      sourceUrls: [],
      reviewedAt: REVIEWED_AT,
      // Log reads hang until the client times out, even for one block. A log filter lives on the node
      // that created it, so creating one here would strand its eth_getFilterLogs.
      unsupportedMethods: ["eth_getLogs", "eth_newFilter", "eth_getFilterLogs"],
      capabilities: {
        archive: false,
        pinning: true,
        debug: false,
        trace: false,
        batch: true,
        maxBatchSize: 20,
      },
    },
  ];

export const PULSECHAIN_MAINNET_ENDPOINTS: readonly string[] =
  /* @__PURE__ */ PULSECHAIN_MAINNET_REGISTRY.map(({ url }) => url);
