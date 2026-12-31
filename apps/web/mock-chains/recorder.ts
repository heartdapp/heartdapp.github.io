import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Address,
  type Chain,
  createPublicClient,
  type Hash,
  type Hex,
  http,
  numberToHex,
  type PublicClient,
  parseAbi,
} from "viem";
import { mainnet, pulsechain } from "viem/chains";
import {
  HEX_ADDRESS,
  hexDaySlots,
  type SavedChain,
  type StateSource,
  word,
} from "../src/mock/chain";

/** Both keep old blocks, so a run that takes a while still reads the block it started from. */
const SERVERS: Record<number, { chain: Chain; url: string }> = {
  1: { chain: mainnet, url: "https://eth.drpc.org" },
  369: { chain: pulsechain, url: "https://rpc.pulsechain.com" },
};
/**
 * Ethereum keeps old block hashes in these two, and writes to them in every block. Nothing here reads them, so the
 * copy does without.
 */
const SYSTEM: Address[] = [
  "0x000f3df6d732807ef1319fb7b8bb8522d0beac02",
  "0x0000f90827f1c53a10cb7a02335b175320002935",
];
const CACHE = join(tmpdir(), "heartican-mock-chains");
const hexAbi = parseAbi([
  "function globalInfo() view returns (uint256[13])",
  "function dailyDataRange(uint256 beginDay, uint256 endDay) view returns (uint256[] list)",
]);

interface Cache {
  block: SavedChain["block"];
  hexDays: Hex[];
  codes: Record<Address, Hex>;
  accounts: Record<Address, { balance: Hex; nonce: Hex }>;
  slots: Record<Address, Record<Hash, Hex>>;
}

/** Reads the real chain at one block, and remembers everything that was asked for. */
export interface Recorder {
  source: StateSource;
  real: PublicClient;
  block: SavedChain["block"];
  hexDays: Hex[];
  codes: Record<Address, Hex>;
  accounts: Cache["accounts"];
  slots: Cache["slots"];
  save(): void;
}

/** `blockNumber` picks an earlier run's block, which is then read from this computer. */
export async function record(
  chainId: number,
  blockNumber?: bigint,
): Promise<Recorder> {
  const server = SERVERS[chainId];
  if (!server) throw new Error(`No server for chain ${chainId}`);
  const real = createPublicClient({
    chain: server.chain,
    transport: http(server.url, { retryCount: 6, retryDelay: 400 }),
  });
  const number = blockNumber ?? (await real.getBlockNumber()) - 3n;
  const at = { blockNumber: number } as const;
  const tag = numberToHex(number);
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, `${chainId}-${number}.json`);
  let cache: Cache;
  try {
    cache = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    const hex = { address: HEX_ADDRESS, abi: hexAbi, ...at } as const;
    const [block, info] = await Promise.all([
      real.request({
        method: "eth_getBlockByNumber",
        params: [tag, false],
      }),
      real.readContract({ ...hex, functionName: "globalInfo" }),
    ]);
    // Thousands of days, which would take minutes one by one.
    const days = await real.readContract({
      ...hex,
      functionName: "dailyDataRange",
      args: [0n, info[4]],
    });
    cache = {
      block: block as unknown as SavedChain["block"],
      hexDays: days.map((day) => numberToHex(day)),
      codes: {},
      accounts: {},
      slots: {},
    };
  }
  const { block, hexDays, codes, accounts, slots } = cache;
  const daySlots = hexDaySlots(hexDays);
  return {
    real,
    block,
    hexDays,
    codes,
    accounts,
    slots,
    save: () => writeFileSync(file, JSON.stringify(cache)),
    source: {
      // What earlier runs read of this block.
      known: () =>
        Object.fromEntries(
          Object.entries(accounts).flatMap(([address, account]) => {
            const code = codes[address as Address];
            if (code === undefined) return [];
            const storage = {
              ...(address === HEX_ADDRESS && daySlots),
              ...slots[address as Address],
            };
            for (const slot of Object.keys(storage) as Hash[])
              storage[slot] = word(storage[slot] ?? "0x0");
            return [[address, { ...account, code, storage }]];
          }),
        ),
      block: () => block,
      code: async (address) => {
        if (SYSTEM.includes(address)) return "0x";
        codes[address] ??= (await real.getCode({ address, ...at })) ?? "0x";
        return codes[address];
      },
      account: async (address) => {
        accounts[address] ??= await Promise.all([
          real.getBalance({ address, ...at }),
          real.getTransactionCount({ address, ...at }),
        ]).then(([balance, nonce]) => ({
          balance: numberToHex(balance),
          nonce: numberToHex(nonce),
        }));
        return accounts[address];
      },
      slot: async (address, slot) => {
        const day = address === HEX_ADDRESS && daySlots[slot];
        if (day) return day;
        slots[address] ??= {};
        const known = slots[address];
        known[slot] ??= numberToHex(
          BigInt(
            (await real.getStorageAt({
              address,
              slot: word(slot),
              ...at,
            })) ?? "0x0",
          ),
        );
        return known[slot];
      },
    },
  };
}
