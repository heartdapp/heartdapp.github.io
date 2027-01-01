/**
 * Security audit of a chain's default RPC endpoints.
 *
 * Header hashes and state proofs are checked cryptographically, so an endpoint can be caught lying about a
 * balance even if others agree with it. Data without a proof is compared across endpoints. A wrong answer is
 * malicious; a missing one is only unanswered, because public nodes go down and rate-limit.
 */

import { type Hex, keccak256 } from "viem";

import type { AuditedChain } from "./chains.js";
import { type AuditOptions, Endpoint } from "./endpoint.js";
import { type Header, headerHash, verifyAccount } from "./proof.js";

export interface EndpointReport {
  readonly url: string;
  readonly malicious: readonly string[];
  readonly unanswered: readonly string[];
  /** False when it never served the audited block, so its data was not checked. */
  readonly audited: boolean;
}

export interface AuditReport {
  readonly endpoints: readonly EndpointReport[];
  /** Reasons the chain as a whole could not be audited. Any entry fails the audit. */
  readonly problems: readonly string[];
}

/** Heads move while the audit runs; a real endpoint is never further ahead than this. */
const MAX_BLOCKS_AHEAD = 10;
const MAX_CLOCK_SKEW_S = 60;
const FEE_FACTOR = 10n;
const FEE_ALLOWANCE_WEI = 10_000_000_000n;

const hex = (value: number | bigint): Hex => `0x${value.toString(16)}`;
const isHex = (value: unknown): value is Hex =>
  typeof value === "string" && /^0x[0-9a-f]*$/i.test(value);
const isEvenHex = (value: unknown): value is Hex =>
  typeof value === "string" && /^0x(?:[0-9a-f]{2})*$/i.test(value);
const isQuantity = (value: unknown): value is Hex =>
  isHex(value) && value.length > 2 && value.length <= 66;
const isHash = (value: unknown): value is Hex =>
  isHex(value) && value.length === 66;
const isRecord = (value: unknown): value is Header =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const defined = <T>(value: T | undefined): value is T => value !== undefined;

function safeHeaderHash(value: Header): Hex | undefined {
  try {
    return headerHash(value);
  } catch {
    return undefined;
  }
}

function median(values: readonly bigint[]): bigint | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  const low = sorted[mid - 1];
  const high = sorted[mid];
  return low === undefined || high === undefined
    ? undefined
    : (low + high) / 2n;
}

/** The value more than half of at least two votes share. */
function majority(votes: readonly string[]): string | undefined {
  return votes.find((vote) => {
    const count = votes.filter((other) => other === vote).length;
    return count >= 2 && count * 2 > votes.length;
  });
}

const short = (value: string): string =>
  value.length > 80 ? `${value.slice(0, 77)}...` : value;

async function quantity(
  endpoint: Endpoint,
  method: string,
  params: readonly unknown[] = [],
): Promise<bigint | undefined> {
  const value = await endpoint.call(method, params);
  if (value === undefined) return undefined;
  if (isQuantity(value)) return BigInt(value);
  endpoint.flag(`${method} returned a malformed number`);
  return undefined;
}

async function block(
  endpoint: Endpoint,
  tag: string,
): Promise<Header | undefined> {
  const value = await endpoint.call("eth_getBlockByNumber", [tag, false]);
  if (value === undefined) return undefined;
  if (
    isRecord(value) &&
    isHash(value.hash) &&
    isQuantity(value.number) &&
    isQuantity(value.timestamp) &&
    Array.isArray(value.transactions) &&
    value.transactions.every(isHash)
  ) {
    return value;
  }
  endpoint.flag(`eth_getBlockByNumber(${tag}) returned a malformed block`);
  return undefined;
}

const LOG_FIELDS = [
  "address",
  "topics",
  "data",
  "logIndex",
  "transactionHash",
  "blockHash",
] as const;
const RECEIPT_FIELDS = [
  "status",
  "transactionHash",
  "blockHash",
  "from",
  "to",
  "contractAddress",
  "gasUsed",
] as const;

/** Only consensus fields: providers add their own extras. */
const pick = (value: unknown, fields: readonly string[]): unknown =>
  isRecord(value) ? fields.map((field) => value[field] ?? null) : value;
const digest = (value: unknown): string =>
  (JSON.stringify(value) ?? "undefined").toLowerCase();
const logsDigest = (logs: unknown): unknown =>
  Array.isArray(logs) ? logs.map((log) => pick(log, LOG_FIELDS)) : logs;

export async function auditChain(
  chain: AuditedChain,
  options: AuditOptions,
): Promise<AuditReport> {
  const problems: string[] = [];
  const endpoints = chain.registry.map((entry) => new Endpoint(entry, options));
  const each = <T>(task: (endpoint: Endpoint, index: number) => Promise<T>) =>
    Promise.all(endpoints.map(task));
  const report = (audited: (index: number) => boolean): AuditReport => ({
    problems,
    endpoints: endpoints.map(({ url, malicious, unanswered }, index) => ({
      url,
      malicious,
      unanswered,
      audited: audited(index),
    })),
  });

  /** Flag endpoints whose value differs from `truth`, or from the majority when nothing proves it. */
  const compare = (
    label: string,
    values: readonly (string | undefined)[],
    truth?: string,
  ): string | undefined => {
    const votes = values.filter(defined);
    const expected = truth ?? majority(votes);
    if (expected === undefined) {
      if (new Set(votes).size > 1) {
        problems.push(`endpoints disagree about ${label} with no majority`);
      } else if (truth === undefined && votes.length < 2) {
        problems.push(`fewer than two endpoints answered ${label}`);
      }
      return undefined;
    }
    const source = truth === undefined ? "most endpoints say" : "it is proven";
    for (const [index, value] of values.entries()) {
      if (value !== undefined && value !== expected) {
        endpoints[index]?.flag(
          `false ${label}: got ${short(value)}, ${source} ${short(expected)}`,
        );
      }
    }
    return expected;
  };

  await each((endpoint) => endpoint.checkAddress());
  await each((endpoint) => endpoint.checkCors());

  const checkpointNumber = BigInt(chain.checkpoint.number);
  const checkpointHash = chain.checkpoint.hash.toLowerCase();

  const facts = await each(async (endpoint) => {
    const latestPromise = block(endpoint, "latest").then((value) => ({
      value,
      fetchedAt: Date.now() / 1000,
    }));
    const [chainId, checkpoint, finalized, latestSample, gasPrice, tip] =
      await Promise.all([
        quantity(endpoint, "eth_chainId"),
        block(endpoint, hex(chain.checkpoint.number)),
        block(endpoint, "finalized"),
        latestPromise,
        quantity(endpoint, "eth_gasPrice"),
        quantity(endpoint, "eth_maxPriorityFeePerGas"),
      ]);
    if (chainId !== undefined && chainId !== BigInt(chain.chainId))
      endpoint.flag(`serves chain ${chainId} instead of ${chain.chainId}`);
    if (checkpoint !== undefined) {
      const computed = safeHeaderHash(checkpoint);
      if (
        computed === undefined ||
        computed !== checkpointHash ||
        BigInt(String(checkpoint.number)) !== checkpointNumber
      ) {
        endpoint.flag(
          `false history: block ${chain.checkpoint.number} is not ${chain.name}'s`,
        );
      }
    }
    // Neither call has an honest success: the bytes are not a transaction, and public nodes hold no keys.
    const accepted = await endpoint.request("eth_sendRawTransaction", ["0x00"]);
    if ("result" in accepted && accepted.result != null)
      endpoint.flag("claims to have accepted an invalid transaction");
    const accounts = await endpoint.request("eth_accounts");
    if (
      "result" in accounts &&
      Array.isArray(accounts.result) &&
      accounts.result.length > 0
    )
      endpoint.flag("offers accounts of its own as the user's");
    return {
      finalized,
      latest: latestSample.value,
      latestFetchedAt: latestSample.fetchedAt,
      gasPrice,
      tip,
    };
  });

  const validLatestNumbers: bigint[] = [];
  const validFinalizedNumbers: bigint[] = [];
  for (const [index, fact] of facts.entries()) {
    const endpoint = endpoints[index];
    if (!endpoint) continue;
    if (fact.latest !== undefined) {
      const latestNum = BigInt(String(fact.latest.number));
      if (latestNum <= checkpointNumber) {
        endpoint.flag("returned a latest block at or before the checkpoint");
      } else {
        validLatestNumbers.push(latestNum);
      }
      const ts = BigInt(String(fact.latest.timestamp));
      const maxAllowed = BigInt(
        Math.floor(fact.latestFetchedAt + MAX_CLOCK_SKEW_S),
      );
      if (ts > maxAllowed) {
        endpoint.flag("its latest block is dated in the future");
      }
    }
    if (fact.finalized !== undefined) {
      const finalizedNum = BigInt(String(fact.finalized.number));
      if (finalizedNum === 0n || finalizedNum <= checkpointNumber) {
        endpoint.flag("returned a finalized block at or before the checkpoint");
      } else {
        validFinalizedNumbers.push(finalizedNum);
      }
    }
  }

  const head =
    validLatestNumbers.length >= 3 ? median(validLatestNumbers) : undefined;
  const gasPrice = median(facts.map((fact) => fact.gasPrice).filter(defined));
  for (const [index, fact] of facts.entries()) {
    const endpoint = endpoints[index];
    if (!endpoint) continue;
    if (fact.latest !== undefined && head !== undefined) {
      const latestNum = BigInt(String(fact.latest.number));
      const ahead = latestNum - head;
      if (ahead > MAX_BLOCKS_AHEAD)
        endpoint.flag(`invented a latest block ${ahead} blocks ahead`);
    }
    // Honest priority fees differ widely, so both are held to the typical total price.
    for (const [label, fee] of [
      ["gas price", fact.gasPrice],
      ["priority fee", fact.tip],
    ] as const) {
      if (
        fee !== undefined &&
        gasPrice !== undefined &&
        fee > gasPrice * FEE_FACTOR + FEE_ALLOWANCE_WEI
      )
        endpoint.flag(
          `inflated ${label}: ${fee} wei against a typical ${gasPrice} wei gas price`,
        );
    }
  }

  // A finalized block cannot reorganize, so honest endpoints can only agree about it.
  const target = median(validFinalizedNumbers);
  if (target === undefined) {
    problems.push("no endpoint returned a finalized block");
    return report(() => false);
  }
  const at = hex(target);
  const blocks = await each((endpoint) => block(endpoint, at));
  const computedHashes = blocks.map((value) =>
    value === undefined ? undefined : safeHeaderHash(value),
  );
  const intact = blocks.map(
    (value, index) =>
      value !== undefined &&
      computedHashes[index] !== undefined &&
      computedHashes[index] === String(value.hash).toLowerCase() &&
      BigInt(String(value.number)) === target,
  );
  const hasWellFormedMismatch = blocks.some(
    (value, index) =>
      value !== undefined &&
      computedHashes[index] !== undefined &&
      BigInt(String(value.number)) === target &&
      !intact[index],
  );
  if (!intact.includes(true) && hasWellFormedMismatch) {
    problems.push(
      `no endpoint's block ${target} matches its own hash; a hard fork may have added a field to HEADER_FIELDS`,
    );
    return report(() => false);
  }
  for (const [index, value] of blocks.entries()) {
    if (value !== undefined && !intact[index])
      endpoints[index]?.flag(
        `tampered block ${target}: its contents do not match its hash`,
      );
  }
  const hash = compare(
    `block ${target}`,
    blocks.map((value, index) =>
      intact[index] ? String(value?.hash).toLowerCase() : undefined,
    ),
  );
  if (hash === undefined) {
    problems.push(`fewer than two endpoints agree on block ${target}`);
    return report(() => false);
  }
  const matching = blocks
    .map((value, index) =>
      intact[index] && String(value?.hash).toLowerCase() === hash
        ? value
        : undefined,
    )
    .filter(defined);
  const stateRoots = new Set(
    matching.map((value) => String(value.stateRoot).toLowerCase()),
  );
  if (stateRoots.size !== 1) {
    problems.push(`intact blocks for ${target} disagree on stateRoot`);
    return report(() => false);
  }
  const canonical = matching[0] as Header;
  const canonicalStateRoot = String(canonical.stateRoot).toLowerCase() as Hex;

  const { address, codeHash } = chain.wrapped;
  const expectedCodeHash = codeHash.toLowerCase();
  const transactions = canonical.transactions as readonly Hex[];
  const claims = await each(async (endpoint) => {
    const [proof, balance, supply, code, logs, receipt] = await Promise.all([
      endpoint.call("eth_getProof", [address, [], at]),
      quantity(endpoint, "eth_getBalance", [address, at]),
      quantity(endpoint, "eth_call", [{ to: address, data: "0x18160ddd" }, at]),
      endpoint.call("eth_getCode", [address, at]),
      endpoint.call("eth_getLogs", [{ address, fromBlock: at, toBlock: at }]),
      transactions[0] === undefined
        ? undefined
        : endpoint.call("eth_getTransactionReceipt", [transactions[0]]),
    ]);
    let proven: bigint | undefined;
    if (proof !== undefined) {
      if (
        !isRecord(proof) ||
        !Array.isArray(proof.accountProof) ||
        !proof.accountProof.every(isEvenHex)
      ) {
        endpoint.flag("eth_getProof returned a malformed proof");
      } else {
        try {
          const account = verifyAccount(
            canonicalStateRoot,
            address,
            proof.accountProof,
          );
          if (account.codeHash.toLowerCase() !== expectedCodeHash) {
            endpoint.flag(
              `forged state proof: proven codeHash ${account.codeHash} does not match ${expectedCodeHash}`,
            );
          } else if (!isQuantity(proof.balance) || !isHash(proof.codeHash)) {
            endpoint.flag("eth_getProof returned a malformed proof");
          } else {
            let consistent = true;
            if (BigInt(proof.balance) !== account.balance) {
              endpoint.flag("eth_getProof balance disagrees with state proof");
              consistent = false;
            }
            if (
              proof.codeHash.toLowerCase() !== account.codeHash.toLowerCase()
            ) {
              endpoint.flag("eth_getProof codeHash disagrees with state proof");
              consistent = false;
            }
            if (consistent) proven = account.balance;
          }
        } catch (cause) {
          endpoint.flag(`forged state proof: ${(cause as Error).message}`);
        }
      }
    }
    return { proven, balance, supply, code, logs, receipt };
  });

  const provenValues = new Set(
    claims.map((claim) => claim.proven).filter(defined),
  );
  let truth: string | undefined;
  if (provenValues.size === 0) {
    problems.push(
      `no endpoint provided a valid state proof for block ${target}`,
    );
  } else if (provenValues.size > 1) {
    problems.push(`verified state proofs disagree for block ${target}`);
  } else {
    truth = [...provenValues][0]?.toString();
  }
  const text = (value: bigint | undefined) => value?.toString();
  if (truth !== undefined) {
    compare(
      "account balance",
      claims.map(({ balance }) => text(balance)),
      truth,
    );
    compare(
      "contract call result",
      claims.map(({ supply }) => text(supply)),
      truth,
    );
  }
  compare(
    "contract code",
    claims.map(({ code }) =>
      code === undefined
        ? undefined
        : isEvenHex(code)
          ? keccak256(code.toLowerCase() as Hex)
          : "none",
    ),
    expectedCodeHash,
  );
  compare(
    "transaction list",
    blocks.map((value) => value && digest(value.transactions)),
  );
  compare(
    "event logs",
    claims.map(({ logs }) =>
      logs === undefined ? undefined : digest(logsDigest(logs)),
    ),
  );
  if (transactions[0] !== undefined) {
    compare(
      "transaction receipt",
      claims.map(({ receipt }) =>
        receipt === undefined
          ? undefined
          : digest([
              pick(receipt, RECEIPT_FIELDS),
              isRecord(receipt) ? logsDigest(receipt.logs) : null,
            ]),
      ),
    );
  }
  return report((index) => blocks[index] !== undefined);
}
