import {
  createPublicClient,
  getAddress,
  type Hex,
  http,
  keccak256,
  type PublicClient,
  parseAbi,
} from "viem";
import type { Address, ChainId, Contract } from "../src/index.js";

/** Two operators per chain, so one bad endpoint cannot vouch for a contract. */
export const rpcUrls: Record<ChainId, [string, string]> = {
  1: ["https://ethereum-rpc.publicnode.com", "https://rpc.mevblocker.io"],
  369: ["https://rpc.pulsechain.com", "https://pulsechain-rpc.publicnode.com"],
};

/** What one endpoint says a contract is. A missing value means the contract has no such getter. */
export interface OnchainState {
  /** The bytecode that runs. For a proxy, the implementation's. */
  code?: Hex;
  codeHash?: Hex;
  implementation?: Address;
  implementationCodeHash?: Hex;
  name?: string;
  symbol?: string;
  decimals?: number;
  tokens?: [Address, Address];
  fee?: number;
}

export const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
  "function implementation() view returns (address)",
]);
const GETTERS = [
  "name",
  "symbol",
  "decimals",
  "token0",
  "token1",
  "fee",
  "implementation",
] as const;

/** Where proxies without a public `implementation()` keep it: OpenZeppelin's old slot (USDC), then EIP-1967. */
const IMPLEMENTATION_SLOTS: Hex[] = [
  "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3",
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
];

const lower = (address: string) => address.toLowerCase() as Address;

const hashOf = (code: Hex | undefined) => code && keccak256(code);

async function readImplementationSlot(
  client: PublicClient,
  address: Address,
): Promise<Address | undefined> {
  for (const slot of IMPLEMENTATION_SLOTS) {
    const word = await client.getStorageAt({ address, slot });
    if (word && BigInt(word) !== 0n)
      return lower(getAddress(`0x${word.slice(-40)}`));
  }
  return undefined;
}

/** Reads every contract from one endpoint. Throws if the endpoint fails or serves another chain. */
export async function readContracts(
  url: string,
  chainId: ChainId,
  contracts: Contract[],
): Promise<OnchainState[]> {
  const client = createPublicClient({
    transport: http(url, {
      batch: { batchSize: 20 },
      retryCount: 4,
      // They answer in under a second. Now and then a request hangs, and asking again is quicker.
      timeout: 8_000,
    }),
  });
  const servedChain = await client.getChainId();
  if (servedChain !== chainId) throw new Error(`serves chain ${servedChain}`);

  const [codes, answers] = await Promise.all([
    Promise.all(contracts.map(({ address }) => client.getCode({ address }))),
    client.multicall({
      multicallAddress: MULTICALL3,
      contracts: contracts.flatMap(({ address }) =>
        GETTERS.map((functionName) => ({ address, abi, functionName })),
      ),
    }),
  ]);

  return Promise.all(
    contracts.map(async (contract, index) => {
      const get = (getter: (typeof GETTERS)[number]) =>
        answers[index * GETTERS.length + GETTERS.indexOf(getter)]?.result;
      const state: OnchainState = {
        code: codes[index],
        codeHash: hashOf(codes[index]),
        name: get("name") as string | undefined,
        symbol: get("symbol") as string | undefined,
        decimals: get("decimals") as number | undefined,
        fee: get("fee") as number | undefined,
      };
      const token0 = get("token0") as string | undefined;
      const token1 = get("token1") as string | undefined;
      if (token0 && token1) state.tokens = [lower(token0), lower(token1)];
      if (contract.implementation) {
        const getter = get("implementation") as string | undefined;
        const implementation = getter
          ? lower(getter)
          : await readImplementationSlot(client, contract.address);
        if (implementation) {
          state.implementation = implementation;
          state.code = await client.getCode({ address: implementation });
          state.implementationCodeHash = hashOf(state.code);
        }
      }
      return state;
    }),
  );
}
