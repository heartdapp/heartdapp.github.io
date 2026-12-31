import { type Config, multicall } from "@wagmi/core";
import {
  type Address,
  type ContractFunctionParameters,
  erc20Abi,
  parseAbi,
} from "viem";
import { mainnet, pulsechain } from "wagmi/chains";
import {
  type ChainSnapshot,
  type PoolState,
  poolsOn,
  tokensOn,
} from "./valuation";

const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const SNAPSHOT_BATCH_SIZE = 16_384;

export const multicallAbi = parseAbi([
  "function getEthBalance(address) view returns (uint256)",
]);
export const pairAbi = parseAbi([
  "function getReserves() view returns (uint112, uint112, uint32)",
]);
// 9mm's fee is a uint32, where Uniswap's is a uint8.
export const v3Abi = parseAbi([
  "function slot0() view returns (uint160, int24, uint16, uint16, uint16, uint32, bool)",
  "function liquidity() view returns (uint128)",
]);

export const portfolioChains = [
  {
    id: mainnet.id,
    name: "Ethereum",
    symbol: "ETH",
    wrapped: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
  },
  {
    id: pulsechain.id,
    name: "PulseChain",
    symbol: "PLS",
    wrapped: "0xa1077a294dde1b09bb078844df40758a5d0f9a27",
  },
] as const;

export type PortfolioChain = (typeof portfolioChains)[number];

type SnapshotSpec =
  | { kind: "native" }
  | { kind: "balance"; address: Address }
  | { kind: "v3Slot0"; address: Address }
  | { kind: "v3Liquidity"; address: Address }
  | { kind: "v2Reserves"; address: Address };

/** Reads balances and pool states on one chain. Tolerates individual contract failures, throwing only if all calls fail. */
export async function readSnapshot(
  config: Config,
  { id: chainId, symbol, wrapped }: PortfolioChain,
  account: Address,
): Promise<ChainSnapshot> {
  const tokens = tokensOn(chainId);
  const pools = poolsOn(chainId);
  const v3Pools = pools.filter((pool) => pool.fee !== undefined);
  const pairs = pools.filter((pool) => pool.fee === undefined);

  const specs: SnapshotSpec[] = [];
  const calls: ContractFunctionParameters[] = [];
  const push = (spec: SnapshotSpec, call: ContractFunctionParameters) => {
    specs.push(spec);
    calls.push(call);
  };

  push(
    { kind: "native" },
    {
      address: MULTICALL3,
      abi: multicallAbi,
      functionName: "getEthBalance",
      args: [account],
    },
  );
  for (const { address } of tokens) {
    push(
      { kind: "balance", address },
      {
        address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [account],
      },
    );
  }
  for (const { address } of v3Pools) {
    push(
      { kind: "v3Slot0", address },
      {
        address,
        abi: v3Abi,
        functionName: "slot0",
      },
    );
    push(
      { kind: "v3Liquidity", address },
      {
        address,
        abi: v3Abi,
        functionName: "liquidity",
      },
    );
  }
  for (const { address } of pairs) {
    push(
      { kind: "v2Reserves", address },
      {
        address,
        abi: pairAbi,
        functionName: "getReserves",
      },
    );
  }

  const results = await multicall(config, {
    chainId,
    allowFailure: true,
    batchSize: SNAPSHOT_BATCH_SIZE,
    contracts: calls,
  });
  if (results.every(({ status }) => status === "failure")) {
    throw new Error("Could not read chain snapshot");
  }

  let nativeBalance = 0n;
  const balances = new Map<string, bigint>();
  const v3Prices = new Map<string, bigint>();
  const v3Liquidity = new Map<string, bigint>();
  const states = new Map<string, PoolState>();

  for (let index = 0; index < specs.length; index += 1) {
    const spec = specs[index];
    const entry = results[index];
    if (!spec || !entry || entry.status !== "success") continue;
    const { result } = entry;
    switch (spec.kind) {
      case "native":
        if (typeof result === "bigint") nativeBalance = result;
        break;
      case "balance":
        if (typeof result === "bigint") balances.set(spec.address, result);
        break;
      case "v3Slot0":
        if (Array.isArray(result) && typeof result[0] === "bigint") {
          v3Prices.set(spec.address, result[0]);
        }
        break;
      case "v3Liquidity":
        if (typeof result === "bigint") v3Liquidity.set(spec.address, result);
        break;
      case "v2Reserves":
        if (
          Array.isArray(result) &&
          typeof result[0] === "bigint" &&
          typeof result[1] === "bigint"
        ) {
          states.set(spec.address, { reserves: [result[0], result[1]] });
        }
        break;
    }
  }

  for (const { address } of v3Pools) {
    const sqrtPriceX96 = v3Prices.get(address);
    const liquidity = v3Liquidity.get(address);
    if (sqrtPriceX96 !== undefined && liquidity !== undefined) {
      states.set(address, { sqrtPriceX96, liquidity });
    }
  }

  return {
    chainId,
    native: { symbol, wrapped, balance: nativeBalance },
    balances,
    pools: states,
    updatedAt: Date.now(),
  };
}
