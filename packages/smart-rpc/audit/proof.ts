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

export type Header = Readonly<Record<string, unknown>>;

function quantityBytes(value: string): Hex {
  const digits = BigInt(value).toString(16);
  if (digits === "0") return "0x";
  return `0x${digits.length % 2 ? "0" : ""}${digits}`;
}

/** The hash a header's fields really have, whatever `hash` it claims. */
export function headerHash(header: Header): Hex {
  const fields = HEADER_FIELDS.filter((name) => header[name] != null).map(
    (name) => {
      const value = String(header[name]);
      return QUANTITY_FIELDS.has(name) ? quantityBytes(value) : (value as Hex);
    },
  );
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
  const path = keccak256(address).slice(2);
  let expected: unknown = stateRoot;
  let depth = 0;
  for (const node of proof) {
    if (keccak256(node) !== expected) {
      throw new Error("a proof node does not match the hash its parent holds");
    }
    const items = fromRlp(node, "hex");
    if (!Array.isArray(items)) throw new Error("a proof node is not a list");
    if (items.length === 17) {
      expected = items[Number.parseInt(path[depth] ?? "", 16)];
      depth += 1;
      continue;
    }
    const encoded = String(items[0]).slice(2);
    const flag = Number.parseInt(encoded[0] ?? "", 16);
    const segment = encoded.slice(flag % 2 ? 1 : 2);
    if (!path.startsWith(segment, depth)) {
      throw new Error("the proof leads to a different account");
    }
    depth += segment.length;
    if (flag < 2) {
      expected = items[1];
      continue;
    }
    if (depth !== path.length) throw new Error("the proof ends early");
    const account = fromRlp(items[1] as Hex, "hex") as Hex[];
    const [, balance, , codeHash] = account;
    if (balance === undefined || codeHash === undefined) {
      throw new Error("the proven account is malformed");
    }
    return { balance: balance === "0x" ? 0n : BigInt(balance), codeHash };
  }
  throw new Error("the proof ends early");
}
