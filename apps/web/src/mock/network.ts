import { connect } from "@wagmi/core";
import { RpcRequestError } from "viem";
import type { Config } from "wagmi";
import { DEMO_ACCOUNT } from "../lib/demo";
import { createQueryClient } from "../lib/query-client";
import type { ChainId } from "../lib/transfer";
import { createMockConfig, type MockRequest } from "./config";
import type { Answer, FromWorker, Question } from "./worker";

/** About as long as it takes to read a request and approve it. */
const APPROVAL_MS = 900;
const MAX_RESPAWNS = 4;
const BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

export interface MockNetwork {
  config: Config;
  queryClient: ReturnType<typeof createQueryClient>;
  close(): void;
}

interface ChainWorkerSlot {
  worker?: Worker;
  failures: number;
  nextRetryAt: number;
  waiting: Map<number, (answer: Answer) => void>;
}

/** The mock chains as a network of their own, with the demo wallet connected. */
export function createMockNetwork(): MockNetwork {
  const slots: Record<ChainId, ChainWorkerSlot> = {
    1: { failures: 0, nextRetryAt: 0, waiting: new Map() },
    369: { failures: 0, nextRetryAt: 0, waiting: new Map() },
  };
  let lastId = 0;
  let closed = false;

  const rejectSlot = (slot: ChainWorkerSlot, message: string) => {
    for (const [id, tell] of slot.waiting)
      tell({ id, error: { code: -32603, message } });
    slot.waiting.clear();
  };

  const recordFailure = (slot: ChainWorkerSlot) => {
    slot.failures += 1;
    const delay = Math.min(
      BASE_BACKOFF_MS * 2 ** (slot.failures - 1),
      MAX_BACKOFF_MS,
    );
    slot.nextRetryAt = Date.now() + delay;
  };

  function startWorker(chainId: ChainId) {
    const slot = slots[chainId];
    let started: Worker;
    try {
      started = new Worker(new URL("./worker.ts", import.meta.url), {
        type: "module",
      });
    } catch (error) {
      recordFailure(slot);
      throw error;
    }
    started.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if ("type" in data) {
        if (closed) return;
        try {
          const target = ensureWorker(369);
          target?.postMessage(data);
        } catch (error) {
          console.error("Failed to relay bridge carry", error);
        }
        return;
      }
      slot.failures = 0;
      slot.nextRetryAt = 0;
      slot.waiting.get(data.id)?.(data);
      slot.waiting.delete(data.id);
    };
    started.onmessageerror = () => {
      rejectSlot(slot, "Mock chain message could not be read");
    };
    // It couldn't be loaded or crashed. Terminate it and back off before respawning.
    started.onerror = () => {
      if (slot.worker === started) slot.worker = undefined;
      started.terminate();
      recordFailure(slot);
      rejectSlot(slot, "No mock chains");
    };
    return started;
  }

  function ensureWorker(chainId: ChainId): Worker | undefined {
    const slot = slots[chainId];
    if (slot.worker) return slot.worker;
    if (slot.failures >= MAX_RESPAWNS || Date.now() < slot.nextRetryAt)
      return undefined;
    slot.worker = startWorker(chainId);
    return slot.worker;
  }

  /** Asks one of the mock chains, which start lazily on the first question for that chain. */
  const askChain =
    (chainId: ChainId): MockRequest =>
    async (request) => {
      if (closed) {
        throw new RpcRequestError({
          body: { ...request },
          error: { code: -32603, message: "Mock chains closed" },
          url: "",
        });
      }
      const worker = ensureWorker(chainId);
      if (!worker) {
        throw new RpcRequestError({
          body: { ...request },
          error: { code: -32603, message: "No mock chains" },
          url: "",
        });
      }
      const slot = slots[chainId];
      lastId += 1;
      const question: Question = { id: lastId, chainId, request };
      const answered = new Promise<Answer>((tell) => {
        slot.waiting.set(question.id, tell);
      });
      try {
        worker.postMessage(question);
      } catch (error) {
        slot.waiting.delete(question.id);
        throw error;
      }
      const { result, error } = await answered;
      if (error)
        throw new RpcRequestError({ body: { ...request }, error, url: "" });
      return result;
    };

  const close = () => {
    closed = true;
    for (const slot of [slots[1], slots[369]]) {
      slot.worker?.terminate();
      slot.worker = undefined;
      rejectSlot(slot, "Mock chains closed");
    }
  };

  const config = createMockConfig(
    DEMO_ACCOUNT,
    { 1: askChain(1), 369: askChain(369) },
    () => new Promise((done) => setTimeout(done, APPROVAL_MS)),
  );
  const [connector] = config.connectors;
  if (connector) void connect(config, { connector });
  return { config, queryClient: createQueryClient(), close };
}
