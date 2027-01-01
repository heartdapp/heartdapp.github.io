import { createHash } from "node:crypto";
import { parentPort } from "node:worker_threads";
import { createWasmBackend } from "@heartdapp/mock-evm/browser";
import {
  decodeAbiParameters,
  encodeAbiParameters,
  keccak256,
  numberToHex,
} from "viem";

if (!parentPort) {
  throw new Error("chain-worker.mjs must run inside a worker thread");
}

const SENT_METHOD = "mock_sentTransactions";
const HEX_ADDRESS = "0x2b591e99afe9f32eaa6214f7b7629768c40eeb39";
const HEX_DAYS_SLOT = 6n;
const BATCH_LIMIT = 256;
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const AGGREGATE3_SELECTOR = "0x82ad56cb";
const ZERO_WORD = `0x${"0".repeat(64)}`;
const ZERO_PAD = "0".repeat(64);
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
];

const AGGREGATE3_OUTPUT = [
  {
    type: "tuple[]",
    components: [
      { name: "success", type: "bool" },
      { name: "returnData", type: "bytes" },
    ],
  },
];

// Feature-detect native OpenSSL keccak-256 (Node 22.23+/24); Bun & older OpenSSL fall back to viem keccak256.
let nativeKeccak = null;
try {
  const probe = `0x${createHash("keccak-256").update("").digest("hex")}`;
  if (probe === NO_CODE) {
    nativeKeccak = (buf) =>
      `0x${createHash("keccak-256").update(buf).digest("hex")}`;
  }
} catch {
  nativeKeccak = null;
}

const daySlotBuf = new Uint8Array(64);
daySlotBuf[63] = Number(HEX_DAYS_SLOT);
const daySlotView = new DataView(daySlotBuf.buffer);
const daySlotCache = [];

const toLowerHex = (hex) => (UPPER_HEX.test(hex) ? hex.toLowerCase() : hex);

const slotOf = (key, slot) =>
  keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }],
      [BigInt(key), BigInt(slot)],
    ),
  );

const hexDaySlot = (day) => {
  let slot = daySlotCache[day];
  if (slot !== undefined) return slot;
  if (!Number.isInteger(day) || day < 0 || day > 0xffffffff)
    return slotOf(BigInt(day), HEX_DAYS_SLOT);
  daySlotView.setUint32(28, day, false);
  slot = nativeKeccak ? nativeKeccak(daySlotBuf) : keccak256(daySlotBuf);
  daySlotCache[day] = slot;
  return slot;
};

const HEX_WORD_STR_RE = /^0x[0-9a-fA-F]{1,64}$/;
const HEX_BYTES_STR_RE = /^0x[0-9a-fA-F]*$/;

const assertHexString = (value, label) => {
  if (typeof value !== "string" || !HEX_BYTES_STR_RE.test(value)) {
    throw new Error(`Invalid hex ${label}: ${String(value)}`);
  }
  return value;
};

const word = (value) => {
  if (typeof value === "string") {
    const len = value.length;
    if (len > 2 && len <= 66 && HEX_WORD_STR_RE.test(value)) {
      if (len === 66) return toLowerHex(value);
      return `0x${ZERO_PAD.slice(0, 66 - len)}${value.slice(2).toLowerCase()}`;
    }
  } else if (value >= 0n && value < 1n << 256n) {
    const hex = value.toString(16);
    return `0x${ZERO_PAD.slice(0, 64 - hex.length)}${hex}`;
  }
  return numberToHex(BigInt(value), { size: 32 });
};

const getCodeAt = (codes, code, address) => {
  if (code === undefined) return "0x";
  if (!Number.isInteger(code) || code < 0 || code >= codes.length) {
    throw new Error(`Invalid code index ${code} for ${address}`);
  }
  return codes[code] ?? "0x";
};

const serializeAccountNotification = (
  address,
  balance,
  nonce,
  code,
  hexDays,
  accStorage,
  emptySlots,
) => {
  assertHexString(address, "address");
  assertHexString(balance, "balance");
  assertHexString(nonce, "nonce");
  assertHexString(code, "code");
  const isHex = address === HEX_ADDRESS && hexDays.length > 0;
  if (!isHex && !accStorage && (!emptySlots || emptySlots.length === 0)) {
    return `{"jsonrpc":"2.0","method":"zevm_setAccount","params":["${address}",{"balance":"${balance}","nonce":"${nonce}","code":"${code}","storage":{}}]}`;
  }
  const parts = [];
  const seen = emptySlots && emptySlots.length > 0 ? new Set() : null;
  if (accStorage) {
    for (const slot of Object.keys(accStorage)) {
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

const shortHex = (hex) => {
  let i = 2;
  const end = hex.length - 1;
  while (i < end && hex.charCodeAt(i) === 48) i += 1;
  return i === 2 ? hex : `0x${hex.slice(i)}`;
};

function fullCodes(codes) {
  const full = [];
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
      full.push(out);
    } else {
      let text = base;
      for (const [start, part] of code.parts) {
        text = text.slice(0, start) + part + text.slice(start + part.length);
      }
      full.push(text);
    }
  }
  return full;
}

const shiftHex = (value, offset) =>
  typeof value === "string" && value.startsWith("0x")
    ? numberToHex(BigInt(value) + offset)
    : value;

const unshiftHex = (value, savedNumber, offset, clampToZero = false) => {
  if (typeof value !== "string" || !value.startsWith("0x")) return value;
  const n = BigInt(value);
  if (n >= savedNumber) return numberToHex(n - offset);
  return clampToZero ? "0x0" : value;
};

function unshiftParams(method, params, savedNumber, offset) {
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
      const fromBlock = unshiftHex(filter.fromBlock, savedNumber, offset, true);
      const toBlock = unshiftHex(filter.toBlock, savedNumber, offset, true);
      if (fromBlock === filter.fromBlock && toBlock === filter.toBlock)
        return params;
      const copy = { ...filter };
      if (fromBlock !== filter.fromBlock) copy.fromBlock = fromBlock;
      if (toBlock !== filter.toBlock) copy.toBlock = toBlock;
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

function shiftLogs(logs, offset) {
  if (!Array.isArray(logs)) return;
  for (const item of logs) {
    if (
      item &&
      typeof item === "object" &&
      typeof item.blockNumber === "string"
    )
      item.blockNumber = shiftHex(item.blockNumber, offset);
  }
}

function shiftReceipt(receipt, offset) {
  if (!receipt || typeof receipt !== "object") return;
  if (typeof receipt.blockNumber === "string")
    receipt.blockNumber = shiftHex(receipt.blockNumber, offset);
  shiftLogs(receipt.logs, offset);
}

function shiftResult(method, result, offset) {
  if (result == null) return result;
  switch (method) {
    case "eth_blockNumber":
      return shiftHex(result, offset);
    case "eth_getBlockByNumber":
    case "eth_getBlockByHash": {
      if (typeof result === "object") {
        result.number = shiftHex(result.number, offset);
        if (Array.isArray(result.transactions)) {
          for (const tx of result.transactions) {
            if (
              tx &&
              typeof tx === "object" &&
              typeof tx.blockNumber === "string"
            )
              tx.blockNumber = shiftHex(tx.blockNumber, offset);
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
      if (
        typeof result === "object" &&
        typeof result.blockNumber === "string"
      ) {
        result.blockNumber = shiftHex(result.blockNumber, offset);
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
        if (
          result.oldestBlock === "0x0" &&
          Array.isArray(result.baseFeePerGas) &&
          result.baseFeePerGas.length > 1
        ) {
          result.oldestBlock = numberToHex(1n + offset);
          result.baseFeePerGas = result.baseFeePerGas.slice(1);
          if (
            Array.isArray(result.gasUsedRatio) &&
            result.gasUsedRatio.length > 0
          )
            result.gasUsedRatio = result.gasUsedRatio.slice(1);
          if (
            Array.isArray(result.baseFeePerBlobGas) &&
            result.baseFeePerBlobGas.length > 1
          )
            result.baseFeePerBlobGas = result.baseFeePerBlobGas.slice(1);
          if (
            Array.isArray(result.blobGasUsedRatio) &&
            result.blobGasUsedRatio.length > 0
          )
            result.blobGasUsedRatio = result.blobGasUsedRatio.slice(1);
          if (Array.isArray(result.reward) && result.reward.length > 0)
            result.reward = result.reward.slice(1);
        } else if (typeof result.oldestBlock === "string") {
          result.oldestBlock = shiftHex(result.oldestBlock, offset);
        }
      }
      return result;
    }
    default:
      return result;
  }
}

class RpcCallError extends Error {
  constructor(body, error) {
    super(error?.message ?? "RPC error");
    this.body = body;
    this.error = error;
  }
}

async function startInstance(
  { chainId, saved, empty, wasm, trackMissing, twap },
  bootMissing,
) {
  const { accounts, hexDays } = saved;
  const savedBlock = saved.block;
  const savedNumber = BigInt(savedBlock.number);
  const offline = !trackMissing;
  const blockOffset = offline && savedNumber >= 1n ? savedNumber - 1n : 0n;
  const codes = fullCodes(saved.codes);
  let activeMissing = bootMissing;

  const recordMissing = (address, slot) => {
    if (!activeMissing) return;
    if (slot === undefined) activeMissing.push([address]);
    else activeMissing.push([address, slot]);
  };

  let entries = null;
  let bootAccounts = null;
  let booting = !offline;
  let slotMisses = 0;
  let engine;

  if (offline) {
    engine = await createWasmBackend({
      chainId,
      hardfork: chainId === 1 ? "osaka" : "cancun",
      wasm,
    });
  } else {
    // Build loaded accounts directly in one pass for fork mode.
    entries = [];
    bootAccounts = new Map();
    for (const address of Object.keys(accounts)) {
      const acc = accounts[address];
      if (!acc) continue;
      const storage = {};
      if (address === HEX_ADDRESS) {
        for (let day = 0; day < hexDays.length; day += 1) {
          const value = hexDays[day];
          if (value !== undefined) storage[hexDaySlot(day)] = word(value);
        }
      }
      if (acc.storage) {
        for (const slot of Object.keys(acc.storage)) {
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
      const loaded = {
        balance: acc.balance ?? "0x0",
        nonce: acc.nonce ?? "0x0",
        code: getCodeAt(codes, acc.code, address),
        storage,
      };
      entries.push([address, loaded]);
      bootAccounts.set(address.toLowerCase(), loaded);
    }

    const codeHashes = new Map();
    const hashCode = (code) => {
      if (code === "0x") return NO_CODE;
      let hash = codeHashes.get(code);
      if (!hash) {
        hash = keccak256(code);
        codeHashes.set(code, hash);
      }
      return hash;
    };

    const answer = ({ method, params }) => {
      const [first, second] = params;
      switch (method) {
        case "eth_getBlockByNumber":
          return { ...savedBlock, transactions: [] };
        case "eth_getCode": {
          const address = String(first).toLowerCase();
          const acc = accounts[address];
          if (!acc) {
            recordMissing(address);
            return "0x";
          }
          return getCodeAt(codes, acc.code, address);
        }
        case "eth_getStorageAt": {
          const address = String(first).toLowerCase();
          if (accounts[address]?.code !== undefined)
            recordMissing(address, word(second));
          return ZERO_WORD;
        }
        case "eth_getProof": {
          const address = String(first).toLowerCase();
          const keys = second;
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
          const acc = accounts[address];
          if (!acc) recordMissing(address);
          const balance = acc?.balance ?? "0x0";
          const nonce = acc?.nonce ?? "0x0";
          const code = acc ? getCodeAt(codes, acc.code, address) : "0x";
          const storageProof = [];
          for (let i = 0; i < keys.length; i += 1) {
            const key = keys[i];
            if (acc?.code !== undefined) recordMissing(address, word(key));
            storageProof.push({ key, value: "0x0", proof: [] });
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

    engine = await createWasmBackend({
      chainId,
      wasm,
      fork: {
        url: "https://copy.invalid",
        blockNumber: Number(savedNumber),
      },
      fetch: async (_url, init) => {
        const body = init?.body;
        const text = typeof body === "string" ? body : decoder.decode(body);
        const asked = JSON.parse(text);
        const one = ({ id, method, params }) => ({
          jsonrpc: "2.0",
          id,
          result: answer({ method, params: params ?? [] }),
        });
        const answered = Array.isArray(asked) ? asked.map(one) : one(asked);
        return {
          status: 200,
          arrayBuffer: () => encoder.encode(JSON.stringify(answered)).buffer,
        };
      },
    });
  }

  let lastId = 0;
  try {
    if (offline) {
      const setup = [];
      const pushSetup = (method, params) => {
        setup.push({ jsonrpc: "2.0", method, params });
      };
      if (savedBlock.gasLimit)
        pushSetup("anvil_setBlockGasLimit", [savedBlock.gasLimit]);
      if (savedBlock.baseFeePerGas)
        pushSetup("anvil_setNextBlockBaseFeePerGas", [
          savedBlock.baseFeePerGas,
        ]);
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
      if (setupText !== null) {
        throw new Error(`ZEVM offline setup failed: ${setupText}`);
      }

      const addresses = Object.keys(accounts);
      for (let i = 0; i < addresses.length; i += 1) {
        const address = addresses[i];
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
        if (text !== null) {
          throw new Error(`zevm_setAccount failed for ${address}: ${text}`);
        }
      }
      if (twap && !(twap.address.toLowerCase() in accounts)) {
        const raw = engine.rpc(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "zevm_setAccount",
            params: [
              twap.address,
              { balance: "0x0", nonce: "0x0", code: twap.code, storage: {} },
            ],
          }),
        );
        const text = typeof raw === "string" || raw === null ? raw : await raw;
        if (text !== null) {
          throw new Error(`zevm_setAccount failed for TwapSwap: ${text}`);
        }
      }
    } else {
      const syncAccounts = [];
      for (let i = 0; i < entries.length; i += 1) {
        const [address, account] = entries[i];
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
      const batch = [];
      const flush = () => {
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
      const push = (method, params) => {
        batch.push({ jsonrpc: "2.0", method, params });
        if (batch.length === BATCH_LIMIT) return flush();
      };
      for (let i = 0; i < syncAccounts.length; i += 1) {
        const [address, account] = syncAccounts[i];
        const p = push("anvil_setNonce", [address, account.nonce]);
        if (p) await p;
      }
      for (let i = 0; i < entries.length; i += 1) {
        const [address, account] = entries[i];
        if (account.code !== "0x") {
          const p = push("anvil_setCode", [address, account.code]);
          if (p) await p;
        }
        const { storage } = account;
        for (const slot in storage) {
          const val = storage[slot];
          if (val === undefined) continue;
          const p = push("anvil_setStorageAt", [
            address,
            shortHex(slot),
            shortHex(val),
          ]);
          if (p) await p;
        }
      }
      if (twap && !bootAccounts.has(twap.address.toLowerCase())) {
        const p = push("anvil_setCode", [twap.address, twap.code]);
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
  } catch (err) {
    engine.close();
    throw err;
  } finally {
    activeMissing = null;
  }

  const finishAsk = (method, body, text) => {
    const { result, error } = JSON.parse(text ?? "{}");
    if (error) throw new RpcCallError(body, error);
    return blockOffset > 0n ? shiftResult(method, result, blockOffset) : result;
  };

  const ask = ({ method, params = [] }) => {
    lastId += 1;
    const adjusted =
      blockOffset > 0n
        ? unshiftParams(method, params, savedNumber, blockOffset)
        : params;
    const body = { jsonrpc: "2.0", id: lastId, method, params: adjusted };
    const raw = engine.rpc(JSON.stringify(body));
    if (typeof raw === "string" || raw === null) {
      return finishAsk(method, body, raw);
    }
    return raw.then((text) => finishAsk(method, body, text));
  };

  // Adaptive Multicall3 unwrapper for fork mode only (offline mode has zero fork restarts).
  const warmCalldata = new Set();
  const warmSubcalls = new Set();
  let zeroMissSubcalls = 0;

  const tryMulticall3 = (params) => {
    if (offline || params.length < 1 || params.length > 2) return undefined;
    const call = params[0];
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
    if (call.value !== undefined && BigInt(call.value) !== 0n) return undefined;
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
    let calls;
    try {
      [calls] = decodeAbiParameters(AGGREGATE3_INPUT, `0x${rawData.slice(10)}`);
    } catch {
      return undefined;
    }
    if (calls.length === 0) return undefined;
    const blockTag = params.length === 2 ? params[1] : undefined;
    const runSubcall = (target, callData) => {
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
      const seenInBatch = new Map();
      const results = new Array(calls.length);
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
        const { result, error } = JSON.parse(text ?? "{}");
        let entry;
        if (error) {
          if (!allowFailure || error.code !== 3)
            return ask({ method: "eth_call", params });
          const returnData =
            typeof error.data === "string" && error.data.startsWith("0x")
              ? error.data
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

  const withFee = async (transaction) => {
    const {
      maxFeePerGas,
      maxPriorityFeePerGas,
      type: _type,
      ...rest
    } = transaction;
    const isEip1559 =
      maxFeePerGas !== undefined || maxPriorityFeePerGas !== undefined;
    if (isEip1559) {
      const { baseFeePerGas } = await ask({
        method: "eth_getBlockByNumber",
        params: ["latest", false],
      });
      const base = BigInt(baseFeePerGas);
      const maxFee = BigInt(maxFeePerGas ?? baseFeePerGas);
      const maxTip = BigInt(maxPriorityFeePerGas ?? "0x0");
      if (maxFee < base) throw new Error("maxFeePerGas below baseFeePerGas");
      if (maxFee < maxTip)
        throw new Error("maxFeePerGas below maxPriorityFeePerGas");
      const effective = base + maxTip > maxFee ? maxFee : base + maxTip;
      // @heartdapp/mock-evm's eth_sendTransaction only parses legacy gasPrice, not EIP-1559 fields.
      const gasPrice = numberToHex(effective);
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
        rest.gasPrice ?? numberToHex((BigInt(block.baseFeePerGas) * 5n) / 4n),
    };
  };

  const earlier = saved.sent ?? [];
  const sent = earlier.map(({ hash }) => hash);
  const earlierByHash = new Map();
  const earlierByBlock = new Map();
  for (const item of earlier) {
    if (!earlierByHash.has(item.hash)) earlierByHash.set(item.hash, item);
    if (!earlierByBlock.has(item.block.number))
      earlierByBlock.set(item.block.number, item);
  }
  const ofEarlier = (method, params) => {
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

  return {
    trackMissing,
    request({ method, params }, missing) {
      activeMissing = missing;
      let isAsync = false;
      try {
        if (method === SENT_METHOD) return [...sent];
        const paramList = Array.isArray(params) ? params : [];
        const known = ofEarlier(method, paramList);
        if (known) return known;
        if (method === "eth_call") {
          const unwrapped = tryMulticall3(paramList);
          if (unwrapped) {
            isAsync = true;
            return unwrapped.finally(() => {
              activeMissing = null;
            });
          }
        }
        if (method !== "eth_sendTransaction") {
          const res = ask({ method, params });
          if (res instanceof Promise) {
            isAsync = true;
            return res.finally(() => {
              activeMissing = null;
            });
          }
          return res;
        }
        isAsync = true;
        return (async () => {
          const [transaction = {}] = paramList;
          const hash = await ask({
            method,
            params: [await withFee(transaction)],
          });
          sent.push(hash);
          return hash;
        })().finally(() => {
          activeMissing = null;
        });
      } finally {
        if (!isAsync) activeMissing = null;
      }
    },
    close() {
      engine.close();
    },
  };
}

function formatError(id, err, missing) {
  const reply =
    err instanceof RpcCallError
      ? { id, ok: false, rpcError: { body: err.body, error: err.error } }
      : {
          id,
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        };
  if (missing?.length) reply.missing = missing;
  return reply;
}

let current = null;
let queue = Promise.resolve();

async function handle(msg) {
  if (msg.type === "close") {
    if (current) {
      current.close();
      current = null;
    }
    return;
  }
  if (msg.type === "start") {
    if (current) {
      current.close();
      current = null;
    }
    const missing = msg.trackMissing ? [] : null;
    try {
      current = await startInstance(msg, missing);
      parentPort.postMessage(
        missing?.length
          ? { id: msg.id, ok: true, result: null, missing }
          : { id: msg.id, ok: true, result: null },
      );
    } catch (err) {
      parentPort.postMessage(formatError(msg.id, err, missing));
    }
    return;
  }
  if (msg.type === "rpc") {
    if (!current) {
      parentPort.postMessage({
        id: msg.id,
        ok: false,
        message: "ZEVM backend is closed",
      });
      return;
    }
    const missing = current.trackMissing ? [] : null;
    try {
      const res = current.request(msg.request, missing);
      const result = res instanceof Promise ? await res : res;
      parentPort.postMessage(
        missing?.length
          ? { id: msg.id, ok: true, result, missing }
          : { id: msg.id, ok: true, result },
      );
    } catch (err) {
      parentPort.postMessage(formatError(msg.id, err, missing));
    }
  }
}

parentPort.on("message", (msg) => {
  queue = queue.then(() => handle(msg));
});
