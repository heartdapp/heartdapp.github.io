import { createPoolScope } from "../core/share.js";
import type { RpcPool } from "../core/types.js";
import type { EIP1193RequestFn, Transport } from "viem";

import { PULSECHAIN_CHAIN_ID, pulsechain } from "../pulsechain/index.js";
import { ethereum, type EthereumOptions } from "./transport.js";

/**
 * Adapt Ethereum and PulseChain pools to viem, chosen by the client's chain. One adapter shares equivalent client pools;
 * different timeouts or retry counts use separate pools with the same chain's budgets.
 */
export function asViemTransport(options: EthereumOptions = {}): Transport<"smartRpc", RpcPool> {
  const scope = options.sharing?.scope ?? createPoolScope();
  return (parameters) => {
    if (options.chainId !== undefined && parameters.chain !== undefined && options.chainId !== parameters.chain.id) {
      throw new Error(`asViemTransport() chain ${parameters.chain.id} does not match configured chain ${options.chainId}.`);
    }
    const chainId = options.chainId ?? parameters.chain?.id ?? 1;
    const timeout = options.timeout ?? parameters.timeout ?? 10_000;
    const retryCount = options.retryCount ?? parameters.retryCount ?? 2;
    const baseKey = options.sharing?.key;
    const key = baseKey !== undefined
      ? (baseKey.trim() === "" ? baseKey : JSON.stringify([baseKey, chainId, timeout, retryCount]))
      : JSON.stringify([chainId, timeout, retryCount]);
    const budgetKey = options.sharing?.budgetKey ?? baseKey ?? "viem";
    const poolOptions = { ...options, timeout, retryCount, sharing: { scope, key, budgetKey } };
    const pool = chainId === PULSECHAIN_CHAIN_ID ? pulsechain(poolOptions) : ethereum({ ...poolOptions, chainId });
    const request = (({ method, params }, requestOptions) =>
      pool.request({
        method,
        params,
        signal: requestOptions?.signal,
      })) as EIP1193RequestFn;
    return {
      config: {
        key: "smartRpc",
        methods: undefined,
        name: "Smart RPC",
        request,
        retryCount: 0,
        retryDelay: options.retryDelay ?? 0,
        timeout,
        type: "smartRpc",
      },
      request,
      value: pool,
    };
  };
}
