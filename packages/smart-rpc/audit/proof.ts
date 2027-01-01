import { fromRlp, type Hex, keccak256, toRlp } from "viem";

/** Header fields in RLP order. Later forks append, so absent trailing fields are skipped. */
const HEADER_FIELDS = [
  "parentHash",
  "sha3Uncles",
  "miner",
  "stateRoot",
  "transactionsRoot",
  "receiptsRoot",
  "logsBloom",
  "difficulty",
  "number",
  "gasLimit",
  "gasUsed",
  "timestamp",
  "extraData",
  "mixHash",
  "nonce",
  "baseFeePerGas",
  "withdrawalsRoot",
  "blobGasUsed",
  "excessBlobGas",
  "parentBeaconBlockRoot",
  "requestsHash",
] as const;

/** Known Ethereum/PulseChain fork header lengths: Frontier..Berlin (15), London (16), Shanghai (17), Cancun (20), Prague (21). */
const VALID_HEADER_LENGTHS: ReadonlySet<number> = new Set([15, 16, 17, 20, 21]);

const QUANTITY_FIELDS: ReadonlySet<string> = new Set([
  "difficulty",
  "number",
  "gasLimit",
  "gasUsed",
  "timestamp",
  "baseFeePerGas",
  "blobGasUsed",
  "excessBlobGas",
]);

const FIXED_BYTE_LENGTHS: Readonly<Record<string, number>> = {
  parentHash: 32,
  sha3Uncles: 32,
  miner: 20,
  stateRoot: 32,
  transactionsRoot: 32,
  receiptsRoot: 32,
  logsBloom: 256,
  mixHash: 32,
  nonce: 8,
  withdrawalsRoot: 32,
  parentBeaconBlockRoot: 32,
  requestsHash: 32,
};

export type Header = Readonly<Record<string, unknown>>;

function isStrictQuantity(value: unknown): value is Hex {
  return typeof value === "string" && /^0x[0-9a-f]{1,64}$/i.test(value);
}

function isEvenHex(value: unknown): value is Hex {
  return typeof value === "string" && /^0x(?:[0-9a-f]{2})*$/i.test(value);
}

function quantityBytes(value: string): Hex {
  const digits = BigInt(value).toString(16);
  if (digits === "0") return "0x";
  return `0x${digits.length % 2 ? "0" : ""}${digits}`;
}

/** The hash a header's fields really have, whatever `hash` it claims. */
export function headerHash(header: Header): Hex {
  let length = 0;
  for (let index = 0; index < HEADER_FIELDS.length; index += 1) {
    const name = HEADER_FIELDS[index];
    if (name !== undefined && header[name] != null) {
      if (index !== length) {
        throw new Error(`header omits ${HEADER_FIELDS[length]} before ${name}`);
      }
      length += 1;
    }
  }
  if (!VALID_HEADER_LENGTHS.has(length)) {
    throw new Error(`unsupported header field count: ${length}`);
  }
  const fields: Hex[] = [];
  for (let index = 0; index < length; index += 1) {
    const name = HEADER_FIELDS[index];
    if (name === undefined) continue;
    const raw = header[name];
    if (QUANTITY_FIELDS.has(name)) {
      if (!isStrictQuantity(raw)) {
        throw new Error(`header.${name} is not a valid hex quantity`);
      }
      fields.push(quantityBytes(raw));
    } else {
      const fixedBytes = FIXED_BYTE_LENGTHS[name];
      if (!isEvenHex(raw)) {
        throw new Error(`header.${name} is not valid hex data`);
      }
      if (fixedBytes !== undefined && raw.length !== 2 + fixedBytes * 2) {
        throw new Error(`header.${name} must be ${fixedBytes} bytes`);
      }
      fields.push(raw.toLowerCase() as Hex);
    }
  }
  return keccak256(toRlp(fields));
}

export interface Account {
  readonly balance: bigint;
  readonly codeHash: Hex;
}

/** Walk a Merkle-Patricia account proof from `stateRoot`. Throws unless it proves `address`. */
export function verifyAccount(
  stateRoot: Hex,
  address: Hex,
  proof: readonly Hex[],
): Account {
  if (!isEvenHex(stateRoot) || stateRoot.length !== 66) {
    throw new Error("stateRoot must be a 32-byte hex string");
  }
  if (!isEvenHex(address) || address.length === 2) {
    throw new Error("address must be a non-empty hex string");
  }
  if (!Array.isArray(proof) || proof.length === 0) {
    throw new Error("the proof ends early");
  }
  const path = keccak256(address.toLowerCase() as Hex).slice(2);
  let expected: string = stateRoot.toLowerCase();
  let depth = 0;
  for (let index = 0; index < proof.length; index += 1) {
    const node = proof[index];
    if (!isEvenHex(node)) {
      throw new Error("a proof node is not valid hex");
    }
    const normalizedNode = node.toLowerCase() as Hex;
    if (keccak256(normalizedNode) !== expected) {
      throw new Error("a proof node does not match the hash its parent holds");
    }
    const items = fromRlp(normalizedNode, "hex");
    if (!Array.isArray(items)) throw new Error("a proof node is not a list");
    if (items.length === 17) {
      if (depth >= path.length) {
        throw new Error("the proof extends past the account key");
      }
      const next = items[Number.parseInt(path[depth] ?? "", 16)];
      if (typeof next !== "string" || !isEvenHex(next) || next.length !== 66) {
        throw new Error("a branch node does not point to a child hash");
      }
      expected = next.toLowerCase();
      depth += 1;
      continue;
    }
    if (items.length !== 2) {
      throw new Error("a proof node has an invalid number of items");
    }
    const [rawKey, rawValue] = items;
    if (typeof rawKey !== "string" || !isEvenHex(rawKey) || rawKey.length < 4) {
      throw new Error("a proof node has a malformed compact key");
    }
    const encoded = rawKey.slice(2).toLowerCase();
    const flag = Number.parseInt(encoded[0] ?? "", 16);
    if (Number.isNaN(flag) || flag < 0 || flag > 3) {
      throw new Error("a proof node has an invalid hex-prefix flag");
    }
    if (flag % 2 === 0 && encoded[1] !== "0") {
      throw new Error("a proof node has a non-zero padding nibble");
    }
    const segment = encoded.slice(flag % 2 ? 1 : 2);
    if (!path.startsWith(segment, depth)) {
      throw new Error("the proof leads to a different account");
    }
    depth += segment.length;
    if (flag < 2) {
      if (
        typeof rawValue !== "string" ||
        !isEvenHex(rawValue) ||
        rawValue.length !== 66
      ) {
        throw new Error("an extension node does not point to a child hash");
      }
      expected = rawValue.toLowerCase();
      continue;
    }
    if (depth !== path.length) throw new Error("the proof ends early");
    if (index !== proof.length - 1) {
      throw new Error("the proof contains trailing unverified nodes");
    }
    if (typeof rawValue !== "string" || !isEvenHex(rawValue)) {
      throw new Error("the proven account is malformed");
    }
    const account = fromRlp(rawValue as Hex, "hex");
    if (!Array.isArray(account) || account.length !== 4) {
      throw new Error("the proven account is malformed");
    }
    const [nonce, balance, storageRoot, codeHash] = account;
    if (
      typeof nonce !== "string" ||
      typeof balance !== "string" ||
      typeof storageRoot !== "string" ||
      typeof codeHash !== "string" ||
      !isEvenHex(nonce) ||
      !isEvenHex(balance) ||
      !isEvenHex(storageRoot) ||
      storageRoot.length !== 66 ||
      !isEvenHex(codeHash) ||
      codeHash.length !== 66
    ) {
      throw new Error("the proven account is malformed");
    }
    return {
      balance: balance === "0x" ? 0n : BigInt(balance),
      codeHash: codeHash.toLowerCase() as Hex,
    };
  }
  throw new Error("the proof ends early");
}
