import {
  createWasmBackend,
  type WasmSource,
} from "@heartdapp/mock-evm/browser";
import {
  type Address,
  decodeAbiParameters,
  encodeAbiParameters,
  type Hash,
  type Hex,
  keccak256,
  numberToHex,
  RpcRequestError,
} from "viem";
import { type RpcObject, SENT_METHOD, type SentTransaction } from "./sent";
import { DEMO_TWAP_ADDRESS, TWAP_SWAP_RUNTIME_BYTECODE } from "./twap-bytecode";

/*
 * One of Demo's two chains: TEVM's engine, started from a saved copy of the real chain. The copy has the
 * contracts and the storage they use, so everything on it behaves as it does on the real one.
 * mock-chains/build.ts makes the copies.
 */

export interface SavedAccount {
  balance?: Hex;
  nonce?: Hex;
  /** Its place in the list of code. Missing for an ordinary wallet. */
  code?: number;
  storage?: Record<Hex, Hex>;
}

/** Code that is the same as another's but for a few places, such as the tokens of a pool. */
export interface SimilarCode {
  /** The other's place in the list, which comes before this one's. */
  like: number;
  /** Where it differs, and what is there instead. */
  parts: [start: number, text: string][];
}

export interface SavedChain {
  chainId: number;
  /** The last block of the copy. The chain goes on from here. */
  block: RpcObject;
  /** Contracts that are the same share their code. */
  codes: (Hex | SimilarCode)[];
  accounts: Record<Address, SavedAccount>;
  /** What HEX paid each day, whose slots are worked out here instead of saved. */
  hexDays: Hex[];
  /** What the demo wallet sent before the copy was made, oldest first. */
  sent: SentTransaction[];
}

export interface RpcRequest {
  method: string;
  params?: unknown;
}

export interface MockChain {
  request(request: RpcRequest): Promise<unknown>;
  close(): void;
}

export const HEX_ADDRESS = "0x2b591e99afe9f32eaa6214f7b7629768c40eeb39";
const HEX_DAYS_SLOT = 6n;
const BATCH_LIMIT = 256;
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const AGGREGATE3_SELECTOR = "0x82ad56cb";
const ZERO_PAD = "0".repeat(64);
const ZERO_WORD = `0x${ZERO_PAD}` as Hash;
const NO_CODE = keccak256("0x");
const UPPER_HEX = /[A-F]/;

const decoder = new TextDecoder();
const encoder = new TextEncoder();

const AGGREGATE3_INPUT = [
  {
    type: "tuple[]",
    components: [
      { name: "target", type: "address" },
      { name: "allowFailure", type: "bool" },
      { name: "callData", type: "bytes" },
    ],
  },
] as const;

const AGGREGATE3_OUTPUT = [
  {
    type: "tuple[]",
    components: [
      { name: "success", type: "bool" },
      { name: "returnData", type: "bytes" },
    ],
  },
] as const;

const CACHEABLE_READS = new Set([
  "eth_call",
  "eth_getBlockByNumber",
  "eth_blockNumber",
  "eth_getBalance",
  "eth_getCode",
  "eth_getStorageAt",
]);

const PURE_READS = new Set([
  ...CACHEABLE_READS,
  "eth_chainId",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
  "eth_estimateGas",
  "eth_getBlockByHash",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_getTransactionCount",
  "eth_getBlockTransactionCountByHash",
  "eth_getBlockTransactionCountByNumber",
  "eth_getBlockReceipts",
  "eth_getLogs",
  "eth_getProof",
  "net_version",
  "web3_clientVersion",
  "anvil_metadata",
  "anvil_nodeInfo",
  "evm_snapshot",
  "anvil_snapshot",
  SENT_METHOD,
]);

const toLowerHex = (hex: string): Hex =>
  (UPPER_HEX.test(hex) ? hex.toLowerCase() : hex) as Hex;

const daySlotBuf = new Uint8Array(64);
daySlotBuf[63] = Number(HEX_DAYS_SLOT);
const daySlotView = new DataView(daySlotBuf.buffer);
const daySlotCache: Hash[] = [];

/** Where Solidity keeps a mapping's value. */
export const slotOf = (key: bigint | Address, slot: bigint | Hash): Hash =>
  keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }],
      [BigInt(key), BigInt(slot)],
    ),
  );

export const hexDaySlot = (day: number): Hash => {
  let slot = daySlotCache[day];
  if (slot !== undefined) return slot;
  if (!Number.isInteger(day) || day < 0 || day > 0xffffffff)
    return slotOf(BigInt(day), HEX_DAYS_SLOT);
  daySlotView.setUint32(28, day, false);
  slot = keccak256(daySlotBuf);
  daySlotCache[day] = slot;
  return slot;
};

const HEX_WORD_STR_RE = /^0x[0-9a-fA-F]{1,64}$/;
const HEX_BYTES_STR_RE = /^0x[0-9a-fA-F]*$/;

function assertHexString(value: string, label: string): string {
  if (!HEX_BYTES_STR_RE.test(value)) {
    throw new Error(`Invalid hex ${label}: ${value}`);
  }
  return value;
}

/** The engine takes every slot and value in full. */
export const word = (value: Hex | bigint): Hash => {
  if (typeof value === "string") {
    const len = value.length;
    if (len > 2 && len <= 66 && HEX_WORD_STR_RE.test(value)) {
      if (len === 66) return toLowerHex(value) as Hash;
      return `0x${ZERO_PAD.slice(0, 66 - len)}${value.slice(2).toLowerCase()}` as Hash;
    }
  } else if (value >= 0n && value < 1n << 256n) {
    const hex = value.toString(16);
    return `0x${ZERO_PAD.slice(0, 64 - hex.length)}${hex}` as Hash;
  }
  return numberToHex(BigInt(value), { size: 32 });
};

const isNormalizedWord = (slot: string): boolean =>
  slot.length === 66 && slot.startsWith("0x") && !UPPER_HEX.test(slot);

function normalizeStorage(
  rawStorage: Record<Hex, Hex> | undefined,
): Record<Hex, Hex> | undefined {
  if (!rawStorage) return undefined;
  const keys = Object.keys(rawStorage);
  let needsCopy = false;
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key !== undefined && !isNormalizedWord(key)) {
      needsCopy = true;
      break;
    }
  }
  if (!needsCopy) return rawStorage;
  const out: Record<Hex, Hex> = Object.create(null);
  for (let i = 0; i < keys.length; i += 1) {
    const rawSlot = keys[i] as Hex | undefined;
    if (rawSlot === undefined) continue;
    const value = rawStorage[rawSlot];
    if (value !== undefined) {
      const normalized = word(rawSlot);
      if (Object.hasOwn(out, normalized)) {
        throw new Error(
          `Duplicate storage slot after normalization: ${normalized}`,
        );
      }
      out[normalized] = value;
    }
  }
  return out;
}

function normalizeAccounts(
  rawAccounts: Record<Address, SavedAccount>,
): Record<Address, SavedAccount> {
  const keys = Object.keys(rawAccounts) as Address[];
  let needsCopy = false;
  for (let i = 0; i < keys.length; i += 1) {
    const rawAddress = keys[i];
    if (rawAddress === undefined) continue;
    if (UPPER_HEX.test(rawAddress)) {
      needsCopy = true;
      break;
    }
    const rawStorage = rawAccounts[rawAddress]?.storage;
    if (rawStorage) {
      for (const rawSlot of Object.keys(rawStorage)) {
        if (!isNormalizedWord(rawSlot)) {
          needsCopy = true;
          break;
        }
      }
      if (needsCopy) break;
    }
  }
  if (!needsCopy) return rawAccounts;
  const out: Record<Address, SavedAccount> = Object.create(null);
  for (let i = 0; i < keys.length; i += 1) {
    const rawAddress = keys[i];
    if (rawAddress === undefined) continue;
    const acc = rawAccounts[rawAddress];
    if (!acc) continue;
    const address = toLowerHex(rawAddress) as Address;
    if (Object.hasOwn(out, address)) {
      throw new Error(`Duplicate account after normalization: ${address}`);
    }
    const storage = normalizeStorage(acc.storage);
    out[address] =
      storage && storage !== acc.storage ? { ...acc, storage } : acc;
  }
  return out;
}

function normalizeEmpty(
  rawEmpty: Record<Address, Hash[]> | undefined,
): Record<Address, Hash[]> | undefined {
  if (!rawEmpty) return undefined;
  const keys = Object.keys(rawEmpty) as Address[];
  let needsCopy = false;
  for (let i = 0; i < keys.length; i += 1) {
    const rawAddress = keys[i];
    if (rawAddress === undefined) continue;
    if (UPPER_HEX.test(rawAddress)) {
      needsCopy = true;
      break;
    }
    const slots = rawEmpty[rawAddress];
    if (slots) {
      for (let j = 0; j < slots.length; j += 1) {
        const s = slots[j];
        if (s !== undefined && !isNormalizedWord(s)) {
          needsCopy = true;
          break;
        }
      }
      if (needsCopy) break;
    }
  }
  if (!needsCopy) return rawEmpty;
  const out: Record<Address, Hash[]> = {};
  for (let i = 0; i < keys.length; i += 1) {
    const rawAddress = keys[i];
    if (rawAddress === undefined) continue;
    const slots = rawEmpty[rawAddress];
    if (!slots) continue;
    out[toLowerHex(rawAddress) as Address] = slots.map((s) => word(s));
  }
  return out;
}

const getCodeAt = (
  codes: Hex[],
  code: number | undefined,
  address: Address,
): Hex => {
  if (code === undefined) return "0x";
  if (!Number.isInteger(code) || code < 0 || code >= codes.length) {
    throw new Error(`Invalid code index ${code} for ${address}`);
  }
  return codes[code] ?? "0x";
};

const serializeAccountNotification = (
  address: Address,
  balance: Hex,
  nonce: Hex,
  code: Hex,
  hexDays: Hex[],
  accStorage?: Record<Hex, Hex>,
  emptySlots?: Hash[],
): string => {
  assertHexString(address, "address");
  assertHexString(balance, "balance");
  assertHexString(nonce, "nonce");
  assertHexString(code, "code");
  const isHex = address === HEX_ADDRESS && hexDays.length > 0;
  if (!isHex && !accStorage && (!emptySlots || emptySlots.length === 0)) {
    return `{"jsonrpc":"2.0","method":"zevm_setAccount","params":["${address}",{"balance":"${balance}","nonce":"${nonce}","code":"${code}","storage":{}}]}`;
  }
  const parts: string[] = [];
  const seen = emptySlots && emptySlots.length > 0 ? new Set<string>() : null;
  if (accStorage) {
    for (const slot of Object.keys(accStorage) as Hash[]) {
      const value = accStorage[slot];
      if (value === undefined) continue;
      const safeSlot = word(slot);
      parts.push(`"${safeSlot}":"${word(value)}"`);
      if (seen) seen.add(safeSlot);
    }
  }
  if (isHex) {
    for (let day = 0; day < hexDays.length; day += 1) {
      const value = hexDays[day];
      if (value === undefined) continue;
      const slot = hexDaySlot(day);
      if (accStorage && accStorage[slot] !== undefined) continue;
      parts.push(`"${slot}":"${word(value)}"`);
      if (seen) seen.add(slot);
    }
  }
  if (emptySlots && seen) {
    for (let j = 0; j < emptySlots.length; j += 1) {
      const slot = emptySlots[j];
      if (slot !== undefined) {
        const safeSlot = word(slot);
        if (!seen.has(safeSlot)) {
          seen.add(safeSlot);
          parts.push(`"${safeSlot}":"${ZERO_WORD}"`);
        }
      }
    }
  }
  return `{"jsonrpc":"2.0","method":"zevm_setAccount","params":["${address}",{"balance":"${balance}","nonce":"${nonce}","code":"${code}","storage":{${parts.join(",")}}}]}`;
};

/** Compact quantity-style hex without leading zeroes, e.g. `"0x0"`. */
const shortHex = (hex: Hex): Hex => {
  let i = 2;
  const end = hex.length - 1;
  while (i < end && hex.charCodeAt(i) === 48) i += 1;
  return (i === 2 ? hex : `0x${hex.slice(i)}`) as Hex;
};

/** An account as the engine loads it. */
export interface LoadedAccount {
  balance: Hex;
  nonce: Hex;
  code: Hex;
  /** By the full names of its slots. */
  storage: Record<Hash, Hex>;
}

/** Where the engine gets its state. */
export interface StateSource {
  /**
   * Loaded before anything runs. The engine runs a call again from its start for every slot it has to ask for,
   * so a call that reads thousands would take minutes without this.
   */
  known(): Record<Address, LoadedAccount>;
  block(): RpcObject | Promise<RpcObject>;
  code(address: Address): Hex | Promise<Hex>;
  account(address: Address): AccountInfo | Promise<AccountInfo>;
  slot(address: Address, slot: Hash): Hex | Promise<Hex>;
  sent?: SentTransaction[];
  /** True when `known()` holds all state and missing reads are empty without an upstream fork. */
  complete?: boolean;
}
interface AccountInfo {
  balance: Hex;
  nonce: Hex;
}

type MissingHandler = (address: Address, slot?: Hash) => void;

interface SavedMeta {
  saved: SavedChain;
  accounts: Record<Address, SavedAccount>;
  onMissing?: MissingHandler;
  empty?: Record<Address, Hash[]>;
}

const SAVED_SOURCE = Symbol("savedSource");
interface SavedStateSource extends StateSource {
  [SAVED_SOURCE]?: SavedMeta;
}

/** HEX's list of days, by slot. */
export const hexDaySlots = (days: Hex[]): Record<Hash, Hex> => {
  const out: Record<Hash, Hex> = {};
  for (let day = 0; day < days.length; day += 1) {
    const value = days[day];
    if (value !== undefined) out[hexDaySlot(day)] = word(value);
  }
  return out;
};

/** The list of code in full. */
export function fullCodes(codes: SavedChain["codes"]): Hex[] {
  const full: Hex[] = [];
  for (let index = 0; index < codes.length; index += 1) {
    const code = codes[index];
    if (typeof code === "string") {
      full.push(code);
      continue;
    }
    if (
      !code ||
      !Number.isInteger(code.like) ||
      code.like < 0 ||
      code.like >= full.length
    ) {
      throw new Error(
        `Invalid SimilarCode.like (${code?.like}) at code index ${index}`,
      );
    }
    const base = full[code.like];
    if (base === undefined) {
      throw new Error(
        `Invalid SimilarCode.like (${code.like}) at code index ${index}`,
      );
    }
    let out = "";
    let pos = 0;
    let sorted = true;
    for (const [start, part] of code.parts) {
      if (start < pos) {
        sorted = false;
        break;
      }
      out += base.slice(pos, start) + part;
      pos = start + part.length;
    }
    if (sorted) {
      out += base.slice(pos);
      full.push(out as Hex);
    } else {
      let text: string = base;
      for (const [start, part] of code.parts)
        text = text.slice(0, start) + part + text.slice(start + part.length);
      full.push(text as Hex);
    }
  }
  return full;
}

/** Answers from a saved copy. What isn't in it was empty on the real chain, or was never read. */
export function savedSource(
  saved: SavedChain,
  /** Hears of everything that isn't in it. Without a slot, it is the whole account. */
  onMissing?: MissingHandler,
  /** Known-empty slots to preload as zero while keeping `onMissing` active for unrecorded slots. */
  rawEmpty?: Record<Address, Hash[]>,
): StateSource {
  const { hexDays } = saved;
  const accounts = normalizeAccounts(saved.accounts);
  const empty = normalizeEmpty(rawEmpty);
  let expandedCodes: Hex[] | undefined;
  const getCodes = () => (expandedCodes ??= fullCodes(saved.codes));
  const source: SavedStateSource = {
    complete: !onMissing,
    known: () => {
      const codes = getCodes();
      const out: Record<Address, LoadedAccount> = {};
      for (const address of Object.keys(accounts) as Address[]) {
        const acc = accounts[address];
        if (!acc) continue;
        const storage: Record<Hash, Hex> = {};
        if (address === HEX_ADDRESS) {
          for (let day = 0; day < hexDays.length; day += 1) {
            const value = hexDays[day];
            if (value !== undefined) storage[hexDaySlot(day)] = word(value);
          }
        }
        if (acc.storage) {
          for (const slot of Object.keys(acc.storage) as Hash[]) {
            const value = acc.storage[slot];
            if (value !== undefined) storage[slot] = word(value);
          }
        }
        const emptySlots = empty?.[address];
        if (emptySlots) {
          for (let i = 0; i < emptySlots.length; i += 1) {
            const slot = emptySlots[i];
            if (slot !== undefined && !(slot in storage))
              storage[slot] = ZERO_WORD;
          }
        }
        out[address] = {
          balance: acc.balance ?? "0x0",
          nonce: acc.nonce ?? "0x0",
          code: getCodeAt(codes, acc.code, address),
          storage,
        };
      }
      return out;
    },
    block: () => saved.block,
    code: (rawAddress) => {
      const address = toLowerHex(rawAddress) as Address;
      const acc = accounts[address];
      if (!acc) {
        onMissing?.(address);
        return "0x";
      }
      return getCodeAt(getCodes(), acc.code, address);
    },
    account: (rawAddress) => {
      const address = toLowerHex(rawAddress) as Address;
      const acc = accounts[address];
      if (acc?.code !== undefined) getCodeAt(getCodes(), acc.code, address);
      return {
        balance: acc?.balance ?? "0x0",
        nonce: acc?.nonce ?? "0x0",
      };
    },
    slot: (rawAddress, rawSlot) => {
      const address = toLowerHex(rawAddress) as Address;
      const slot = word(rawSlot);
      if (accounts[address]?.code !== undefined) onMissing?.(address, slot);
      return "0x0";
    },
    sent: saved.sent,
  };
  Object.defineProperty(source, SAVED_SOURCE, {
    value: { saved, accounts, onMissing, empty } satisfies SavedMeta,
  });
  return source;
}

const shiftHex = (value: unknown, offset: bigint): unknown =>
  typeof value === "string" && value.startsWith("0x")
    ? numberToHex(BigInt(value) + offset)
    : value;

const unshiftHex = (
  value: unknown,
  savedNumber: bigint,
  offset: bigint,
  clampToZero = false,
): unknown => {
  if (typeof value !== "string" || !value.startsWith("0x")) return value;
  const n = BigInt(value);
  if (n >= savedNumber) return numberToHex(n - offset);
  return clampToZero ? "0x0" : value;
};

function unshiftParams(
  method: string,
  params: unknown[],
  savedNumber: bigint,
  offset: bigint,
): unknown[] {
  switch (method) {
    case "eth_getBlockByNumber":
    case "eth_getBlockTransactionCountByNumber":
    case "eth_getUncleCountByBlockNumber":
    case "eth_getTransactionByBlockNumberAndIndex":
    case "eth_getBlockReceipts": {
      const next = unshiftHex(params[0], savedNumber, offset);
      if (next === params[0]) return params;
      return [next, ...params.slice(1)];
    }
    case "eth_getLogs":
    case "eth_newFilter": {
      const filter = params[0];
      if (!filter || typeof filter !== "object") return params;
      const f = filter as RpcObject;
      const fromBlock = unshiftHex(f.fromBlock, savedNumber, offset, true);
      const toBlock = unshiftHex(f.toBlock, savedNumber, offset, true);
      if (fromBlock === f.fromBlock && toBlock === f.toBlock) return params;
      const copy: RpcObject = { ...f };
      if (fromBlock !== f.fromBlock) copy.fromBlock = fromBlock;
      if (toBlock !== f.toBlock) copy.toBlock = toBlock;
      return [copy, ...params.slice(1)];
    }
    case "eth_feeHistory":
    case "eth_call":
    case "eth_estimateGas":
    case "eth_getBalance":
    case "eth_getCode":
    case "eth_getTransactionCount": {
      const next = unshiftHex(params[1], savedNumber, offset);
      if (next === params[1]) return params;
      const out = [...params];
      out[1] = next;
      return out;
    }
    case "eth_getStorageAt":
    case "eth_getProof": {
      const next = unshiftHex(params[2], savedNumber, offset);
      if (next === params[2]) return params;
      const out = [...params];
      out[2] = next;
      return out;
    }
    default:
      return params;
  }
}

function shiftLogs(logs: unknown, offset: bigint) {
  if (!Array.isArray(logs)) return;
  for (const item of logs) {
    if (item && typeof item === "object") {
      const log = item as RpcObject;
      if (typeof log.blockNumber === "string")
        log.blockNumber = shiftHex(log.blockNumber, offset);
    }
  }
}

function shiftReceipt(receipt: unknown, offset: bigint) {
  if (!receipt || typeof receipt !== "object") return;
  const r = receipt as RpcObject;
  if (typeof r.blockNumber === "string")
    r.blockNumber = shiftHex(r.blockNumber, offset);
  shiftLogs(r.logs, offset);
}

function shiftResult(method: string, result: unknown, offset: bigint): unknown {
  if (result == null) return result;
  switch (method) {
    case "eth_blockNumber":
      return shiftHex(result, offset);
    case "eth_getBlockByNumber":
    case "eth_getBlockByHash": {
      if (typeof result === "object") {
        const block = result as RpcObject;
        block.number = shiftHex(block.number, offset);
        if (Array.isArray(block.transactions)) {
          for (const tx of block.transactions) {
            if (tx && typeof tx === "object") {
              const t = tx as RpcObject;
              if (typeof t.blockNumber === "string")
                t.blockNumber = shiftHex(t.blockNumber, offset);
            }
          }
        }
      }
      return result;
    }
    case "eth_getTransactionReceipt":
      shiftReceipt(result, offset);
      return result;
    case "eth_getBlockReceipts":
      if (Array.isArray(result))
        for (const r of result) shiftReceipt(r, offset);
      return result;
    case "eth_getTransactionByHash":
    case "eth_getTransactionByBlockHashAndIndex":
    case "eth_getTransactionByBlockNumberAndIndex": {
      if (typeof result === "object") {
        const tx = result as RpcObject;
        if (typeof tx.blockNumber === "string")
          tx.blockNumber = shiftHex(tx.blockNumber, offset);
      }
      return result;
    }
    case "eth_getLogs":
    case "eth_getFilterLogs":
    case "eth_getFilterChanges":
      shiftLogs(result, offset);
      return result;
    case "eth_feeHistory": {
      if (typeof result === "object") {
        const fh = result as RpcObject;
        if (
          fh.oldestBlock === "0x0" &&
          Array.isArray(fh.baseFeePerGas) &&
          fh.baseFeePerGas.length > 1
        ) {
          fh.oldestBlock = numberToHex(1n + offset);
          fh.baseFeePerGas = fh.baseFeePerGas.slice(1);
          if (Array.isArray(fh.gasUsedRatio) && fh.gasUsedRatio.length > 0)
            fh.gasUsedRatio = fh.gasUsedRatio.slice(1);
          if (
            Array.isArray(fh.baseFeePerBlobGas) &&
            fh.baseFeePerBlobGas.length > 1
          )
            fh.baseFeePerBlobGas = fh.baseFeePerBlobGas.slice(1);
          if (
            Array.isArray(fh.blobGasUsedRatio) &&
            fh.blobGasUsedRatio.length > 0
          )
            fh.blobGasUsedRatio = fh.blobGasUsedRatio.slice(1);
          if (Array.isArray(fh.reward) && fh.reward.length > 0)
            fh.reward = fh.reward.slice(1);
        } else if (typeof fh.oldestBlock === "string") {
          fh.oldestBlock = shiftHex(fh.oldestBlock, offset);
        }
      }
      return result;
    }
    default:
      return result;
  }
}

interface SubcallItem {
  target: Address;
  allowFailure: boolean;
  callData: Hex;
}

interface SubcallResult {
  success: boolean;
  returnData: Hex;
}

const MAX_SUBCALL_CACHE = 16_384;
const ZERO_56 = "0".repeat(56);
const ZERO_24 = "0".repeat(24);
const WORD_ZERO = "0".repeat(64);
const WORD_ONE = `${"0".repeat(63)}1`;

const readWordU32 = (hex: string, off: number): number => {
  if (off + 64 > hex.length || !hex.startsWith(ZERO_56, off)) return -1;
  let val = 0;
  for (let i = off + 56; i < off + 64; i += 1) {
    const c = hex.charCodeAt(i);
    let n: number;
    if (c >= 48 && c <= 57) n = c - 48;
    else if (c >= 97 && c <= 102) n = c - 87;
    else if (c >= 65 && c <= 70) n = c - 55;
    else return -1;
    val = (val << 4) | n;
  }
  return val < 0 || val >= 0x20000000 ? -1 : val;
};

/** Fast ABI decoder for `aggregate3(Call3[])` that avoids per-address keccak256 checksumming. */
function decodeAggregate3Input(data: Hex): SubcallItem[] | undefined {
  const len = data.length;
  if ((len & 1) === 0 && len >= 138) {
    const arrOff = readWordU32(data, 10);
    if (arrOff >= 0) {
      const arrPos = 10 + arrOff * 2;
      const count = readWordU32(data, arrPos);
      const headBase = arrPos + 64;
      if (count > 0 && headBase + count * 64 <= len) {
        const out: SubcallItem[] = new Array(count);
        let ok = true;
        for (let i = 0; i < count; i += 1) {
          const elemOff = readWordU32(data, headBase + i * 64);
          if (elemOff < 0) {
            ok = false;
            break;
          }
          const tPos = headBase + elemOff * 2;
          if (tPos + 192 > len || !data.startsWith(ZERO_24, tPos)) {
            ok = false;
            break;
          }
          let allowFailure: boolean;
          if (data.startsWith(WORD_ONE, tPos + 64)) {
            allowFailure = true;
          } else if (data.startsWith(WORD_ZERO, tPos + 64)) {
            allowFailure = false;
          } else {
            ok = false;
            break;
          }
          const dataOff = readWordU32(data, tPos + 128);
          if (dataOff < 0) {
            ok = false;
            break;
          }
          const dPos = tPos + dataOff * 2;
          const byteLen = readWordU32(data, dPos);
          if (byteLen < 0 || dPos + 64 + byteLen * 2 > len) {
            ok = false;
            break;
          }
          out[i] = {
            target: `0x${data.slice(tPos + 24, tPos + 64)}` as Address,
            allowFailure,
            callData: (byteLen === 0
              ? "0x"
              : `0x${data.slice(dPos + 64, dPos + 64 + byteLen * 2)}`) as Hex,
          };
        }
        if (ok) return out;
      }
    }
  }
  try {
    const [calls] = decodeAbiParameters(
      AGGREGATE3_INPUT,
      `0x${data.slice(10)}` as Hex,
    );
    if (calls.length === 0) return undefined;
    return calls.map((c) => ({
      target: c.target.toLowerCase() as Address,
      allowFailure: c.allowFailure,
      callData: toLowerHex(c.callData),
    }));
  } catch {
    return undefined;
  }
}

/** Fast ABI decoder for `aggregate3` return data `(bool success, bytes returnData)[]`. */
function decodeAggregate3Output(
  raw: Hex,
): readonly SubcallResult[] | undefined {
  const data = toLowerHex(raw);
  const len = data.length;
  if ((len & 1) === 0 && len >= 130) {
    const arrOff = readWordU32(data, 2);
    if (arrOff >= 0) {
      const arrPos = 2 + arrOff * 2;
      const count = readWordU32(data, arrPos);
      const headBase = arrPos + 64;
      if (count >= 0 && headBase + count * 64 <= len) {
        const out: SubcallResult[] = new Array(count);
        let ok = true;
        for (let i = 0; i < count; i += 1) {
          const elemOff = readWordU32(data, headBase + i * 64);
          if (elemOff < 0) {
            ok = false;
            break;
          }
          const tPos = headBase + elemOff * 2;
          if (tPos + 128 > len) {
            ok = false;
            break;
          }
          let success: boolean;
          if (data.startsWith(WORD_ONE, tPos)) {
            success = true;
          } else if (data.startsWith(WORD_ZERO, tPos)) {
            success = false;
          } else {
            ok = false;
            break;
          }
          const dataOff = readWordU32(data, tPos + 64);
          if (dataOff < 0) {
            ok = false;
            break;
          }
          const dPos = tPos + dataOff * 2;
          const byteLen = readWordU32(data, dPos);
          if (byteLen < 0 || dPos + 64 + byteLen * 2 > len) {
            ok = false;
            break;
          }
          out[i] = {
            success,
            returnData: (byteLen === 0
              ? "0x"
              : `0x${data.slice(dPos + 64, dPos + 64 + byteLen * 2)}`) as Hex,
          };
        }
        if (ok) return out;
      }
    }
  }
  try {
    const [decoded] = decodeAbiParameters(AGGREGATE3_OUTPUT, data);
    return decoded;
  } catch {
    return undefined;
  }
}

function parsePlainEthCall(
  params: unknown,
): { to: Address; data: Hex; blockKey: string; blockTag: unknown } | undefined {
  if (!Array.isArray(params) || params.length < 1 || params.length > 2)
    return undefined;
  const call = params[0] as RpcObject | undefined;
  if (!call || typeof call !== "object") return undefined;
  for (const key in call) {
    const val = call[key];
    if (val === undefined) continue;
    if (key === "to" || key === "data" || key === "input") continue;
    return undefined;
  }
  if (typeof call.to !== "string" || !call.to.startsWith("0x"))
    return undefined;
  if (call.data !== undefined && call.input !== undefined) return undefined;
  const rawData = call.data ?? call.input ?? "0x";
  if (typeof rawData !== "string" || !rawData.startsWith("0x"))
    return undefined;
  const blockTag = params.length === 2 ? params[1] : undefined;
  let blockKey: string;
  if (blockTag === undefined) {
    blockKey = "latest";
  } else if (typeof blockTag === "string") {
    if (
      blockTag === "latest" ||
      blockTag === "pending" ||
      blockTag === "earliest" ||
      blockTag === "safe" ||
      blockTag === "finalized"
    ) {
      blockKey = blockTag;
    } else if (blockTag.startsWith("0x")) {
      blockKey = toLowerHex(blockTag);
    } else {
      return undefined;
    }
  } else {
    return undefined;
  }
  return {
    to: toLowerHex(call.to) as Address,
    data: toLowerHex(rawData),
    blockKey,
    blockTag,
  };
}

/** Wraps a chain's request handler with a per-block pure-read cache that clears on any mutation. */
function withReadCache(chain: MockChain): MockChain {
  const readCache = new Map<string, Promise<unknown>>();
  const subcallCache = new Map<string, SubcallResult>();
  let stateEpoch = 0;

  const clearCaches = () => {
    stateEpoch += 1;
    readCache.clear();
    subcallCache.clear();
  };

  const storeSubcall = (epoch: number, key: string, value: SubcallResult) => {
    if (epoch === stateEpoch && subcallCache.size < MAX_SUBCALL_CACHE) {
      subcallCache.set(key, value);
    }
  };

  const handleAggregate3 = (
    req: RpcRequest,
    readKey: string,
    data: Hex,
    blockKey: string,
    blockTag: unknown,
  ): Promise<unknown> | undefined => {
    const calls = decodeAggregate3Input(data);
    if (!calls || calls.length === 0) return undefined;

    const epoch = stateEpoch;
    const cachedResults: (SubcallResult | undefined)[] = new Array(
      calls.length,
    );
    const missingIdxForCall: number[] = new Array(calls.length);
    const missingCalls: SubcallItem[] = [];
    const missingKeys: string[] = [];
    const missingIndexByKey = new Map<string, number>();
    const hasSubcallCache = subcallCache.size > 0;

    for (let i = 0; i < calls.length; i += 1) {
      const item = calls[i];
      if (!item) continue;
      const subKey = `${blockKey}\0${item.target}\0${item.callData}`;
      const hit = hasSubcallCache ? subcallCache.get(subKey) : undefined;
      if (hit) {
        if (!hit.success && !item.allowFailure) {
          // Preserve exact Multicall3 revert error from the engine.
          return undefined;
        }
        cachedResults[i] = hit;
        missingIdxForCall[i] = -1;
        continue;
      }
      const existing = missingIndexByKey.get(subKey);
      if (existing !== undefined) {
        missingIdxForCall[i] = existing;
        if (!item.allowFailure) {
          const prev = missingCalls[existing];
          if (prev) prev.allowFailure = false;
        }
      } else {
        const idx = missingCalls.length;
        missingIndexByKey.set(subKey, idx);
        missingIdxForCall[i] = idx;
        missingKeys.push(subKey);
        missingCalls.push({
          target: item.target,
          allowFailure: item.allowFailure,
          callData: item.callData,
        });
      }
    }

    // All subcalls cached on the current block: encode and return directly on the main thread.
    if (missingCalls.length === 0) {
      const encoded = encodeAbiParameters(AGGREGATE3_OUTPUT, [
        cachedResults as SubcallResult[],
      ]);
      const resolved = Promise.resolve(encoded);
      if (epoch === stateEpoch) readCache.set(readKey, resolved);
      return resolved;
    }

    // No cache hits and no intra-batch duplicates: execute the original request without re-encoding.
    if (missingCalls.length === calls.length) {
      const pending = chain.request(req).then(
        (result) => {
          if (
            epoch === stateEpoch &&
            typeof result === "string" &&
            result.startsWith("0x")
          ) {
            const decoded = decodeAggregate3Output(result as Hex);
            if (decoded && decoded.length === missingKeys.length) {
              for (let j = 0; j < decoded.length; j += 1) {
                const entry = decoded[j];
                const k = missingKeys[j];
                if (entry && k) storeSubcall(epoch, k, entry);
              }
            }
          }
          return result;
        },
        (err) => {
          if (readCache.get(readKey) === pending) readCache.delete(readKey);
          throw err;
        },
      );
      if (epoch === stateEpoch) readCache.set(readKey, pending);
      return pending;
    }

    // Partial hit and/or intra-batch duplicates: execute only unique uncached subcalls.
    const trimmedData = `${AGGREGATE3_SELECTOR}${encodeAbiParameters(
      AGGREGATE3_INPUT,
      [missingCalls],
    ).slice(2)}` as Hex;
    const trimmedCall = { to: MULTICALL3, data: trimmedData };
    const trimmedReq: RpcRequest = {
      method: "eth_call",
      params: blockTag !== undefined ? [trimmedCall, blockTag] : [trimmedCall],
    };

    const pending = (async () => {
      let trimmedResult: unknown;
      try {
        trimmedResult = await chain.request(trimmedReq);
      } catch (err) {
        if (err instanceof RpcRequestError) {
          return await chain.request(req);
        }
        throw err;
      }
      if (
        typeof trimmedResult !== "string" ||
        !trimmedResult.startsWith("0x")
      ) {
        return await chain.request(req);
      }
      const decoded = decodeAggregate3Output(trimmedResult as Hex);
      if (!decoded || decoded.length !== missingCalls.length) {
        return await chain.request(req);
      }

      const assembled: SubcallResult[] = new Array(calls.length);
      for (let i = 0; i < calls.length; i += 1) {
        const cached = cachedResults[i];
        if (cached) {
          assembled[i] = cached;
          continue;
        }
        const mIdx = missingIdxForCall[i];
        const entry = mIdx !== undefined ? decoded[mIdx] : undefined;
        if (!entry) return await chain.request(req);
        if (!entry.success && !calls[i]?.allowFailure) {
          return await chain.request(req);
        }
        assembled[i] = entry;
      }

      if (epoch === stateEpoch) {
        for (let j = 0; j < decoded.length; j += 1) {
          const entry = decoded[j];
          const k = missingKeys[j];
          if (entry && k) storeSubcall(epoch, k, entry);
        }
      }

      return encodeAbiParameters(AGGREGATE3_OUTPUT, [assembled]);
    })().catch((err) => {
      if (readCache.get(readKey) === pending) readCache.delete(readKey);
      throw err;
    });

    if (epoch === stateEpoch) readCache.set(readKey, pending);
    return pending;
  };

  return {
    request(req: RpcRequest) {
      const { method, params } = req;
      if (method === "eth_call") {
        const plain = parsePlainEthCall(params);
        if (plain) {
          const { to, data, blockKey, blockTag } = plain;
          if (to === MULTICALL3 && data.startsWith(AGGREGATE3_SELECTOR)) {
            const key = `eth_call\0${blockKey}\0${to}\0${data}`;
            const hit = readCache.get(key);
            if (hit) return hit;
            const mc = handleAggregate3(req, key, data, blockKey, blockTag);
            if (mc) return mc;
          } else {
            const subKey = `${blockKey}\0${to}\0${data}`;
            const subHit = subcallCache.get(subKey);
            if (subHit?.success) return Promise.resolve(subHit.returnData);
            const key = `eth_call\0${subKey}`;
            const hit = readCache.get(key);
            if (hit) return hit;
            const epoch = stateEpoch;
            const pending = chain.request(req).then(
              (result) => {
                if (typeof result === "string" && result.startsWith("0x")) {
                  storeSubcall(epoch, subKey, {
                    success: true,
                    returnData: result as Hex,
                  });
                }
                return result;
              },
              (err) => {
                if (readCache.get(key) === pending) readCache.delete(key);
                throw err;
              },
            );
            if (epoch === stateEpoch) readCache.set(key, pending);
            return pending;
          }
        }
      }
      if (CACHEABLE_READS.has(method)) {
        const key = `${method}\0${JSON.stringify(params ?? [])}`;
        const hit = readCache.get(key);
        if (hit) return hit;
        const epoch = stateEpoch;
        const pending = chain.request(req).catch((err) => {
          if (readCache.get(key) === pending) readCache.delete(key);
          throw err;
        });
        if (epoch === stateEpoch) readCache.set(key, pending);
        return pending;
      }
      if (!PURE_READS.has(method)) {
        clearCaches();
        return chain.request(req).finally(clearCaches);
      }
      return chain.request(req);
    },
    close() {
      clearCaches();
      chain.close();
    },
  };
}

// --- Node/Bun worker thread pool (offloads Chain 1 and Chain 369 onto separate CPU cores) ---

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  rpcError?: {
    body: Record<string, unknown>;
    error: { code: number; message: string; data?: unknown };
  };
  message?: string;
  missing?: [Address, Hash?][];
}

interface NodeWorker {
  postMessage(value: unknown): void;
  on(event: "message", listener: (msg: WorkerResponse) => void): void;
  on(event: "error", listener: (err: Error) => void): void;
  on(event: "exit", listener: (code: number) => void): void;
  ref(): void;
  unref(): void;
  terminate(): Promise<number>;
}

interface WorkerThreadsModule {
  Worker: new (url: URL) => NodeWorker;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  onMissing?: MissingHandler;
  leasePending: Set<number>;
}

interface ProcessWithBuiltin {
  versions?: { node?: string };
  getBuiltinModule?: (id: string) => unknown;
}

const isNodeRuntime = () =>
  typeof process !== "undefined" &&
  Boolean(process.versions?.node) &&
  typeof window === "undefined" &&
  typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope ===
    "undefined";

const MAX_IDLE_WORKERS = 8;
const idleWorkers: PooledWorker[] = [];

function getWorkerThreads(): WorkerThreadsModule | undefined {
  if (!isNodeRuntime()) return undefined;
  const proc = process as unknown as ProcessWithBuiltin;
  const mod = proc.getBuiltinModule?.("node:worker_threads") as
    | WorkerThreadsModule
    | undefined;
  return mod && typeof mod.Worker === "function" ? mod : undefined;
}

const workerScriptUrl = () =>
  new URL(["./chain", "worker.mjs"].join("-"), import.meta.url);

class PooledWorker {
  readonly worker: NodeWorker;
  private inflight = 0;
  private nextId = 0;
  private readonly pending = new Map<number, PendingCall>();
  alive = true;

  constructor(worker: NodeWorker) {
    this.worker = worker;
    this.worker.unref();
    this.worker.on("message", (msg: WorkerResponse) => {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      entry.leasePending.delete(msg.id);
      this.decInflight();
      if (msg.missing && entry.onMissing) {
        for (const [address, slot] of msg.missing) {
          if (slot === undefined) entry.onMissing(address);
          else entry.onMissing(address, slot);
        }
      }
      if (msg.ok) {
        entry.resolve(msg.result);
      } else if (msg.rpcError) {
        entry.reject(
          new RpcRequestError({
            body: msg.rpcError.body,
            error: msg.rpcError.error,
            url: "",
          }),
        );
      } else {
        entry.reject(new Error(msg.message ?? "Mock chain worker error"));
      }
    });
    const failAll = (err: Error) => {
      if (!this.alive) return;
      this.alive = false;
      const idx = idleWorkers.indexOf(this);
      if (idx !== -1) idleWorkers.splice(idx, 1);
      for (const [id, entry] of this.pending) {
        this.pending.delete(id);
        entry.leasePending.delete(id);
        this.decInflight();
        entry.reject(err);
      }
    };
    this.worker.on("error", (err) => {
      failAll(err instanceof Error ? err : new Error(String(err)));
    });
    this.worker.on("exit", (code) => {
      failAll(new Error(`Mock chain worker exited with code ${code}`));
    });
  }

  private incInflight() {
    if (this.inflight === 0) this.worker.ref();
    this.inflight += 1;
  }

  private decInflight() {
    if (this.inflight <= 0) return;
    this.inflight -= 1;
    if (this.inflight === 0) this.worker.unref();
  }

  call(
    payload: Record<string, unknown>,
    onMissing: MissingHandler | undefined,
    leasePending: Set<number>,
  ): Promise<unknown> {
    if (!this.alive) {
      return Promise.reject(new Error("Mock chain worker is closed"));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onMissing, leasePending });
      leasePending.add(id);
      this.incInflight();
      try {
        this.worker.postMessage({ ...payload, id });
      } catch (err) {
        this.pending.delete(id);
        leasePending.delete(id);
        this.decInflight();
        reject(err);
      }
    });
  }

  cancelLease(leasePending: Set<number>) {
    for (const id of leasePending) {
      const entry = this.pending.get(id);
      if (entry) {
        this.pending.delete(id);
        this.decInflight();
        entry.reject(new Error("ZEVM backend is closed"));
      }
    }
    leasePending.clear();
  }

  sendClose() {
    if (this.alive) this.worker.postMessage({ type: "close" });
  }
}

function acquireWorker(workerThreads: WorkerThreadsModule): PooledWorker {
  while (idleWorkers.length > 0) {
    const pooled = idleWorkers.pop();
    if (pooled?.alive) return pooled;
  }
  return new PooledWorker(new workerThreads.Worker(workerScriptUrl()));
}

function releaseWorker(pooled: PooledWorker) {
  if (!pooled.alive) return;
  if (idleWorkers.length >= MAX_IDLE_WORKERS) {
    pooled.alive = false;
    void pooled.worker.terminate();
    return;
  }
  idleWorkers.push(pooled);
}

async function startWorkerChain(
  chainId: number,
  { saved, accounts, onMissing, empty }: SavedMeta,
  wasm: WasmSource,
  workerThreads: WorkerThreadsModule,
): Promise<MockChain> {
  const pooled = acquireWorker(workerThreads);
  const leasePending = new Set<number>();
  const normalizedSaved =
    accounts === saved.accounts ? saved : { ...saved, accounts };
  try {
    await pooled.call(
      {
        type: "start",
        chainId,
        saved: normalizedSaved,
        empty,
        wasm,
        trackMissing: Boolean(onMissing),
        twap:
          chainId === 1 || chainId === 369
            ? { address: DEMO_TWAP_ADDRESS, code: TWAP_SWAP_RUNTIME_BYTECODE }
            : undefined,
      },
      onMissing,
      leasePending,
    );
  } catch (err) {
    releaseWorker(pooled);
    throw err;
  }
  let closed = false;
  return withReadCache({
    request({ method, params }: RpcRequest) {
      if (closed) return Promise.reject(new Error("ZEVM backend is closed"));
      return pooled.call(
        { type: "rpc", request: { method, params } },
        onMissing,
        leasePending,
      );
    },
    close() {
      if (closed) return;
      closed = true;
      pooled.cancelLease(leasePending);
      pooled.sendClose();
      releaseWorker(pooled);
    },
  });
}

/** Starts a chain. Nothing it does leaves the page: what it hasn't got comes from `source`. */
export async function startChain(
  chainId: number,
  source: StateSource,
  wasm: WasmSource,
): Promise<MockChain> {
  const savedMeta = (source as SavedStateSource)[SAVED_SOURCE];
  const workerThreads = savedMeta ? getWorkerThreads() : undefined;
  if (savedMeta && workerThreads) {
    return startWorkerChain(chainId, savedMeta, wasm, workerThreads);
  }

  const savedBlock = await source.block();
  const savedNumber = BigInt(savedBlock.number as Hex);
  const offline = source.complete === true;
  const blockOffset = offline && savedNumber >= 1n ? savedNumber - 1n : 0n;

  const entries =
    offline && savedMeta
      ? []
      : (Object.entries(source.known()) as [Address, LoadedAccount][]);
  const bootAccounts = new Map<string, LoadedAccount>();
  const codeHashes = new Map<Hex, Hash>();
  const hashCode = (code: Hex): Hash => {
    if (code === "0x") return NO_CODE;
    let hash = codeHashes.get(code);
    if (!hash) {
      hash = keccak256(code);
      codeHashes.set(code, hash);
    }
    return hash;
  };
  let booting = !offline;
  let slotMisses = 0;

  if (!offline) {
    for (const [addr, acct] of entries) {
      bootAccounts.set(addr.toLowerCase(), acct);
    }
  }

  const answer = async ({
    method,
    params,
  }: {
    method: string;
    params: unknown[];
  }): Promise<unknown> => {
    const [first, second] = params;
    switch (method) {
      case "eth_getBlockByNumber":
        return {
          ...(booting ? savedBlock : await source.block()),
          transactions: [],
        };
      case "eth_getCode":
        return source.code(String(first).toLowerCase() as Address);
      case "eth_getStorageAt": {
        const address = String(first).toLowerCase() as Address;
        return word(await source.slot(address, word(second as Hex)));
      }
      case "eth_getProof": {
        const address = String(first).toLowerCase() as Address;
        const keys = second as Hash[];
        if (booting && keys.length === 0) {
          const bootAcct = bootAccounts.get(address);
          if (bootAcct) {
            return {
              address,
              balance: bootAcct.balance,
              nonce: bootAcct.nonce,
              codeHash: NO_CODE,
              storageHash: ZERO_WORD,
              accountProof: [],
              storageProof: [],
            };
          }
        }
        if (!booting && keys.length > 0) slotMisses += keys.length;
        const acctRaw = source.account(address);
        const codeRaw = source.code(address);
        const { balance, nonce } =
          acctRaw instanceof Promise ? await acctRaw : acctRaw;
        const code = codeRaw instanceof Promise ? await codeRaw : codeRaw;
        const storageProof: { key: Hash; value: Hex; proof: [] }[] = [];
        for (const key of keys) {
          const valRaw = source.slot(address, word(key));
          const val = valRaw instanceof Promise ? await valRaw : valRaw;
          const hexVal = shortHex(
            (val.startsWith("0x")
              ? val.toLowerCase()
              : numberToHex(BigInt(val))) as Hex,
          );
          storageProof.push({ key, value: hexVal, proof: [] });
        }
        return {
          address,
          balance,
          nonce,
          codeHash: hashCode(code),
          storageHash: ZERO_WORD,
          accountProof: [],
          storageProof,
        };
      }
      default:
        return null;
    }
  };

  const engine = offline
    ? await createWasmBackend({
        chainId,
        hardfork: chainId === 1 ? "osaka" : "cancun",
        wasm,
      })
    : await createWasmBackend({
        chainId,
        wasm,
        // The address is never opened, because `fetch` stands in for the network.
        fork: { url: "https://copy.invalid", blockNumber: Number(savedNumber) },
        fetch: async (_url, init) => {
          const body = init?.body;
          const text =
            typeof body === "string"
              ? body
              : decoder.decode(body as BufferSource);
          const asked = JSON.parse(text);
          const one = async ({ id, method, params }: RpcObject) => ({
            jsonrpc: "2.0",
            id,
            result: await answer({
              method: method as string,
              params: (params as unknown[]) ?? [],
            }),
          });
          const answered = Array.isArray(asked)
            ? await Promise.all(asked.map(one))
            : await one(asked);
          return {
            status: 200,
            arrayBuffer: () => encoder.encode(JSON.stringify(answered)).buffer,
          } as unknown as Response;
        },
      });

  let lastId = 0;

  if (offline) {
    // Configure header & mine empty block 1 BEFORE loading accounts so mining does no Merkle work.
    const setup: {
      jsonrpc: "2.0";
      method: string;
      params: unknown[];
    }[] = [];
    const pushSetup = (method: string, params: unknown[]) => {
      setup.push({ jsonrpc: "2.0", method, params });
    };
    if (savedBlock.gasLimit)
      pushSetup("anvil_setBlockGasLimit", [savedBlock.gasLimit]);
    if (savedBlock.baseFeePerGas)
      pushSetup("anvil_setNextBlockBaseFeePerGas", [savedBlock.baseFeePerGas]);
    if (savedBlock.timestamp) {
      pushSetup("anvil_setTime", [savedBlock.timestamp]);
      pushSetup("anvil_setNextBlockTimestamp", [savedBlock.timestamp]);
    }
    if (savedNumber >= 1n) pushSetup("anvil_mine", ["0x1"]);
    pushSetup("anvil_autoImpersonateAccount", [true]);
    pushSetup("anvil_setMinGasPrice", ["0x0"]);
    const setupRaw = engine.rpc(JSON.stringify(setup));
    const setupText =
      typeof setupRaw === "string" || setupRaw === null
        ? setupRaw
        : await setupRaw;
    if (setupText !== null)
      throw new Error(`Offline boot setup failed: ${setupText}`);

    if (savedMeta) {
      const { accounts, empty } = savedMeta;
      const { hexDays } = savedMeta.saved;
      const codes = fullCodes(savedMeta.saved.codes);
      for (const address of Object.keys(accounts) as Address[]) {
        const acc = accounts[address];
        if (!acc) continue;
        const payload = serializeAccountNotification(
          address,
          acc.balance ?? "0x0",
          acc.nonce ?? "0x0",
          getCodeAt(codes, acc.code, address),
          hexDays,
          acc.storage,
          empty?.[address],
        );
        const raw = engine.rpc(payload);
        const text = typeof raw === "string" || raw === null ? raw : await raw;
        if (text !== null)
          throw new Error(`zevm_setAccount failed for ${address}: ${text}`);
      }
    } else {
      for (const [address, account] of entries) {
        const raw = engine.rpc(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "zevm_setAccount",
            params: [address, account],
          }),
        );
        const text = typeof raw === "string" || raw === null ? raw : await raw;
        if (text !== null)
          throw new Error(`zevm_setAccount failed for ${address}: ${text}`);
      }
    }
    if (
      (chainId === 1 || chainId === 369) &&
      !(
        savedMeta?.accounts &&
        DEMO_TWAP_ADDRESS.toLowerCase() in savedMeta.accounts
      ) &&
      !entries.some(
        ([address]) =>
          address.toLowerCase() === DEMO_TWAP_ADDRESS.toLowerCase(),
      )
    ) {
      const raw = engine.rpc(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "zevm_setAccount",
          params: [
            DEMO_TWAP_ADDRESS,
            {
              balance: "0x0",
              nonce: "0x0",
              code: TWAP_SWAP_RUNTIME_BYTECODE,
              storage: {},
            },
          ],
        }),
      );
      const text = typeof raw === "string" || raw === null ? raw : await raw;
      if (text !== null)
        throw new Error(`zevm_setAccount failed for TwapSwap: ${text}`);
    }
  } else {
    const syncAccounts: [Address, LoadedAccount][] = [];
    for (const [address, account] of entries) {
      const r = engine.rpc(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "anvil_setBalance",
          params: [address, account.balance],
        }),
      );
      if (r instanceof Promise) {
        const resolved = await r;
        if (resolved !== null)
          throw new Error(`anvil_setBalance failed: ${resolved}`);
      } else {
        if (r !== null) throw new Error(`anvil_setBalance failed: ${r}`);
        syncAccounts.push([address, account]);
      }
    }
    const batch: { jsonrpc: "2.0"; method: string; params: unknown[] }[] = [];
    const flush = (): void | Promise<void> => {
      if (batch.length === 0) return;
      const payload = JSON.stringify(batch);
      batch.length = 0;
      const r = engine.rpc(payload);
      if (r instanceof Promise) {
        return r.then((resolved) => {
          if (resolved !== null)
            throw new Error(`Boot batch failed: ${resolved}`);
        });
      }
      if (r !== null) throw new Error(`Boot batch failed: ${r}`);
    };
    const push = (method: string, params: unknown[]): void | Promise<void> => {
      batch.push({ jsonrpc: "2.0", method, params });
      if (batch.length === BATCH_LIMIT) return flush();
    };
    for (const [address, account] of syncAccounts) {
      const p = push("anvil_setNonce", [address, account.nonce]);
      if (p) await p;
    }
    for (const [address, account] of entries) {
      if (account.code !== "0x") {
        const p = push("anvil_setCode", [address, account.code]);
        if (p) await p;
      }
      const { storage } = account;
      for (const slot in storage) {
        const val = storage[slot as Hash];
        if (val === undefined) continue;
        const p = push("anvil_setStorageAt", [
          address,
          shortHex(slot as Hex),
          shortHex(val),
        ]);
        if (p) await p;
      }
    }
    if (
      (chainId === 1 || chainId === 369) &&
      !entries.some(
        ([address]) =>
          address.toLowerCase() === DEMO_TWAP_ADDRESS.toLowerCase(),
      )
    ) {
      const p = push("anvil_setCode", [
        DEMO_TWAP_ADDRESS,
        TWAP_SWAP_RUNTIME_BYTECODE,
      ]);
      if (p) await p;
    }
    let p = push("anvil_autoImpersonateAccount", [true]);
    if (p) await p;
    p = push("anvil_setMinGasPrice", ["0x0"]);
    if (p) await p;
    p = flush();
    if (p) await p;
    booting = false;
    bootAccounts.clear();
  }

  const ask = async ({ method, params = [] }: RpcRequest) => {
    lastId += 1;
    const adjusted =
      blockOffset > 0n
        ? unshiftParams(method, params as unknown[], savedNumber, blockOffset)
        : params;
    const body = { jsonrpc: "2.0", id: lastId, method, params: adjusted };
    const raw = engine.rpc(JSON.stringify(body));
    const text = typeof raw === "string" || raw === null ? raw : await raw;
    const { result, error } = JSON.parse(text ?? "{}");
    if (error) throw new RpcRequestError({ body, error, url: "" });
    return blockOffset > 0n ? shiftResult(method, result, blockOffset) : result;
  };

  // Adaptive Multicall3 unwrapper for fork mode only (offline mode has zero fork restarts).
  const warmCalldata = new Set<string>();
  const warmSubcalls = new Set<string>();
  let zeroMissSubcalls = 0;

  const tryMulticall3 = (params: unknown[]): Promise<unknown> | undefined => {
    if (offline || params.length < 1 || params.length > 2) return undefined;
    const call = params[0] as RpcObject | undefined;
    if (!call || typeof call !== "object") return undefined;
    if (typeof call.to !== "string" || call.to.toLowerCase() !== MULTICALL3)
      return undefined;
    const rawData = call.data ?? call.input;
    if (
      typeof rawData !== "string" ||
      rawData.length < 10 ||
      rawData.slice(0, 10).toLowerCase() !== AGGREGATE3_SELECTOR
    )
      return undefined;
    if (call.value !== undefined && BigInt(call.value as Hex) !== 0n)
      return undefined;
    if (call.gas !== undefined) return undefined;
    if (warmCalldata.has(rawData)) return undefined;
    if (zeroMissSubcalls >= 64 && slotMisses === 0) {
      return (async () => {
        const before = slotMisses;
        const result = await ask({ method: "eth_call", params });
        if (slotMisses - before >= 2) zeroMissSubcalls = 0;
        return result;
      })();
    }
    let calls: readonly {
      target: Address;
      allowFailure: boolean;
      callData: Hex;
    }[];
    try {
      [calls] = decodeAbiParameters(
        AGGREGATE3_INPUT,
        `0x${rawData.slice(10)}` as Hex,
      );
    } catch {
      return undefined;
    }
    if (calls.length === 0) return undefined;
    const blockTag = params.length === 2 ? params[1] : undefined;
    const runSubcall = (target: Address, callData: Hex) => {
      lastId += 1;
      const subCall = { from: MULTICALL3, to: target, data: callData };
      const subParams =
        blockTag !== undefined ? [subCall, blockTag] : [subCall];
      return engine.rpc(
        JSON.stringify({
          jsonrpc: "2.0",
          id: lastId,
          method: "eth_call",
          params: subParams,
        }),
      );
    };
    return (async () => {
      const missesBefore = slotMisses;
      const seenInBatch = new Map<
        string,
        { success: boolean; returnData: Hex }
      >();
      const results: { success: boolean; returnData: Hex }[] = new Array(
        calls.length,
      );
      for (let i = 0; i < calls.length; i += 1) {
        const item = calls[i];
        if (!item) continue;
        const { target, allowFailure, callData } = item;
        const key = `${target.toLowerCase()}:${callData}`;
        const cached = seenInBatch.get(key);
        if (cached) {
          if (!cached.success && !allowFailure)
            return ask({ method: "eth_call", params });
          results[i] = cached;
          continue;
        }
        const raw = runSubcall(target, callData);
        const text = raw instanceof Promise ? await raw : raw;
        const { result, error } = JSON.parse(text ?? "{}") as {
          result?: Hex;
          error?: { code?: number; message?: string; data?: unknown };
        };
        let entry: { success: boolean; returnData: Hex };
        if (error) {
          if (!allowFailure || error.code !== 3)
            return ask({ method: "eth_call", params });
          const returnData =
            typeof error.data === "string" && error.data.startsWith("0x")
              ? (error.data as Hex)
              : "0x";
          entry = { success: false, returnData };
        } else {
          entry = { success: true, returnData: result ?? "0x" };
        }
        seenInBatch.set(key, entry);
        results[i] = entry;
        if (warmSubcalls.size < 16_384) warmSubcalls.add(key);
      }
      if (slotMisses === missesBefore) zeroMissSubcalls += calls.length;
      if (warmCalldata.size < 2048) warmCalldata.add(rawData);
      return encodeAbiParameters(AGGREGATE3_OUTPUT, [results]);
    })();
  };

  /** Fills in gas and fee defaults, translating EIP-1559 fields for the mock engine. */
  const withFee = async (transaction: RpcObject) => {
    const {
      maxFeePerGas,
      maxPriorityFeePerGas,
      type: _type,
      ...rest
    } = transaction;
    const isEip1559 =
      maxFeePerGas !== undefined || maxPriorityFeePerGas !== undefined;
    let gasPrice: Hex;
    if (isEip1559) {
      const { baseFeePerGas } = await ask({
        method: "eth_getBlockByNumber",
        params: ["latest", false],
      });
      const base = BigInt(baseFeePerGas);
      const maxFee = BigInt((maxFeePerGas ?? baseFeePerGas) as Hex);
      const maxTip = BigInt((maxPriorityFeePerGas ?? "0x0") as Hex);
      if (maxFee < base) throw new Error("maxFeePerGas below baseFeePerGas");
      if (maxFee < maxTip)
        throw new Error("maxFeePerGas below maxPriorityFeePerGas");
      const effective = base + maxTip > maxFee ? maxFee : base + maxTip;
      // @heartdapp/mock-evm's eth_sendTransaction only parses legacy gasPrice, not EIP-1559 fields.
      gasPrice = numberToHex(effective);
      const gas =
        rest.gas ??
        numberToHex(
          (BigInt(await ask({ method: "eth_estimateGas", params: [rest] })) *
            5n) /
            4n,
        );
      return { ...rest, gas, gasPrice };
    }
    const needPrice = rest.gasPrice === undefined;
    const needGas = rest.gas === undefined;
    if (!needPrice && !needGas) return rest;
    const [block, estimated] = await Promise.all([
      needPrice
        ? ask({ method: "eth_getBlockByNumber", params: ["latest", false] })
        : undefined,
      needGas ? ask({ method: "eth_estimateGas", params: [rest] }) : undefined,
    ]);
    return {
      ...rest,
      gas: rest.gas ?? numberToHex((BigInt(estimated) * 5n) / 4n),
      gasPrice:
        (rest.gasPrice as Hex | undefined) ??
        numberToHex((BigInt(block.baseFeePerGas) * 5n) / 4n),
    };
  };
  const earlier = source.sent ?? [];
  const sent = earlier.map(({ hash }) => hash);
  const earlierByHash = new Map<unknown, SentTransaction>();
  const earlierByBlock = new Map<unknown, SentTransaction>();
  for (const item of earlier) {
    if (!earlierByHash.has(item.hash)) earlierByHash.set(item.hash, item);
    if (!earlierByBlock.has(item.block.number))
      earlierByBlock.set(item.block.number, item);
  }
  /** Answers about what was sent before the copy was made, which the engine never saw. */
  const ofEarlier = (method: string, params: unknown[]) => {
    if (
      earlier.length === 0 ||
      (method !== "eth_getTransactionByHash" &&
        method !== "eth_getTransactionReceipt" &&
        method !== "eth_getBlockByNumber")
    )
      return undefined;
    const first = params[0];
    const found = earlierByHash.get(first) ?? earlierByBlock.get(first);
    if (!found) return undefined;
    switch (method) {
      case "eth_getTransactionByHash":
        return found.transaction;
      case "eth_getTransactionReceipt":
        return found.receipt;
      case "eth_getBlockByNumber":
        return found.block;
    }
  };
  const request = async ({ method, params }: RpcRequest) => {
    if (method === SENT_METHOD) return [...sent];
    const paramList = Array.isArray(params) ? params : [];
    const found = ofEarlier(method, paramList);
    if (found) return found;
    if (method === "eth_call") {
      const unwrapped = tryMulticall3(paramList);
      if (unwrapped) return unwrapped;
    }
    if (method !== "eth_sendTransaction") return ask({ method, params });
    const [transaction = {}] = paramList as RpcObject[];
    const hash = await ask({ method, params: [await withFee(transaction)] });
    sent.push(hash);
    return hash;
  };

  return withReadCache({ request, close: () => engine.close() });
}
