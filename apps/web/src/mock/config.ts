import {
  type Address,
  custom,
  decodeAbiParameters,
  encodeAbiParameters,
  getAddress,
  type Hex,
  SwitchChainError,
} from "viem";
import { type Config, createConfig, createConnector } from "wagmi";
import { mainnet } from "wagmi/chains";
import { pulsechain } from "../lib/gas";
import type { RpcRequest } from "./chain";

type ChainId = 1 | 369;
export type MockRequest = (request: RpcRequest) => Promise<unknown>;

/** Often enough to see a transaction in its block right away. */
const POLL_MS = 400;

const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const AGGREGATE3_SELECTOR = "0x82ad56cb";
/** 16 KiB of raw calldata (32,768 hex chars) per aggregate3 batch. */
const MAX_BATCH_HEX = 32_768;
/** Settle after 2 idle microtask turns (capped at 8 total) so Promise.all/.then chains coalesce with zero timers. */
const IDLE_MICROTASK_TICKS = 2;
const MAX_MICROTASK_TICKS = 8;
const HEX_BLOCK_TAG = /^0x[0-9a-f]+$/i;

const AGGREGATE3_INPUT = [
  {
    type: "tuple[]",
    components: [
      { name: "target", type: "address" },
      { name: "allowFailure", type: "bool" },
      { name: "callData", type: "bytes" },
    ],
  },
] as const;

const AGGREGATE3_OUTPUT = [
  {
    type: "tuple[]",
    components: [
      { name: "success", type: "bool" },
      { name: "returnData", type: "bytes" },
    ],
  },
] as const;

const READ_METHODS = new Set([
  "eth_call",
  "eth_getBlockByNumber",
  "eth_blockNumber",
  "eth_getBalance",
  "eth_getCode",
  "eth_getStorageAt",
  "eth_chainId",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
  "eth_estimateGas",
  "eth_getBlockByHash",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_getTransactionCount",
  "eth_getBlockTransactionCountByHash",
  "eth_getBlockTransactionCountByNumber",
  "eth_getBlockReceipts",
  "eth_getLogs",
  "eth_getProof",
  "net_version",
  "web3_clientVersion",
  "anvil_metadata",
  "anvil_nodeInfo",
  "evm_snapshot",
  "anvil_snapshot",
  "mock_sentTransactions",
]);

type ParsedCall =
  | {
      kind: "single";
      to: Address;
      data: Hex;
      key: string;
      blockKey: string;
      blockTag: string;
    }
  | {
      kind: "aggregate3";
      data: Hex;
      blockKey: string;
      blockTag: string;
    };

interface QueuedCaller {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

type QueuedRequest =
  | {
      kind: "single";
      to: Address;
      data: Hex;
      key: string;
      blockKey: string;
      blockTag: string;
      req: RpcRequest;
      caller: QueuedCaller;
    }
  | {
      kind: "aggregate3";
      data: Hex;
      blockKey: string;
      blockTag: string;
      req: RpcRequest;
      caller: QueuedCaller;
    };

interface Aggregate3Waiter {
  req: RpcRequest;
  caller: QueuedCaller;
  results: { success: boolean; returnData: Hex }[];
  remaining: number;
  failed: boolean;
}

interface UniqueSubcall {
  to: Address;
  data: Hex;
  singleReq?: RpcRequest;
  singleCallers: QueuedCaller[];
  aggSlots: { waiter: Aggregate3Waiter; index: number }[];
}

const isZeroHex = (value: unknown): boolean =>
  typeof value === "string" && /^0x0+$/.test(value);

function parseBlockTag(
  params: unknown[],
): { blockKey: string; blockTag: string } | undefined {
  if (params.length === 1) return { blockKey: "latest", blockTag: "latest" };
  if (params.length !== 2) return undefined;
  const raw = params[1];
  if (raw === undefined || raw === "latest") {
    return { blockKey: "latest", blockTag: "latest" };
  }
  if (typeof raw !== "string") return undefined;
  if (
    raw === "pending" ||
    raw === "earliest" ||
    raw === "safe" ||
    raw === "finalized"
  ) {
    return { blockKey: raw, blockTag: raw };
  }
  if (HEX_BLOCK_TAG.test(raw)) {
    const lower = raw.toLowerCase();
    return { blockKey: lower, blockTag: lower };
  }
  return undefined;
}

function parseEthCall(req: RpcRequest): ParsedCall | undefined {
  if (req.method !== "eth_call") return undefined;
  const { params } = req;
  if (!Array.isArray(params)) return undefined;
  const block = parseBlockTag(params);
  if (!block) return undefined;
  const call = params[0];
  if (!call || typeof call !== "object") return undefined;
  const obj = call as Record<string, unknown>;
  const { to } = obj;
  if (typeof to !== "string" || to.length !== 42 || !to.startsWith("0x"))
    return undefined;
  if (
    obj.data !== undefined &&
    obj.input !== undefined &&
    obj.data !== obj.input
  )
    return undefined;
  const data = obj.data ?? obj.input;
  if (typeof data !== "string" || !data.startsWith("0x")) return undefined;
  for (const prop in obj) {
    if (prop === "to" || prop === "data" || prop === "input") continue;
    const val = obj[prop];
    if (val === undefined) continue;
    if (prop === "value" && isZeroHex(val)) continue;
    return undefined;
  }
  const toLower = to.toLowerCase();
  if (toLower === MULTICALL3) {
    if (
      data.length >= 10 &&
      data.slice(0, 10).toLowerCase() === AGGREGATE3_SELECTOR
    ) {
      return {
        kind: "aggregate3",
        data: data as Hex,
        blockKey: block.blockKey,
        blockTag: block.blockTag,
      };
    }
    return undefined;
  }
  return {
    kind: "single",
    to: to as Address,
    data: data as Hex,
    key: `${toLower}:${data.toLowerCase()}`,
    blockKey: block.blockKey,
    blockTag: block.blockTag,
  };
}

function decodeAggregate3(
  raw: unknown,
  expectedLength: number,
): readonly { success: boolean; returnData: Hex }[] {
  if (typeof raw !== "string" || !raw.startsWith("0x")) {
    throw new Error("Unexpected Multicall3 response");
  }
  const [results] = decodeAbiParameters(AGGREGATE3_OUTPUT, raw as Hex);
  if (results.length !== expectedLength) {
    throw new Error(
      `Multicall3 returned ${results.length} results for ${expectedLength} calls`,
    );
  }
  return results;
}

/**
 * Coalesces plain `eth_call`s and concurrent `Multicall3.aggregate3` calls arriving in the same
 * microtask wave (grouped by block tag) into deduplicated `Multicall3.aggregate3` batches with
 * zero timer waits. Single-call waves pass straight through; failed plain subcalls re-run directly
 * so viem receives the exact `RpcRequestError` revert payload.
 */
export function withMicrotaskBatch(request: MockRequest): MockRequest {
  let queue: QueuedRequest[] = [];
  let scheduled = false;
  let flushEpoch = 0;

  const forwardDirect = (req: RpcRequest, callers: QueuedCaller[]) => {
    let pending: Promise<unknown>;
    try {
      pending = request(req);
    } catch (err) {
      for (const caller of callers) caller.reject(err);
      return;
    }
    pending.then(
      (res) => {
        for (const caller of callers) caller.resolve(res);
      },
      (err) => {
        for (const caller of callers) caller.reject(err);
      },
    );
  };

  const failChunk = (chunk: UniqueSubcall[]) => {
    for (const item of chunk) {
      if (item.singleReq && item.singleCallers.length > 0) {
        forwardDirect(item.singleReq, item.singleCallers);
      }
      for (const { waiter } of item.aggSlots) {
        if (waiter.failed) continue;
        waiter.failed = true;
        forwardDirect(waiter.req, [waiter.caller]);
      }
    }
  };

  const dispatchChunk = (chunk: UniqueSubcall[], blockTag: string) => {
    if (chunk.length === 1) {
      const only = chunk[0];
      if (only && only.aggSlots.length === 0 && only.singleReq) {
        forwardDirect(only.singleReq, only.singleCallers);
        return;
      }
    }
    const calls = chunk.map(({ to, data }) => ({
      target: to,
      allowFailure: true,
      callData: data,
    }));
    const encoded = (AGGREGATE3_SELECTOR +
      encodeAbiParameters(AGGREGATE3_INPUT, [calls]).slice(2)) as Hex;
    let batchPromise: Promise<unknown>;
    try {
      batchPromise = request({
        method: "eth_call",
        params: [{ to: MULTICALL3, data: encoded }, blockTag],
      });
    } catch {
      failChunk(chunk);
      return;
    }
    batchPromise.then(
      (raw) => {
        let results: readonly { success: boolean; returnData: Hex }[];
        try {
          results = decodeAggregate3(raw, chunk.length);
        } catch {
          failChunk(chunk);
          return;
        }
        for (let i = 0; i < chunk.length; i += 1) {
          const item = chunk[i];
          const result = results[i];
          if (!item || !result) continue;
          for (const { waiter, index } of item.aggSlots) {
            if (waiter.failed) continue;
            waiter.results[index] = result;
            waiter.remaining -= 1;
            if (waiter.remaining === 0) {
              waiter.caller.resolve(
                encodeAbiParameters(AGGREGATE3_OUTPUT, [waiter.results]),
              );
            }
          }
          if (item.singleCallers.length > 0) {
            if (result.success) {
              for (const caller of item.singleCallers)
                caller.resolve(result.returnData);
            } else if (item.singleReq) {
              // Re-run failed plain call directly so viem receives the exact RpcRequestError revert payload.
              forwardDirect(item.singleReq, item.singleCallers);
            }
          }
        }
      },
      () => failChunk(chunk),
    );
  };

  const flushGroup = (batch: QueuedRequest[], blockTag: string) => {
    // Fast path: single request passes straight through with zero Multicall3/ABI overhead.
    if (batch.length === 1) {
      const only = batch[0];
      if (only) forwardDirect(only.req, [only.caller]);
      return;
    }

    let aggCount = 0;
    for (let i = 0; i < batch.length; i += 1) {
      if (batch[i]?.kind === "aggregate3") aggCount += 1;
    }

    const unique: UniqueSubcall[] = [];
    const byKey = new Map<string, UniqueSubcall>();
    const directAfter: QueuedRequest[] = [];

    const addSubcall = (to: Address, data: Hex, key: string): UniqueSubcall => {
      let entry = byKey.get(key);
      if (!entry) {
        entry = { to, data, singleCallers: [], aggSlots: [] };
        byKey.set(key, entry);
        unique.push(entry);
      }
      return entry;
    };

    for (let i = 0; i < batch.length; i += 1) {
      const item = batch[i];
      if (!item) continue;
      if (item.kind === "single") {
        const entry = addSubcall(item.to, item.data, item.key);
        entry.singleReq ??= item.req;
        entry.singleCallers.push(item.caller);
        continue;
      }
      // A lone aggregate3 alongside plain calls has no cross-multicall duplicates to deduplicate;
      // forward it untouched after dispatching the plain batch so dependent read waves pipeline with it.
      if (aggCount === 1) {
        directAfter.push(item);
        continue;
      }
      // Coalesce concurrent aggregate3 calls only when all subcalls allow failure (standard viem multicall).
      let decoded: readonly {
        target: Address;
        allowFailure: boolean;
        callData: Hex;
      }[];
      try {
        [decoded] = decodeAbiParameters(
          AGGREGATE3_INPUT,
          `0x${item.data.slice(10)}` as Hex,
        );
      } catch {
        forwardDirect(item.req, [item.caller]);
        continue;
      }
      if (decoded.length === 0 || decoded.some((c) => !c.allowFailure)) {
        forwardDirect(item.req, [item.caller]);
        continue;
      }
      const waiter: Aggregate3Waiter = {
        req: item.req,
        caller: item.caller,
        results: new Array(decoded.length),
        remaining: decoded.length,
        failed: false,
      };
      for (let j = 0; j < decoded.length; j += 1) {
        const sub = decoded[j];
        if (!sub) continue;
        const key = `${sub.target.toLowerCase()}:${sub.callData.toLowerCase()}`;
        const entry = addSubcall(sub.target, sub.callData, key);
        entry.aggSlots.push({ waiter, index: j });
      }
    }

    let current: UniqueSubcall[] = [];
    let currentHex = 0;
    for (let i = 0; i < unique.length; i += 1) {
      const item = unique[i];
      if (!item) continue;
      const len = item.data.length - 2;
      if (current.length > 0 && currentHex + len > MAX_BATCH_HEX) {
        dispatchChunk(current, blockTag);
        current = [];
        currentHex = 0;
      }
      current.push(item);
      currentHex += len;
    }
    if (current.length > 0) dispatchChunk(current, blockTag);
    for (let i = 0; i < directAfter.length; i += 1) {
      const item = directAfter[i];
      if (item) forwardDirect(item.req, [item.caller]);
    }
  };

  const flush = () => {
    flushEpoch += 1;
    scheduled = false;
    if (queue.length === 0) return;
    const batch = queue;
    queue = [];

    if (batch.length === 1) {
      const only = batch[0];
      if (only) forwardDirect(only.req, [only.caller]);
      return;
    }

    const firstTag = batch[0]?.blockKey;
    let sameTag = true;
    for (let i = 1; i < batch.length; i += 1) {
      if (batch[i]?.blockKey !== firstTag) {
        sameTag = false;
        break;
      }
    }
    if (sameTag && firstTag !== undefined) {
      flushGroup(batch, batch[0]?.blockTag ?? "latest");
      return;
    }

    const groups = new Map<
      string,
      { blockTag: string; items: QueuedRequest[] }
    >();
    for (let i = 0; i < batch.length; i += 1) {
      const item = batch[i];
      if (!item) continue;
      let group = groups.get(item.blockKey);
      if (!group) {
        group = { blockTag: item.blockTag, items: [] };
        groups.set(item.blockKey, group);
      }
      group.items.push(item);
    }
    for (const { blockTag, items } of groups.values()) {
      flushGroup(items, blockTag);
    }
  };

  const scheduleFlush = () => {
    scheduled = true;
    const epoch = flushEpoch;
    let lastCount = queue.length;
    let idleTicks = 0;
    let totalTicks = 0;
    const step = () => {
      if (epoch !== flushEpoch) return;
      totalTicks += 1;
      if (queue.length > lastCount) {
        lastCount = queue.length;
        idleTicks = 0;
      } else {
        idleTicks += 1;
      }
      if (
        idleTicks >= IDLE_MICROTASK_TICKS ||
        totalTicks >= MAX_MICROTASK_TICKS
      ) {
        flush();
      } else {
        queueMicrotask(step);
      }
    };
    queueMicrotask(step);
  };

  return (req: RpcRequest): Promise<unknown> => {
    const parsed = parseEthCall(req);
    if (!parsed) {
      if (!READ_METHODS.has(req.method) && queue.length > 0) flush();
      return request(req);
    }
    return new Promise((resolve, reject) => {
      const caller: QueuedCaller = { resolve, reject };
      if (parsed.kind === "single") {
        queue.push({
          kind: "single",
          to: parsed.to,
          data: parsed.data,
          key: parsed.key,
          blockKey: parsed.blockKey,
          blockTag: parsed.blockTag,
          req,
          caller,
        });
      } else {
        queue.push({
          kind: "aggregate3",
          data: parsed.data,
          blockKey: parsed.blockKey,
          blockTag: parsed.blockTag,
          req,
          caller,
        });
      }
      if (!scheduled) scheduleFlush();
    });
  };
}

/** A wallet with one account, which approves whatever it is asked. The chains let it send without a key. */
const demoWallet = (
  account: Address,
  requests: Record<ChainId, MockRequest>,
  approve: () => Promise<void>,
) =>
  createConnector((config) => {
    let chainId: ChainId = mainnet.id;
    const resolveChainId = (requested?: number): ChainId => {
      if (requested === undefined) return chainId;
      if (requested === mainnet.id || requested === pulsechain.id)
        return requested;
      throw new SwitchChainError(new Error(`Unknown chain ${requested}`));
    };
    const ask = async (request: RpcRequest, on: ChainId) => {
      switch (request.method) {
        case "eth_accounts":
        case "eth_requestAccounts":
          return [account];
        case "eth_sendTransaction":
          await approve();
      }
      return requests[on](request);
    };
    return {
      id: "demo",
      name: "Demo",
      type: "demo",
      async connect(options) {
        chainId = resolveChainId(options?.chainId);
        const accounts = options?.withCapabilities
          ? [{ address: account, capabilities: {} }]
          : [account];
        // wagmi's type for the accounts depends on `withCapabilities`.
        return { accounts: accounts as never, chainId };
      },
      disconnect: async () => {},
      getAccounts: async () => [account],
      getChainId: async () => chainId,
      isAuthorized: async () => true,
      async getProvider(options) {
        const on =
          options?.chainId === undefined
            ? undefined
            : resolveChainId(options.chainId);
        return {
          request: (request: RpcRequest) => ask(request, on ?? chainId),
        };
      },
      async switchChain({ chainId: next }) {
        const chain = config.chains.find(({ id }) => id === next);
        if (!chain) throw new SwitchChainError(new Error("Unknown chain"));
        chainId = chain.id as ChainId;
        config.emitter.emit("change", { chainId });
        return chain;
      },
      onAccountsChanged() {},
      onChainChanged() {},
      onDisconnect() {},
    };
  });

const mockConfigs = new WeakSet<Config>();

/** Whether something runs on the mock chains. */
export const isMock = (config: Config) => mockConfigs.has(config);

/** The same setup as the real one in lib/wagmi.ts, with the mock chains as its servers and one demo wallet. */
export function createMockConfig(
  account: Address,
  requests: Record<ChainId, MockRequest>,
  approve: () => Promise<void> = async () => {},
): Config {
  const batched: Record<ChainId, MockRequest> = {
    [mainnet.id]: withMicrotaskBatch(requests[mainnet.id]),
    [pulsechain.id]: withMicrotaskBatch(requests[pulsechain.id]),
  };
  const to = (request: MockRequest) => custom({ request }, { retryCount: 0 });
  const config = createConfig({
    chains: [mainnet, pulsechain],
    // Disable viem's setTimeout(0) batch scheduler; withMicrotaskBatch coalesces in the same microtask turn.
    batch: { multicall: false },
    // The chains answer from this device, so what they say is never old.
    cacheTime: 0,
    pollingInterval: POLL_MS,
    transports: {
      [mainnet.id]: to(batched[mainnet.id]),
      [pulsechain.id]: to(batched[pulsechain.id]),
    },
    connectors: [demoWallet(getAddress(account), batched, approve)],
    multiInjectedProviderDiscovery: false,
    storage: null,
    ssr: true,
  }) as Config;
  mockConfigs.add(config);
  return config;
}
