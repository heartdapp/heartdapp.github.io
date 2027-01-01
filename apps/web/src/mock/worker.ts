import wasmUrl from "@heartdapp/mock-evm/zevm.wasm?url";
import { createPublicClient, custom, type Hash, RpcRequestError } from "viem";
import {
  BLOCK_SECONDS,
  BRIDGE,
  type BridgeMessage,
  bridgeAbis,
  messageIn,
} from "../lib/bridge";
import type { ChainId } from "../lib/transfer";
import { signBridge } from "./bridge";
import {
  type MockChain,
  type RpcRequest,
  type SavedChain,
  savedSource,
  startChain,
} from "./chain";
import { storeDay } from "./days";
import ethereumUrl from "./state/1.json?url";
import pulsechainUrl from "./state/369.json?url";

/*
 * Runs each of Demo's two chains in its own worker away from the page, so neither waits for the other.
 * It is also everyone else on them: it makes the blocks, and signs what crosses the bridge.
 */

export interface Question {
  id: number;
  chainId: ChainId;
  request: RpcRequest;
}
export interface Carry {
  type: "carry";
  from: ChainId;
  message: BridgeMessage;
}
export type ToWorker = Question | Carry;
export interface Answer {
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}
export type FromWorker = Answer | Carry;

const COPIES = { 1: ethereumUrl, 369: pulsechainUrl };
const DAY_SECONDS = 86_400;
const PENDING_TTL_BLOCKS = 64;
const CARRY_MAX_RETRIES = 5;
const CARRY_BASE_BACKOFF_MS = 1_000;
const CARRY_MAX_BACKOFF_MS = 30_000;

/** Compiles the WASM engine, falling back from streaming when the server omits application/wasm. */
export async function compileWasm(
  load: () => Promise<Response> = () => fetch(wasmUrl),
): Promise<WebAssembly.Module> {
  const response = await load();
  if (!response.ok) throw new Error(`The engine answered ${response.status}`);
  if (typeof WebAssembly.compileStreaming === "function") {
    try {
      const compiled = await WebAssembly.compileStreaming(response.clone());
      void response.body?.cancel();
      return compiled;
    } catch {
      // Fall back to arrayBuffer() when response lacks application/wasm MIME type.
    }
  }
  return WebAssembly.compile(await response.arrayBuffer());
}

let engine: Promise<WebAssembly.Module> | undefined;
function getEngine(): Promise<WebAssembly.Module> {
  engine ??= compileWasm().catch((error) => {
    engine = undefined;
    throw error;
  });
  return engine;
}

/** Reads the on-chain confirmation depth required before validators sign a bridge message. */
export async function readRequiredConfirmations(
  chain: MockChain,
  from: ChainId,
): Promise<number> {
  const required = await createPublicClient({
    transport: custom(chain, { retryCount: 0 }),
    cacheTime: 0,
  }).readContract({
    address: BRIDGE[from].messages,
    abi: from === 369 ? bridgeAbis.homeAmb : bridgeAbis.foreignAmb,
    functionName: "requiredBlockConfirmations",
  });
  return Number(required);
}

/** Serializes validator signing transactions on PulseChain so concurrent transfers never collide on nonces. */
export function createSignQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return function enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = tail.then(run, run);
    tail = next.catch(() => {});
    return next;
  };
}

/** Runs block production and pending-receipt tracking for a single mock chain. */
export function createBlockRunner({
  chainId,
  chain,
  startNumber,
  startTimestamp,
  onReceipt,
  onDayChange = () => storeDay(chain),
  pendingTtlBlocks = PENDING_TTL_BLOCKS,
}: {
  chainId: ChainId;
  chain: MockChain;
  startNumber: number;
  startTimestamp: number;
  onReceipt: (receipt: SavedChain["block"]) => void;
  onDayChange?: () => Promise<void>;
  pendingTtlBlocks?: number;
}) {
  const ask = (method: string, ...params: unknown[]) =>
    chain.request({ method, params });
  let number = startNumber;
  let timestamp = startTimestamp;
  /** Sent, and not in a block yet, mapped to remaining block TTL. */
  const pending = new Map<Hash, number>();
  /** Told when the next block is there. */
  let waiting: (() => void)[] = [];
  const nextBlock = () => new Promise<void>((tell) => waiting.push(tell));
  let mining = Promise.resolve();

  const mine = async () => {
    const sent = [...pending.keys()];
    const before = Math.floor(timestamp / DAY_SECONDS);
    const nextTimestamp = timestamp + BLOCK_SECONDS[chainId];
    await ask("evm_setNextBlockTimestamp", nextTimestamp);
    await ask("evm_mine");
    number += 1;
    timestamp = nextTimestamp;
    if (Math.floor(timestamp / DAY_SECONDS) > before) {
      try {
        await onDayChange();
      } catch (error) {
        console.error("Failed to store HEX day", chainId, error);
      }
    }
    for (const hash of sent) {
      const receipt = await ask("eth_getTransactionReceipt", hash);
      if (receipt) {
        pending.delete(hash);
        onReceipt(receipt as SavedChain["block"]);
      } else {
        const tx = await ask("eth_getTransactionByHash", hash);
        const left = (pending.get(hash) ?? 1) - 1;
        if (!tx || left <= 0) pending.delete(hash);
        else pending.set(hash, left);
      }
    }
    const told = waiting;
    waiting = [];
    for (const tell of told) tell();
  };

  const tick = () => {
    mining = mining.then(mine).catch((error) => {
      console.error("Mock block production error", chainId, error);
    });
    return mining;
  };

  return {
    chain,
    nextBlock,
    tick,
    head: () => number,
    pendingCount: () => pending.size,
    async request(request: RpcRequest) {
      const result = await chain.request(request);
      if (
        request.method === "eth_sendTransaction" ||
        request.method === "eth_sendRawTransaction"
      )
        pending.set(result as Hash, pendingTtlBlocks);
      return result;
    },
  };
}

const enqueueSign = createSignQueue();
const carried = new Set<string>();

/** One chain, with whatever makes its blocks. */
async function open(chainId: ChainId) {
  const [compiled, response] = await Promise.all([
    getEngine(),
    fetch(COPIES[chainId]),
  ]);
  if (!response.ok) throw new Error(`The copy answered ${response.status}`);
  const saved: SavedChain = await response.json();
  const chain = await startChain(chainId, savedSource(saved), compiled);
  try {
    await chain.request({ method: "evm_setAutomine", params: [false] });
  } catch (error) {
    chain.close();
    throw error;
  }

  /** Has the bridge carry over whatever a transaction sent across. */
  function follow(receipt: SavedChain["block"] | null) {
    const message = receipt && messageIn(chainId, receipt.logs as never);
    if (!message) return;
    const key = `${chainId}:${message.id}`;
    if (carried.has(key)) return;
    carried.add(key);
    void withRetry(() =>
      carry(chainId, message, Number(receipt.blockNumber)),
    ).catch((error) => {
      carried.delete(key);
      console.error("Bridge carry failed", chainId, message.id, error);
    });
  }

  const runner = createBlockRunner({
    chainId,
    chain,
    startNumber: Number(saved.block.number),
    startTimestamp: Number(saved.block.timestamp),
    onReceipt: follow,
  });

  for (const { receipt } of saved.sent) follow(receipt);
  // At the real chain's pace. Each block waits for any that is still being made.
  setInterval(() => {
    void runner.tick();
  }, BLOCK_SECONDS[chainId] * 1_000);
  return runner;
}

type Opened = Awaited<ReturnType<typeof open>>;
const opened: Partial<Record<ChainId, Promise<Opened>>> = {};
/** Starts a chain the first time it is needed. After a failure, the next question tries again. */
function chainOf(chainId: ChainId): Promise<Opened> {
  opened[chainId] ??= open(chainId).catch((error) => {
    opened[chainId] = undefined;
    throw error;
  });
  return opened[chainId];
}

/** Has PulseChain's validators sign a confirmed transfer, one per block. */
async function sign(from: ChainId, message: BridgeMessage) {
  const pulsechain = await chainOf(369);
  for (;;) {
    const hash = await enqueueSign(() =>
      signBridge(pulsechain.chain, from, { message }),
    );
    if (!hash) break;
    while (
      !(await pulsechain.chain.request({
        method: "eth_getTransactionReceipt",
        params: [hash],
      }))
    ) {
      await pulsechain.nextBlock();
    }
  }
}

/** What the bridge does with a transfer: it waits for blocks on top of it, and then a validator signs in each block. */
async function carry(from: ChainId, message: BridgeMessage, block: number) {
  const here = await chainOf(from);
  const confirmations = await readRequiredConfirmations(here.chain, from);
  while (here.head() - block < confirmations) await here.nextBlock();
  if (from === 369) {
    await sign(from, message);
    return;
  }
  const relay: Carry = { type: "carry", from, message };
  self.postMessage(relay);
}

async function withRetry(run: () => Promise<void>) {
  let attempt = 0;
  for (;;) {
    try {
      await run();
      return;
    } catch (error) {
      attempt += 1;
      if (attempt > CARRY_MAX_RETRIES) throw error;
      const delay = Math.min(
        CARRY_BASE_BACKOFF_MS * 2 ** (attempt - 1),
        CARRY_MAX_BACKOFF_MS,
      );
      await new Promise((done) => setTimeout(done, delay));
    }
  }
}

async function answer({ id, chainId, request }: Question): Promise<Answer> {
  try {
    const { request: ask } = await chainOf(chainId);
    return { id, result: await ask(request) };
  } catch (error) {
    if (error instanceof RpcRequestError) {
      const { code, details, data } = error;
      return { id, error: { code, message: details, data } };
    }
    return { id, error: { code: -32603, message: String(error) } };
  }
}

if (
  typeof self !== "undefined" &&
  typeof self.addEventListener === "function"
) {
  self.addEventListener("message", async ({ data }: MessageEvent<ToWorker>) => {
    if ("type" in data) {
      const key = `${data.from}:${data.message.id}`;
      if (carried.has(key)) return;
      carried.add(key);
      void withRetry(() => sign(data.from, data.message)).catch((error) => {
        carried.delete(key);
        console.error(
          "Bridge relay sign failed",
          data.from,
          data.message.id,
          error,
        );
      });
      return;
    }
    self.postMessage(await answer(data));
  });
}
