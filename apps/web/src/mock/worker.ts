import wasmUrl from "@evmts/zevm/zevm.wasm?url";
import { type Hash, RpcRequestError } from "viem";
import {
  BLOCK_SECONDS,
  type BridgeMessage,
  CONFIRMATIONS,
  messageIn,
} from "../lib/bridge";
import type { ChainId } from "../lib/transfer";
import { signBridge } from "./bridge";
import {
  type RpcRequest,
  type SavedChain,
  savedSource,
  startChain,
} from "./chain";
import { storeDay } from "./days";
import ethereumUrl from "./state/1.json?url";
import pulsechainUrl from "./state/369.json?url";

/*
 * Runs Demo's two chains away from the page, so neither waits for the other. It is also everyone else on them:
 * it makes the blocks, and signs what crosses the bridge.
 */

export interface Question {
  id: number;
  chainId: ChainId;
  request: RpcRequest;
}
export interface Answer {
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const COPIES = { 1: ethereumUrl, 369: pulsechainUrl };
const DAY_SECONDS = 86_400;

/** One chain, with whatever makes its blocks. */
async function open(chainId: ChainId) {
  engine ??= WebAssembly.compileStreaming(fetch(wasmUrl));
  const response = await fetch(COPIES[chainId]);
  if (!response.ok) throw new Error(`The copy answered ${response.status}`);
  const saved: SavedChain = await response.json();
  const chain = await startChain(chainId, savedSource(saved), await engine);
  const ask = (method: string, ...params: unknown[]) =>
    chain.request({ method, params });
  await ask("evm_setAutomine", false);

  let { number, timestamp } = {
    number: Number(saved.block.number),
    timestamp: Number(saved.block.timestamp),
  };
  /** Sent, and not in a block yet. */
  let pending: Hash[] = [];
  /** Told when the next block is there. */
  let waiting: (() => void)[] = [];
  const nextBlock = () => new Promise<void>((tell) => waiting.push(tell));

  const mine = async () => {
    const sent = pending;
    pending = [];
    const before = Math.floor(timestamp / DAY_SECONDS);
    number += 1;
    timestamp += BLOCK_SECONDS[chainId];
    await ask("evm_setNextBlockTimestamp", timestamp);
    await ask("evm_mine");
    if (Math.floor(timestamp / DAY_SECONDS) > before) await storeDay(chain);
    for (const hash of sent) {
      const receipt = await ask("eth_getTransactionReceipt", hash);
      follow(receipt as SavedChain["block"] | null);
    }
    const told = waiting;
    waiting = [];
    for (const tell of told) tell();
  };
  /** Has the bridge carry over whatever a transaction sent across. */
  function follow(receipt: SavedChain["block"] | null) {
    const message = receipt && messageIn(chainId, receipt.logs as never);
    if (message) carry(chainId, message, Number(receipt.blockNumber));
  }

  for (const { receipt } of saved.sent) follow(receipt);
  // At the real chain's pace. Each block waits for any that is still being made.
  let mining = Promise.resolve();
  setInterval(() => {
    mining = mining.then(mine);
  }, BLOCK_SECONDS[chainId] * 1_000);
  return {
    chain,
    nextBlock,
    head: () => number,
    async request(request: RpcRequest) {
      const result = await chain.request(request);
      if (request.method === "eth_sendTransaction")
        pending.push(result as Hash);
      return result;
    },
  };
}

type Opened = Awaited<ReturnType<typeof open>>;
let engine: Promise<WebAssembly.Module> | undefined;
const opened: Partial<Record<ChainId, Promise<Opened>>> = {};
/** Starts a chain the first time it is needed. After a failure, the next question tries again. */
function chainOf(chainId: ChainId): Promise<Opened> {
  opened[chainId] ??= open(chainId).catch((error) => {
    opened[chainId] = undefined;
    engine = undefined;
    throw error;
  });
  return opened[chainId];
}

/** What the bridge does with a transfer: it waits for blocks on top of it, and then a validator signs in each block. */
async function carry(from: ChainId, message: BridgeMessage, block: number) {
  const [here, pulsechain] = await Promise.all([chainOf(from), chainOf(369)]);
  while (here.head() - block < CONFIRMATIONS) await here.nextBlock();
  while (await signBridge(pulsechain.chain, from, { message }))
    await pulsechain.nextBlock();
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

self.addEventListener("message", async ({ data }: MessageEvent<Question>) => {
  self.postMessage(await answer(data));
});
