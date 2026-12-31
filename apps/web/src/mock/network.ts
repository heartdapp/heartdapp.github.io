import { connect } from "@wagmi/core";
import { RpcRequestError } from "viem";
import { DEMO_ACCOUNT } from "../lib/demo";
import { createQueryClient } from "../lib/query-client";
import type { ChainId } from "../lib/transfer";
import { createMockConfig, type MockRequest } from "./config";
import type { Answer, Question } from "./worker";

/** About as long as it takes to read a request and approve it. */
const APPROVAL_MS = 900;

let worker: Worker | undefined;
let lastId = 0;
const waiting = new Map<number, (answer: Answer) => void>();

function startWorker() {
  const started = new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
  });
  started.onmessage = ({ data }: MessageEvent<Answer>) => {
    waiting.get(data.id)?.(data);
    waiting.delete(data.id);
  };
  // It couldn't be loaded. The next question starts another.
  started.onerror = () => {
    worker = undefined;
    for (const [id, tell] of waiting)
      tell({ id, error: { code: -32603, message: "No mock chains" } });
    waiting.clear();
  };
  return started;
}

/** Asks one of the mock chains, which start with the first question. */
const askChain =
  (chainId: ChainId): MockRequest =>
  async (request) => {
    worker ??= startWorker();
    lastId += 1;
    const question: Question = { id: lastId, chainId, request };
    const answered = new Promise<Answer>((tell) => {
      waiting.set(question.id, tell);
    });
    worker.postMessage(question);
    const { result, error } = await answered;
    if (error)
      throw new RpcRequestError({ body: { ...request }, error, url: "" });
    return result;
  };

/** The mock chains as a network of their own, with the demo wallet connected. */
export function createMockNetwork() {
  const config = createMockConfig(
    DEMO_ACCOUNT,
    { 1: askChain(1), 369: askChain(369) },
    () => new Promise((done) => setTimeout(done, APPROVAL_MS)),
  );
  const [connector] = config.connectors;
  if (connector) void connect(config, { connector });
  return { config, queryClient: createQueryClient() };
}
