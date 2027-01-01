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

/** Minimum independent audited operators that must verify every chain. */
export const REQUIRED_ONCHAIN_OPERATORS = 2;

/**
 * Audited operators per chain (from `@heartdapp/smart-rpc`'s audited registries), ordered by
 * keyless batch reliability. At least `REQUIRED_ONCHAIN_OPERATORS` independent operators must
 * succeed and agree; backups are tried only on transient transport outages, never to mask a
 * `WrongChainError` or contract mismatch.
 */
export const rpcUrls: Record<ChainId, readonly string[]> = {
  1: [
    "https://ethereum-rpc.publicnode.com",
    "https://ethereum-public.nodies.app",
    "https://eth.drpc.org",
    "https://mainnet.rpc.sentio.xyz",
    "https://mainnet.gateway.tenderly.co",
  ],
  369: [
    "https://rpc.pulsechain.com",
    "https://pulsechain-rpc.publicnode.com",
    "https://builder.pulsonic.cloud/rpc",
  ],
};

/** Per-endpoint JSON-RPC batch caps from `packages/smart-rpc/src/ethereum/registry.ts`. */
const RPC_BATCH_SIZE: Record<string, number> = {
  "https://eth.drpc.org": 3,
  "https://mainnet.rpc.sentio.xyz": 5,
};

/** Runs async work over `items` in bounded sequential chunks so keyless RPCs are not rate-limited by burst floods. */
export async function mapInChunks<T, R>(
  items: readonly T[],
  chunkSize: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const size = Math.max(1, chunkSize);
  const results: R[] = [];
  for (let start = 0; start < items.length; start += size) {
    const chunk = items.slice(start, start + size);
    const chunkResults = await Promise.all(
      chunk.map((item, offset) => fn(item, start + offset)),
    );
    results.push(...chunkResults);
  }
  return results;
}

/** Thrown when an RPC endpoint serves a different chainId than requested (hard failure, never an outage). */
export class WrongChainError extends Error {
  readonly expected: ChainId;
  readonly actual: number;

  constructor(expected: ChainId, actual: number) {
    super(`serves chain ${actual}, expected ${expected}`);
    this.name = "WrongChainError";
    this.expected = expected;
    this.actual = actual;
  }
}

export function createRpcClient(url: string): PublicClient {
  return createPublicClient({
    transport: http(url, {
      batch: { batchSize: RPC_BATCH_SIZE[url] ?? 10 },
      retryCount: 4,
      retryDelay: 250,
      // They answer in under a second. Now and then a request hangs, and asking again is quicker.
      timeout: 10_000,
      fetchOptions: { redirect: "error" },
    }),
  });
}

/** What one endpoint says a contract is. A missing value means the contract has no such getter. */
export interface OnchainState {
  /** The bytecode that runs. For a proxy, the implementation's. */
  code?: Hex;
  codeHash?: Hex;
  implementation?: Address;
  implementationCodeHash?: Hex;
  /** Proxy slot anomalies or storage-slot vs `implementation()` getter disagreements. */
  proxyIssues?: string[];
  name?: string;
  symbol?: string;
  decimals?: number;
  tokens?: [Address, Address];
  fee?: number;
}

export const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const implementationAbi = parseAbi([
  "function implementation() view returns (address)",
]);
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

/**
 * Standard proxy implementation storage slots, ordered by precedence:
 * 1. EIP-1967 (`bytes32(uint256(keccak256("eip1967.proxy.implementation")) - 1)`)
 * 2. OpenZeppelin legacy (`keccak256("org.zeppelinos.proxy.implementation")`, used by USDC `FiatTokenProxy`)
 * 3. EternalStorage (`keccak256("implementation")`)
 */
export const IMPLEMENTATION_SLOTS: readonly Hex[] = [
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
  "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3",
  "0x8ba0ed1f62da1d3048614c2c1feb566f041c8467eb00fb8294776a9179dc1643",
];

/** EIP-1967 Beacon slot (`bytes32(uint256(keccak256("eip1967.proxy.beacon")) - 1)`). */
export const BEACON_SLOT: Hex =
  "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";

const lower = (address: string) => address.toLowerCase() as Address;
const isZeroAddress = (address: string) => /^0x0{40}$/i.test(address);

const hashOf = (code: Hex | undefined) => code && keccak256(code);

/**
 * Validates and decodes an address stored in a 32-byte EVM storage word.
 * Left-pads unpadded RPC responses and rejects dirty non-zero upper 12 bytes.
 */
export function parseSlotAddress(word: Hex | undefined): {
  address?: Address;
  error?: string;
} {
  if (!word) return {};
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(word)) {
    return { error: `invalid implementation storage word: ${word}` };
  }
  const padded = word.slice(2).padStart(64, "0");
  if (/^0+$/.test(padded)) return {};
  if (!/^0{24}$/.test(padded.slice(0, 24))) {
    return {
      error: `implementation storage slot has non-zero upper bytes: 0x${padded}`,
    };
  }
  return { address: lower(getAddress(`0x${padded.slice(24)}`)) };
}

export interface StorageReader {
  getStorageAt(params: {
    address: Address;
    slot: Hex;
  }): Promise<Hex | undefined>;
  readContract(params: {
    address: Address;
    abi: typeof implementationAbi;
    functionName: "implementation";
  }): Promise<Address>;
}

export async function readImplementationSlot(
  client: StorageReader,
  address: Address,
): Promise<{ address?: Address; error?: string }> {
  const words = await Promise.all(
    [...IMPLEMENTATION_SLOTS, BEACON_SLOT].map((slot) =>
      client.getStorageAt({ address, slot }),
    ),
  );
  // Inspect EVERY slot (never short-circuit on slot 0) so an unused EIP-1967 slot 0 cannot shadow
  // an active malicious upgrade in OZ-legacy slot 1 (USDC), EternalStorage slot 2, or Beacon slot 3.
  const populated: { slot: Hex; address: Address }[] = [];
  for (let index = 0; index < IMPLEMENTATION_SLOTS.length; index += 1) {
    const parsed = parseSlotAddress(words[index]);
    if (parsed.error) return parsed;
    if (parsed.address) {
      populated.push({
        slot: IMPLEMENTATION_SLOTS[index] as Hex,
        address: parsed.address,
      });
    }
  }
  const beacon = parseSlotAddress(words[IMPLEMENTATION_SLOTS.length]);
  if (beacon.error) return beacon;
  if (beacon.address) {
    try {
      const impl = await client.readContract({
        address: beacon.address,
        abi: implementationAbi,
        functionName: "implementation",
      });
      if (!impl || isZeroAddress(impl)) {
        return {
          error: `beacon ${beacon.address} returned zero implementation address`,
        };
      }
      populated.push({ slot: BEACON_SLOT, address: lower(impl) });
    } catch (error) {
      return {
        error: `beacon ${beacon.address} implementation() failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  if (populated.length === 0) return {};
  const distinct = [...new Set(populated.map((item) => item.address))];
  if (distinct.length > 1) {
    return {
      error: `multiple proxy implementation slots disagree (${distinct.join(" vs ")})`,
    };
  }
  return { address: distinct[0] };
}

/**
 * Always reads canonical proxy storage slots FIRST; never allows `implementation()` to skip slot verification.
 * Flags storage-slot vs `implementation()` getter disagreement and detects undeclared proxies.
 */
export async function resolveProxyImplementation(
  client: StorageReader,
  contract: Pick<Contract, "address" | "implementation">,
  getter: string | undefined,
): Promise<{ implementation?: Address; issues: string[] }> {
  const issues: string[] = [];
  const slot = await readImplementationSlot(client, contract.address);
  if (slot.error) issues.push(slot.error);

  const getterAddress =
    getter && !isZeroAddress(getter) ? lower(getter) : undefined;
  if (slot.address && getterAddress && slot.address !== getterAddress) {
    issues.push(
      `implementation() getter (${getterAddress}) disagrees with storage slot (${slot.address})`,
    );
  }

  // Prefer the canonical storage slot over `implementation()`. Only fall back to `implementation()`
  // when a declared proxy uses a non-standard slot (e.g., EternalStorageProxy slot 0x08).
  const implementation =
    slot.address ?? (contract.implementation ? getterAddress : undefined);

  return { implementation, issues };
}

/** Reads every contract from one endpoint. Throws if the endpoint fails or serves another chain. */
export async function readContracts(
  url: string,
  chainId: ChainId,
  contracts: Contract[],
  client: PublicClient = createRpcClient(url),
): Promise<OnchainState[]> {
  const servedChain = await client.getChainId();
  if (servedChain !== chainId) throw new WrongChainError(chainId, servedChain);

  const batchSize = RPC_BATCH_SIZE[url] ?? 10;
  const codeChunkSize = batchSize * 2;
  const slotChunkSize = Math.max(
    1,
    Math.floor((batchSize * 2) / (IMPLEMENTATION_SLOTS.length + 1)),
  );

  const [codes, answers] = await Promise.all([
    mapInChunks(contracts, codeChunkSize, ({ address }) =>
      client.getCode({ address }),
    ),
    client.multicall({
      multicallAddress: MULTICALL3,
      contracts: contracts.flatMap(({ address }) =>
        GETTERS.map((functionName) => ({ address, abi, functionName })),
      ),
    }),
  ]);

  return mapInChunks(contracts, slotChunkSize, async (contract, index) => {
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

    const { implementation, issues } = await resolveProxyImplementation(
      client,
      contract,
      get("implementation") as string | undefined,
    );
    if (issues.length) state.proxyIssues = issues;
    if (implementation) {
      state.implementation = implementation;
      state.code = await client.getCode({ address: implementation });
      state.implementationCodeHash = hashOf(state.code);
    }
    return state;
  });
}
