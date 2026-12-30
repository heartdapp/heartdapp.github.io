import type { RpcPool } from "../core/types.js";
import { type EthereumOptions, evmTransport } from "../ethereum/evm.js";
import { PULSECHAIN_MAINNET_REGISTRY } from "./registry.js";

export {
  PULSECHAIN_MAINNET_ENDPOINTS,
  PULSECHAIN_MAINNET_REGISTRY,
  type PulseChainPublicRpcEndpoint,
} from "./registry.js";

export const PULSECHAIN_CHAIN_ID = 369;
export const PULSECHAIN_MAINNET_CAIP = "eip155:369";
export const PULSECHAIN_NATIVE_CURRENCY = {
  name: "Pulse",
  symbol: "PLS",
  decimals: 18,
} as const;

/** 10s slots (measured 2026-12-30: 1,000 blocks at 10.36s each, so few missed slots). */
const PULSECHAIN_BLOCK_TIME_MS = 10_000;

export interface PulseChainOptions
  extends Omit<EthereumOptions, "chainId" | "chainIds"> {}

/** PulseChain mainnet transport for `createSmartRpc({ transports })`. */
export function pulsechain(options: PulseChainOptions = {}): RpcPool {
  return evmTransport({
    ...options,
    chainId: PULSECHAIN_CHAIN_ID,
    chainIds: [PULSECHAIN_MAINNET_CAIP],
    endpoints: options.endpoints ?? PULSECHAIN_MAINNET_REGISTRY,
    blockTimeMs: options.blockTimeMs ?? PULSECHAIN_BLOCK_TIME_MS,
  });
}
