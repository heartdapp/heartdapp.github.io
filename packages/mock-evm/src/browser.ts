import { fetchExchange, type UpstreamRequest } from "./browser-fetch.js";
import { type NodeConfigInput, nodeConfigJson } from "./node-config.js";

export {
  sha256Hex,
  verifyZevmWasmIntegrity,
  ZEVM_UPSTREAM_PACKAGE,
  ZEVM_UPSTREAM_VERSION,
  ZEVM_WASM_BYTE_LENGTH,
  ZEVM_WASM_SHA256,
} from "./integrity.js";

export type WasmSource = BufferSource | WebAssembly.Module;

/** Fork names accepted by `zevm_node_create`, case-insensitive. */
export type WasmHardfork =
  | "frontier"
  | "homestead"
  | "dao"
  | "tangerineWhistle"
  | "spuriousDragon"
  | "byzantium"
  | "constantinople"
  | "petersburg"
  | "istanbul"
  | "muirGlacier"
  | "berlin"
  | "london"
  | "arrowGlacier"
  | "grayGlacier"
  | "merge"
  | "paris"
  | "shanghai"
  | "cancun"
  | "prague"
  | "osaka"
  | "amsterdam"
  | "glamsterdam"
  | "bogota"
  | "hegota";

export interface WasmPostQuantumOptions {
  /**
   * The node's EIP-8141 capability flag, reported as
   * `postQuantum.enableEip8141` by `zevm_nodeInfo`. Defaults to on for `bogota` / `hegota`.
   */
  enableEip8141?: boolean;
  /** Opt-in post-quantum precompiles `0x0203` (NTT) and `0x0204` (LeanSphincs). Defaults to off. */
  enablePqPrecompiles?: boolean;
}

export interface WasmForkOptions {
  /** Upstream HTTP(S) JSON-RPC URL. Requests go through `fetch`. */
  url: string;
  /** Pinned upstream block. Defaults to `latest`. */
  blockNumber?: number | bigint;
}

export interface WasmBackendOptions {
  chainId?: number;
  /** Activates every fork through this one at genesis. Defaults to Cancun. */
  hardfork?: WasmHardfork;
  postQuantum?: WasmPostQuantumOptions;
  /** Fork upstream state lazily over `fetch`. `anvil_reset` can also enable forking later. */
  fork?: WasmForkOptions;
  /** Used for the wasm asset (when `wasm` is omitted) and upstream fork reads. Defaults to `globalThis.fetch`. */
  fetch?: typeof globalThis.fetch;
  wasm?: WasmSource;
}

export interface WasmBackend {
  /**
   * Runs one JSON-RPC request or batch. Returns synchronously unless the
   * request needs uncached upstream fork data or an earlier request is still
   * fetching; then it returns a promise. Requests run in call order.
   */
  rpc(json: string): string | null | Promise<string | null>;
  /** Releases WASM scratch buffers and destroys the underlying ZEVM node handle. Idempotent. */
  close(): void;
  /** Alias for `close()`. Releases WASM scratch buffers and destroys the node handle. Idempotent. */
  destroy(): void;
}

interface ZevmExports {
  readonly memory: WebAssembly.Memory;
  readonly _initialize: () => void;
  readonly zevm_alloc: (length: number) => number;
  readonly zevm_free: (ptr: number, length: number) => void;
  readonly zevm_node_create: (configPtr: number) => number;
  readonly zevm_node_destroy: (handle: number) => void;
  readonly zevm_node_rpc?: (
    handle: number,
    inputPtr: number,
    inputLen: number,
    outPtr: number,
    outLenPtr: number,
  ) => number;
  readonly zevm_node_begin?: (
    handle: number,
    inputPtr: number,
    inputLen: number,
  ) => number;
  readonly zevm_node_step?: (
    handle: number,
    outPtr: number,
    outLenPtr: number,
  ) => number;
  readonly zevm_node_respond?: (
    handle: number,
    status: number,
    headersPtr: number,
    headersLen: number,
    bodyPtr: number,
    bodyLen: number,
  ) => number;
  readonly zevm_node_free_response: (ptr: number, length: number) => void;
}

interface InvokeResult {
  status: number;
  value: string | null;
}

interface ReactorMemory {
  withBytes<T>(
    bytes: Uint8Array,
    callback: (ptr: number, length: number) => T,
  ): T;
  withInput<T>(json: string, callback: (ptr: number, length: number) => T): T;
  invoke(callback: (outPtr: number, outLenPtr: number) => number): InvokeResult;
  close(): void;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const defaultFetch: typeof globalThis.fetch = (...args) =>
  globalThis.fetch(...args);
const PENDING = 2;

function isWasmSource(value: unknown): value is WasmSource {
  return (
    value instanceof WebAssembly.Module ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value)
  );
}

function assertZevmExports(exports: WebAssembly.Exports): ZevmExports {
  const memory = exports.memory;
  if (!(memory instanceof WebAssembly.Memory)) {
    throw new Error("ZEVM WASM module is missing exported linear memory");
  }
  const required = [
    "_initialize",
    "zevm_alloc",
    "zevm_free",
    "zevm_node_create",
    "zevm_node_destroy",
    "zevm_node_free_response",
  ] as const;
  for (const name of required) {
    if (typeof exports[name] !== "function") {
      throw new Error(`ZEVM WASM module is missing required export "${name}"`);
    }
  }
  if (
    typeof exports.zevm_node_begin !== "function" &&
    typeof exports.zevm_node_rpc !== "function"
  ) {
    throw new Error("ZEVM WASM module is missing RPC execution exports");
  }
  return exports as unknown as ZevmExports;
}

async function instantiate(
  wasm: WasmSource | undefined,
  fetcher: typeof globalThis.fetch,
): Promise<ZevmExports> {
  let source = wasm;
  if (source === undefined) {
    const wasmUrl = new URL("../assets/zevm.wasm", import.meta.url);
    const response = await fetcher(wasmUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch ZEVM wasm (HTTP ${response.status})`);
    }
    source = await response.arrayBuffer();
  }

  let api: ZevmExports | undefined;
  const getMemory = (): DataView => {
    if (!api) throw new Error("ZEVM memory accessed before initialization");
    return new DataView(api.memory.buffer);
  };

  const wasi: WebAssembly.ModuleImports = {
    clock_time_get(id: number, _precision: bigint, out: number): number {
      if (id !== 0 && id !== 1) return 28; // EINVAL
      const ns =
        id === 0
          ? BigInt(Date.now()) * 1_000_000n
          : BigInt(Math.floor(performance.now() * 1e6));
      getMemory().setBigUint64(out >>> 0, ns, true);
      return 0;
    },
    // Browser/worker instances have no open files or preopened directories (EBADF = 8).
    fd_close: () => 8,
    fd_fdstat_get: () => 8,
    fd_filestat_get: () => 8,
    fd_pwrite: () => 8,
    fd_prestat_get: () => 8,
    fd_prestat_dir_name: () => 8,
    fd_read: () => 8,
    fd_seek: () => 8,
    path_open: () => 8,
    fd_write(fd: number, vec: number, count: number, out: number): number {
      if (fd !== 1 && fd !== 2) return 8;
      const view = getMemory();
      const base = vec >>> 0;
      const n = count >>> 0;
      let total = 0;
      for (let i = 0; i < n; i += 1) {
        total += view.getUint32(base + i * 8 + 4, true);
      }
      view.setUint32(out >>> 0, total >>> 0, true);
      return 0;
    },
    proc_exit(status: number): never {
      throw new Error(`ZEVM exited with status ${status}`);
    },
  };

  const module =
    source instanceof WebAssembly.Module
      ? source
      : await WebAssembly.compile(source);
  const instance = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: wasi,
    env: {
      js_opcode_callback: () => 0,
      js_precompile_callback: () => 0,
    },
  });
  api = assertZevmExports(instance.exports);
  api._initialize();
  return api;
}

function reactorMemory(initialApi: ZevmExports): ReactorMemory {
  let api: ZevmExports | undefined = initialApi;
  const getApi = (): ZevmExports => {
    if (!api) throw new Error("ZEVM backend is closed");
    return api;
  };
  const getMemory = (): DataView => new DataView(getApi().memory.buffer);

  function alloc(length: number): number {
    if (!Number.isSafeInteger(length) || length <= 0 || length > 0x7fffffff) {
      throw new RangeError("Invalid ZEVM allocation length");
    }
    const ptr = getApi().zevm_alloc(length);
    if (!ptr) throw new Error("ZEVM allocation failed");
    return ptr >>> 0;
  }

  let scratchPtr = 0;
  let scratchCap = 0;
  function ensureScratch(minBytes: number): void {
    if (scratchPtr && minBytes <= scratchCap) return;
    const nextCap = Math.max(4096, minBytes);
    const nextPtr = alloc(nextCap);
    if (scratchPtr) getApi().zevm_free(scratchPtr, scratchCap);
    scratchPtr = nextPtr;
    scratchCap = nextCap;
  }

  function withBytes<T>(
    bytes: Uint8Array,
    callback: (ptr: number, length: number) => T,
  ): T {
    if (bytes.length === 0) return callback(0, 0);
    const ptr = alloc(bytes.length);
    try {
      new Uint8Array(getApi().memory.buffer, ptr, bytes.length).set(bytes);
      return callback(ptr, bytes.length);
    } finally {
      getApi().zevm_free(ptr, bytes.length);
    }
  }

  function withInput<T>(
    json: string,
    callback: (ptr: number, length: number) => T,
  ): T {
    // The first two aligned u32s hold the output pointer and length.
    const maxInputBytes = json.length * 3;
    ensureScratch(8 + maxInputBytes);
    const input = scratchPtr + 8;
    const { written } = encoder.encodeInto(
      json,
      new Uint8Array(getApi().memory.buffer, input, maxInputBytes),
    );
    return callback(input, written);
  }

  function invoke(
    callback: (outPtr: number, outLenPtr: number) => number,
  ): InvokeResult {
    ensureScratch(8);
    getMemory().setBigUint64(scratchPtr, 0n, true);
    const status = callback(scratchPtr, scratchPtr + 4);
    const view = getMemory();
    const ptr = view.getUint32(scratchPtr, true);
    const length = view.getUint32(scratchPtr + 4, true);
    if (!ptr) return { status, value: length === 0 ? null : "" };
    try {
      if (length === 0) return { status, value: "" };
      return {
        status,
        value: decoder.decode(
          new Uint8Array(getApi().memory.buffer, ptr, length),
        ),
      };
    } finally {
      getApi().zevm_node_free_response(ptr, length);
    }
  }

  function close(): void {
    const currentApi = api;
    const ptr = scratchPtr;
    const cap = scratchCap;
    scratchPtr = 0;
    scratchCap = 0;
    api = undefined;
    if (ptr && currentApi) currentApi.zevm_free(ptr, cap);
  }

  return { withBytes, withInput, invoke, close };
}

function requireSuccess(
  result: InvokeResult,
  operation: string,
): string | null {
  if (result.status !== 0) {
    throw new Error(
      `ZEVM ${operation} failed: ${result.value ?? `status ${result.status}`}`,
    );
  }
  return result.value;
}

/** Answers each pending upstream request with `fetchExchange` until the reactor finishes. */
async function drainSteps(
  getApi: () => ZevmExports,
  memory: ReactorMemory,
  handle: () => number,
  fetcher: typeof globalThis.fetch,
  signal: AbortSignal,
  descriptor: string | null,
  label: string,
): Promise<string | null> {
  let value = descriptor;
  while (true) {
    if (value === null) {
      throw new Error(`ZEVM ${label} returned an empty upstream descriptor`);
    }
    const request = JSON.parse(value) as UpstreamRequest;
    const response = await fetchExchange(fetcher, request, signal);
    signal.throwIfAborted();
    const api = getApi();
    const respond = api.zevm_node_respond;
    const stepFn = api.zevm_node_step;
    if (!respond || !stepFn) {
      throw new Error("ZEVM WASM lacks the stepped RPC ABI");
    }
    const headers = encoder.encode(JSON.stringify(response.headers));
    const accepted = memory.withBytes(headers, (hp, hl) =>
      memory.withBytes(response.body, (bp, bl) =>
        respond(handle(), response.status, hp, hl, bp, bl),
      ),
    );
    requireSuccess(
      { status: accepted, value: null },
      "upstream response transfer",
    );
    const step = memory.invoke((out, size) => stepFn(handle(), out, size));
    if (step.status !== PENDING) return requireSuccess(step, label);
    value = step.value;
  }
}

/** Creates an isolated ZEVM WebAssembly EVM backend. */
export function createWasmBackend(
  options?: WasmBackendOptions,
): Promise<WasmBackend>;
/** Creates an isolated ZEVM WebAssembly EVM backend from an explicit WASM source. */
export function createWasmBackend(
  source: WasmSource,
  options?: WasmBackendOptions,
): Promise<WasmBackend>;
export async function createWasmBackend(
  sourceOrOptions?: WasmSource | WasmBackendOptions,
  maybeOptions?: WasmBackendOptions,
): Promise<WasmBackend> {
  const options: WasmBackendOptions = isWasmSource(sourceOrOptions)
    ? { ...maybeOptions, wasm: sourceOrOptions }
    : sourceOrOptions === undefined
      ? {}
      : sourceOrOptions;

  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw new TypeError("node options must be an object");
  }

  const { fetch: fetcher = defaultFetch, wasm } = options;
  if (typeof fetcher !== "function") {
    throw new TypeError("fetch must be a function");
  }

  const config = encoder.encode(
    `${nodeConfigJson(options as NodeConfigInput)}\0`,
  );
  let api: ZevmExports | undefined = await instantiate(wasm, fetcher);
  const memory = reactorMemory(api);
  let handle = memory.withBytes(
    config,
    (ptr) => (api as ZevmExports).zevm_node_create(ptr) >>> 0,
  );
  if (!handle) {
    memory.close();
    api = undefined;
    throw new Error("ZEVM initialization failed");
  }

  const stepped = typeof api.zevm_node_begin === "function";
  const lifecycle = new AbortController();

  const currentHandle = (): number => {
    if (!handle) throw new Error("ZEVM backend is closed");
    return handle;
  };
  const currentApi = (): ZevmExports => {
    if (!api) throw new Error("ZEVM backend is closed");
    return api;
  };

  let inflight = 0;
  let tail: Promise<unknown> = Promise.resolve();

  // Runs requests in call order once any request is waiting on upstream fetches.
  function schedule(
    task: () => string | null | Promise<string | null>,
  ): Promise<string | null> {
    inflight += 1;
    const run = tail.then(task).finally(() => {
      inflight -= 1;
    });
    tail = run.catch(() => undefined);
    return run;
  }

  // Returns the response, or the descriptor of the first upstream fetch.
  function start(json: string): InvokeResult {
    lifecycle.signal.throwIfAborted();
    const activeApi = currentApi();
    if (!stepped) {
      const rpcFn = activeApi.zevm_node_rpc;
      if (!rpcFn) throw new Error("ZEVM WASM lacks the synchronous RPC ABI");
      return memory.withInput(json, (ptr, length) =>
        memory.invoke((out, size) =>
          rpcFn(currentHandle(), ptr, length, out, size),
        ),
      );
    }
    const beginFn = activeApi.zevm_node_begin;
    const stepFn = activeApi.zevm_node_step;
    if (!beginFn || !stepFn) {
      throw new Error("ZEVM WASM lacks the stepped RPC ABI");
    }
    const begun = memory.withInput(json, (ptr, length) =>
      beginFn(currentHandle(), ptr, length),
    );
    requireSuccess({ status: begun, value: null }, "RPC start");
    return memory.invoke((out, size) => stepFn(currentHandle(), out, size));
  }

  function finish(step: InvokeResult): string | null | Promise<string | null> {
    if (step.status !== PENDING) return requireSuccess(step, "RPC");
    return drainSteps(
      currentApi,
      memory,
      currentHandle,
      fetcher,
      lifecycle.signal,
      step.value,
      "RPC",
    );
  }

  function close(): void {
    if (!handle) return;
    const node = handle;
    const instanceApi = api;
    handle = 0;
    api = undefined;
    lifecycle.abort(new Error("ZEVM backend is closed"));
    try {
      memory.close();
    } finally {
      instanceApi?.zevm_node_destroy(node);
    }
  }

  return {
    rpc(json: string): string | null | Promise<string | null> {
      currentHandle();
      if (typeof json !== "string") {
        throw new TypeError("rpc expects a JSON string");
      }
      if (inflight > 0) return schedule(() => finish(start(json)));
      const step = start(json);
      if (step.status !== PENDING) return requireSuccess(step, "RPC");
      return schedule(() => finish(step));
    },
    close,
    destroy: close,
  };
}
