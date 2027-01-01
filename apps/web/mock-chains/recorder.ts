import { randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Address,
  type Chain,
  concat,
  createPublicClient,
  type Hash,
  type Hex,
  http,
  numberToHex,
  type PublicClient,
  parseAbi,
  size,
  slice,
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
const CACHE = join(tmpdir(), "heartdapp-mock-chains");
const HEX_KEY_RE = /^0x[0-9a-f]+$/i;

function ensurePrivateCacheDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(
      `Unsafe mock-chains cache path (not a real directory): ${dir}`,
    );
  }
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    throw new Error(
      `Unsafe mock-chains cache directory owned by uid ${stat.uid}: ${dir}`,
    );
  }
}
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
  /** Keeps it on this computer, for a run that starts from the same block. */
  save(): void;
  /** Adds what another run read of the same block. */
  add(more: Omit<Cache, "block" | "hexDays">): void;
}

/** Returns the storage at each slot in the call data. Put in place of a contract's code, for one call. */
const READER = "0x60005b80361460145780355481526020016002565b366000f3";
const SLOTS_PER_CALL = 500;

/**
 * Reads all that an earlier copy needed, many slots at once. A contract only says which piece of storage it wants
 * next once it has the last one, so asking for them as they come takes most of an hour.
 */
export async function readAhead(
  { real, source, slots, block }: Recorder,
  { accounts }: SavedChain,
  empty: Record<Address, Hash[]>,
): Promise<void> {
  const blockNumber = BigInt(block.number as Hex);
  // One after another, as public servers don't take many questions at once.
  for (const address of Object.keys(accounts) as Address[]) {
    await source.account(address);
    await source.code(address);
    const known = { ...slots[address] };
    const wanted = [
      ...(Object.keys(accounts[address]?.storage ?? {}) as Hash[]),
      ...(empty[address] ?? []),
    ].filter((slot) => known[slot] === undefined);
    for (let from = 0; from < wanted.length; from += SLOTS_PER_CALL) {
      const some = wanted.slice(from, from + SLOTS_PER_CALL);
      const { data = "0x" } = await real.call({
        to: address,
        data: concat(some.map((slot) => word(slot))),
        blockNumber,
        stateOverride: [{ address, code: READER }],
      });
      if (size(data) !== some.length * 32)
        throw new Error(`${address} gave ${size(data)} bytes`);
      for (const [index, slot] of some.entries())
        known[slot] = numberToHex(
          BigInt(slice(data, index * 32, (index + 1) * 32)),
        );
    }
    slots[address] = known;
  }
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
    transport: http(server.url, {
      retryCount: 6,
      retryDelay: 400,
      fetchOptions: { redirect: "error" },
    }),
  });
  const servedChain = await real.getChainId();
  if (servedChain !== chainId) {
    throw new Error(
      `RPC ${server.url} served chain ${servedChain}, expected ${chainId}`,
    );
  }
  const number = blockNumber ?? (await real.getBlockNumber()) - 3n;
  const at = { blockNumber: number } as const;
  const tag = numberToHex(number);
  ensurePrivateCacheDir(CACHE);
  const file = join(CACHE, `${chainId}-${number}.json`);
  let cache: Cache;
  try {
    const loaded = JSON.parse(readFileSync(file, "utf8")) as Cache;
    if (!loaded?.block || typeof loaded.block !== "object")
      throw new Error("Cached block is missing");
    cache = loaded;
  } catch {
    const hex = { address: HEX_ADDRESS, abi: hexAbi, ...at } as const;
    const [block, info] = await Promise.all([
      real.request({
        method: "eth_getBlockByNumber",
        params: [tag, false],
      }),
      real.readContract({ ...hex, functionName: "globalInfo" }),
    ]);
    if (!block || typeof block !== "object")
      throw new Error(`No block ${number} on chain ${chainId}`);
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
    save: () => {
      ensurePrivateCacheDir(CACHE);
      const temp = `${file}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
      writeFileSync(temp, JSON.stringify(cache), { flag: "wx", mode: 0o600 });
      renameSync(temp, file);
    },
    add(more) {
      for (const [address, code] of Object.entries(more.codes)) {
        if (HEX_KEY_RE.test(address)) codes[address as Address] = code;
      }
      for (const [address, account] of Object.entries(more.accounts)) {
        if (HEX_KEY_RE.test(address)) accounts[address as Address] = account;
      }
      for (const [address, read] of Object.entries(more.slots)) {
        if (!HEX_KEY_RE.test(address)) continue;
        const addr = address as Address;
        let target = slots[addr];
        if (!target) {
          target = Object.create(null) as Record<Hash, Hex>;
          slots[addr] = target;
        }
        for (const [slot, val] of Object.entries(read)) {
          if (HEX_KEY_RE.test(slot)) target[slot as Hash] = val;
        }
      }
    },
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
