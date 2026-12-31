import { connect } from "@wagmi/core";
import { RpcRequestError } from "viem";
import type { Config } from "wagmi";
import { DEMO_ACCOUNT } from "../lib/demo";
import { createQueryClient } from "../lib/query-client";
import type { ChainId } from "../lib/transfer";
import { createMockConfig, type MockRequest } from "./config";
import type { Answer, Question } from "./worker";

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

/** The mock chains as a network of their own, with the demo wallet connected. */
export function createMockNetwork(): MockNetwork {
  let worker: Worker | undefined;
  let lastId = 0;
  let closed = false;
  let failures = 0;
  let nextRetryAt = 0;
  const waiting = new Map<number, (answer: Answer) => void>();

  const rejectAll = (message: string) => {
    for (const [id, tell] of waiting)
      tell({ id, error: { code: -32603, message } });
    waiting.clear();
  };

  const recordFailure = () => {
    failures += 1;
    const delay = Math.min(
      BASE_BACKOFF_MS * 2 ** (failures - 1),
      MAX_BACKOFF_MS,
    );
    nextRetryAt = Date.now() + delay;
  };

  function startWorker() {
    let started: Worker;
    try {
      started = new Worker(new URL("./worker.ts", import.meta.url), {
        type: "module",
      });
    } catch (error) {
      recordFailure();
      throw error;
    }
    started.onmessage = ({ data }: MessageEvent<Answer>) => {
      failures = 0;
      nextRetryAt = 0;
      waiting.get(data.id)?.(data);
      waiting.delete(data.id);
    };
    started.onmessageerror = () => {
      rejectAll("Mock chain message could not be read");
    };
    // It couldn't be loaded or crashed. Terminate it and back off before respawning.
    started.onerror = () => {
      if (worker === started) worker = undefined;
      started.terminate();
      recordFailure();
      rejectAll("No mock chains");
    };
    return started;
  }

  /** Asks one of the mock chains, which start with the first question. */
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
      if (!worker) {
        if (failures >= MAX_RESPAWNS || Date.now() < nextRetryAt) {
          throw new RpcRequestError({
            body: { ...request },
            error: { code: -32603, message: "No mock chains" },
            url: "",
          });
        }
        worker = startWorker();
      }
      lastId += 1;
      const question: Question = { id: lastId, chainId, request };
      const answered = new Promise<Answer>((tell) => {
        waiting.set(question.id, tell);
      });
      try {
        worker.postMessage(question);
      } catch (error) {
        waiting.delete(question.id);
        throw error;
      }
      const { result, error } = await answered;
      if (error)
        throw new RpcRequestError({ body: { ...request }, error, url: "" });
      return result;
    };

  const close = () => {
    closed = true;
    worker?.terminate();
    worker = undefined;
    rejectAll("Mock chains closed");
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
