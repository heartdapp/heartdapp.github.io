import { ETHEREUM_MAINNET_ENDPOINTS } from "@heartdapp/smart-rpc/ethereum";
import { PULSECHAIN_MAINNET_ENDPOINTS } from "@heartdapp/smart-rpc/pulsechain";

export { ETHEREUM_MAINNET_ENDPOINTS, PULSECHAIN_MAINNET_ENDPOINTS };

/** PulseChain's bridge subgraph endpoints. Status never comes from here. */
export const BRIDGE_SUBGRAPH_URLS = {
  1: "https://graph.ethereum.pulsechain.com/subgraphs/name/ethereum/bridge",
  369: "https://graph.pulsechain.com/subgraphs/name/pulsechain/bridge",
} as const;

/** Origins extracted from the bridge subgraph endpoints for CSP connect-src. */
export const BRIDGE_SUBGRAPH_ORIGINS: readonly string[] = Object.values(
  BRIDGE_SUBGRAPH_URLS,
).map((url) => new URL(url).origin);

/** Wallet SDK relay/app origins allowed by CSP connect-src. */
export const WALLET_CONNECT_ORIGINS = [
  // WalletConnect's relay. Reown's tracking server (pulse.walletconnect.org) is omitted on purpose.
  "wss://relay.walletconnect.org",
  // Coinbase Wallet's phone app.
  "wss://www.walletlink.org",
  "https://www.walletlink.org",
] as const;

/** Single source of truth for the CSP connect-src directive. */
export const CSP_CONNECT_SOURCES: readonly string[] = [
  "'self'",
  ...ETHEREUM_MAINNET_ENDPOINTS,
  ...PULSECHAIN_MAINNET_ENDPOINTS,
  ...BRIDGE_SUBGRAPH_ORIGINS,
  ...WALLET_CONNECT_ORIGINS,
];

/** Canonical production site origin used when SITE_URL is unset during static builds. */
export const CANONICAL_SITE_URL = "https://heartdapp.github.io";
