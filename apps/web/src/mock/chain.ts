import { createWasmBackend, type WasmSource } from "@evmts/zevm/browser";
import {
  type Address,
  encodeAbiParameters,
  type Hash,
  type Hex,
  keccak256,
  numberToHex,
  RpcRequestError,
} from "viem";
import { type RpcObject, SENT_METHOD, type SentTransaction } from "./sent";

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

/** Where Solidity keeps a mapping's value. */
export const slotOf = (key: bigint | Address, slot: bigint | Hash): Hash =>
  keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }],
      [BigInt(key), BigInt(slot)],
    ),
  );
export const hexDaySlot = (day: number) => slotOf(BigInt(day), HEX_DAYS_SLOT);

/** The engine takes every slot and value in full. */
export const word = (value: Hex | bigint): Hash =>
  numberToHex(BigInt(value), { size: 32 });

const NO_CODE = keccak256("0x");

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
}
interface AccountInfo {
  balance: Hex;
  nonce: Hex;
}
/** HEX's list of days, by slot. */
export const hexDaySlots = (days: Hex[]): Record<Hash, Hex> =>
  Object.fromEntries(days.map((value, day) => [hexDaySlot(day), word(value)]));

/** The list of code in full. */
export function fullCodes(codes: SavedChain["codes"]): Hex[] {
  const full: Hex[] = [];
  for (const [index, code] of codes.entries()) {
    if (typeof code === "string") {
      full.push(code);
      continue;
    }
    if (
      !Number.isInteger(code.like) ||
      code.like < 0 ||
      code.like >= full.length
    ) {
      throw new Error(
        `Invalid SimilarCode.like (${code.like}) at code index ${index}`,
      );
    }
    const base = full[code.like];
    if (base === undefined) {
      throw new Error(
        `Invalid SimilarCode.like (${code.like}) at code index ${index}`,
      );
    }
    let text: string = base;
    for (const [start, part] of code.parts)
      text = text.slice(0, start) + part + text.slice(start + part.length);
    full.push(text as Hex);
  }
  return full;
}

/** Answers from a saved copy. What isn't in it was empty on the real chain, or was never read. */
export function savedSource(
  saved: SavedChain,
  /** Hears of everything that isn't in it. Without a slot, it is the whole account. */
  onMissing?: (address: Address, slot?: Hash) => void,
): StateSource {
  const accounts: Record<Address, SavedAccount> = {};
  for (const [rawAddress, account] of Object.entries(saved.accounts)) {
    const address = rawAddress.toLowerCase() as Address;
    const storage = account.storage
      ? (Object.fromEntries(
          Object.entries(account.storage).map(([slot, value]) => [
            word(slot as Hex),
            value,
          ]),
        ) as Record<Hex, Hex>)
      : undefined;
    accounts[address] = storage ? { ...account, storage } : account;
  }
  const codes = fullCodes(saved.codes);
  const load = (rawAddress: Address): LoadedAccount => {
    const address = rawAddress.toLowerCase() as Address;
    const {
      balance = "0x0",
      nonce = "0x0",
      code,
      storage,
    } = accounts[address] ?? {};
    if (code !== undefined && (code < 0 || code >= codes.length)) {
      throw new Error(`Invalid code index ${code} for ${address}`);
    }
    const slots = Object.entries(storage ?? {}) as [Hash, Hex][];
    return {
      balance,
      nonce,
      code: code === undefined ? "0x" : (codes[code] ?? "0x"),
      storage: {
        ...(address === HEX_ADDRESS && hexDaySlots(saved.hexDays)),
        ...Object.fromEntries(
          slots.map(([slot, value]) => [slot, word(value)]),
        ),
      },
    };
  };
  return {
    known: () =>
      Object.fromEntries(
        (Object.keys(accounts) as Address[]).map((one) => [one, load(one)]),
      ),
    block: () => saved.block,
    code: (rawAddress) => {
      const address = rawAddress.toLowerCase() as Address;
      if (!accounts[address]) onMissing?.(address);
      return load(address).code;
    },
    account: load,
    slot: (rawAddress, rawSlot) => {
      const address = rawAddress.toLowerCase() as Address;
      const slot = word(rawSlot);
      if (accounts[address]?.code !== undefined) onMissing?.(address, slot);
      return "0x0";
    },
    sent: saved.sent,
  };
}

/** Speaks to the engine as the server it was forked from. */
async function answer(
  source: StateSource,
  { method, params }: { method: string; params: unknown[] },
): Promise<unknown> {
  const [first, second] = params;
  const address = String(first).toLowerCase() as Address;
  switch (method) {
    case "eth_getBlockByNumber":
      return { ...(await source.block()), transactions: [] };
    case "eth_getCode":
      return source.code(address);
    case "eth_getStorageAt":
      return word(await source.slot(address, word(second as Hex)));
    // The engine asks for storage this way, and takes the values without their proofs.
    case "eth_getProof": {
      const [{ balance, nonce }, code] = await Promise.all([
        source.account(address),
        source.code(address),
      ]);
      return {
        address,
        balance,
        nonce,
        codeHash: code === "0x" ? NO_CODE : keccak256(code),
        storageHash: word(0n),
        accountProof: [],
        storageProof: await Promise.all(
          (second as Hash[]).map(async (key) => ({
            key,
            value: numberToHex(BigInt(await source.slot(address, word(key)))),
            proof: [],
          })),
        ),
      };
    }
    default:
      return null;
  }
}

/** Starts a chain. Nothing it does leaves the page: what it hasn't got comes from `source`. */
export async function startChain(
  chainId: number,
  source: StateSource,
  wasm: WasmSource,
): Promise<MockChain> {
  const { number } = await source.block();
  const respond: typeof fetch = async (_url, init) => {
    const body = init?.body;
    const text =
      typeof body === "string"
        ? body
        : new TextDecoder().decode(body as BufferSource);
    const asked = JSON.parse(text);
    const one = async ({ id, method, params }: RpcObject) => ({
      jsonrpc: "2.0",
      id,
      result: await answer(source, {
        method: method as string,
        params: (params as unknown[]) ?? [],
      }),
    });
    const answered = Array.isArray(asked)
      ? await Promise.all(asked.map(one))
      : await one(asked);
    return new Response(JSON.stringify(answered), {
      headers: { "content-type": "application/json" },
    });
  };
  const engine = await createWasmBackend({
    chainId,
    wasm,
    // The address is never opened, because `respond` stands in for the network.
    fork: { url: "https://copy.invalid", blockNumber: Number(number) },
    fetch: respond,
  });
  let lastId = 0;
  const ask = async ({ method, params = [] }: RpcRequest) => {
    lastId += 1;
    const body = { jsonrpc: "2.0", id: lastId, method, params };
    const text = await engine.rpc(JSON.stringify(body));
    const { result, error } = JSON.parse(text ?? "{}");
    if (error) throw new RpcRequestError({ body, error, url: "" });
    return result;
  };
  /** Fills in gas and fee defaults, translating EIP-1559 fields for the mock engine. */
  const withFee = async (transaction: RpcObject) => {
    const { baseFeePerGas } = await ask({
      method: "eth_getBlockByNumber",
      params: ["latest", false],
    });
    const {
      maxFeePerGas,
      maxPriorityFeePerGas,
      type: _type,
      ...rest
    } = transaction;
    let gasPrice: Hex;
    if (maxFeePerGas !== undefined || maxPriorityFeePerGas !== undefined) {
      const base = BigInt(baseFeePerGas);
      const maxFee = BigInt((maxFeePerGas ?? baseFeePerGas) as Hex);
      const maxTip = BigInt((maxPriorityFeePerGas ?? "0x0") as Hex);
      if (maxFee < base) throw new Error("maxFeePerGas below baseFeePerGas");
      if (maxFee < maxTip)
        throw new Error("maxFeePerGas below maxPriorityFeePerGas");
      const effective = base + maxTip > maxFee ? maxFee : base + maxTip;
      // @evmts/zevm's eth_sendTransaction only parses legacy gasPrice, not EIP-1559 fields.
      gasPrice = numberToHex(effective);
    } else {
      gasPrice =
        (rest.gasPrice as Hex | undefined) ??
        numberToHex((BigInt(baseFeePerGas) * 5n) / 4n);
    }
    const gas =
      rest.gas ??
      numberToHex(
        (BigInt(await ask({ method: "eth_estimateGas", params: [rest] })) *
          5n) /
          4n,
      );
    return { ...rest, gas, gasPrice };
  };
  const earlier = source.sent ?? [];
  const sent = earlier.map(({ hash }) => hash);
  /** Answers about what was sent before the copy was made, which the engine never saw. */
  const ofEarlier = (method: string, [first]: unknown[]) => {
    const found = earlier.find(
      ({ hash, block }) => first === hash || first === block.number,
    );
    switch (found && method) {
      case "eth_getTransactionByHash":
        return found?.transaction;
      case "eth_getTransactionReceipt":
        return found?.receipt;
      case "eth_getBlockByNumber":
        return found?.block;
    }
  };
  const request = async ({ method, params }: RpcRequest) => {
    if (method === SENT_METHOD) return [...sent];
    const known = ofEarlier(method, (params as unknown[]) ?? []);
    if (known) return known;
    if (method !== "eth_sendTransaction") return ask({ method, params });
    const [transaction = {}] = (params as RpcObject[] | undefined) ?? [];
    const hash = await ask({ method, params: [await withFee(transaction)] });
    sent.push(hash);
    return hash;
  };
  const set = (what: string, ...params: unknown[]) =>
    ask({ method: `anvil_set${what}`, params });
  for (const [address, account] of Object.entries(source.known())) {
    const { balance, nonce, code, storage } = account;
    await set("Balance", address, balance);
    await set("Nonce", address, nonce);
    if (code !== "0x") await set("Code", address, code);
    for (const [slot, value] of Object.entries(storage))
      await set("StorageAt", address, slot, value);
  }
  // The demo wallet and the bridge's validators have no keys here.
  await ask({ method: "anvil_autoImpersonateAccount", params: [true] });
  // Otherwise the engine wants more than Ethereum's blocks ask for these days.
  await set("MinGasPrice", "0x0");
  return { request, close: () => engine.close() };
}
