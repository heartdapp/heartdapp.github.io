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
export const multicallAbi = parseAbi([
  "function getEthBalance(address) view returns (uint256)",
]);
export const pairAbi = parseAbi([
  "function getReserves() view returns (uint112, uint112, uint32)",
]);
// 9mm's fee is a uint32, where Uniswap's is a uint8.
export const v3Abi = parseAbi([
  "function slot0() view returns (uint160, int24, uint16, uint16, uint16, uint32, bool)",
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

/** Reads every balance and pool in one call, so they all come from the same block. Throws if any read fails. */
export async function readSnapshot(
  config: Config,
  { id: chainId, symbol, wrapped }: PortfolioChain,
  account: Address,
): Promise<ChainSnapshot> {
  const tokens = tokensOn(chainId);
  const pools = poolsOn(chainId);
  // Only V3 pools list a fee.
  const v3Pools = pools.filter((pool) => pool.fee !== undefined);
  const pairs = pools.filter((pool) => pool.fee === undefined);
  const calls: ContractFunctionParameters[] = [
    {
      address: MULTICALL3,
      abi: multicallAbi,
      functionName: "getEthBalance",
      args: [account],
    },
    ...tokens.map(({ address }) => ({
      address,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [account],
    })),
    ...v3Pools.map(({ address }) => ({
      address,
      abi: v3Abi,
      functionName: "slot0",
    })),
    ...pairs.map(({ address }) => ({
      address,
      abi: pairAbi,
      functionName: "getReserves",
    })),
  ];
  const results: unknown[] = await multicall(config, {
    chainId,
    allowFailure: false,
    // No limit, so this stays a single request.
    batchSize: 0,
    contracts: calls,
  });

  const poolResults = results.slice(1 + tokens.length);
  const states = new Map<string, PoolState>();
  v3Pools.forEach(({ address }, index) => {
    const [sqrtPriceX96] = poolResults[index] as [bigint];
    states.set(address, { sqrtPriceX96 });
  });
  pairs.forEach(({ address }, index) => {
    const [reserve0, reserve1] = poolResults[v3Pools.length + index] as [
      bigint,
      bigint,
    ];
    states.set(address, { reserves: [reserve0, reserve1] });
  });
  return {
    chainId,
    native: { symbol, wrapped, balance: results[0] as bigint },
    balances: new Map(
      tokens.map(({ address }, index) => [
        address,
        results[1 + index] as bigint,
      ]),
    ),
    pools: states,
  };
}
