export const DEFAULT_CHAIN_ID = 31337;

export interface NodeConfigInput {
  chainId?: number;
  chain_id?: number;
  hardfork?: string;
  postQuantum?: {
    enableEip8141?: boolean;
    enablePqPrecompiles?: boolean;
  };
  fork?: {
    url: string;
    blockNumber?: number | bigint;
  };
  fetch?: unknown;
  wasm?: unknown;
  [key: string]: unknown;
}

function parseBlockNumber(value: number | bigint): number {
  const num = typeof value === "bigint" ? Number(value) : value;
  if (
    !Number.isSafeInteger(num) ||
    num < 0 ||
    (typeof value === "bigint" && BigInt(num) !== value)
  ) {
    throw new RangeError(
      "fork.blockNumber must be a non-negative safe integer",
    );
  }
  return num;
}

/**
 * Maps camelCase backend options to the `zevm_node_create` config JSON.
 * Snake_case passthrough keys are preserved; unknown keys are rejected by ZEVM itself.
 */
export function nodeConfigJson(options: NodeConfigInput = {}): string {
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw new TypeError("node options must be an object");
  }
  const {
    chainId,
    hardfork,
    postQuantum,
    fork,
    fetch: _fetch,
    wasm: _wasm,
    ...rest
  } = options;
  const config: Record<string, unknown> = Object.assign(
    Object.create(null) as Record<string, unknown>,
    rest,
  );
  if (
    chainId !== undefined &&
    rest.chain_id !== undefined &&
    chainId !== rest.chain_id
  ) {
    throw new RangeError("chainId and chain_id disagree");
  }
  const resolvedChainId = chainId ?? rest.chain_id ?? DEFAULT_CHAIN_ID;
  if (
    typeof resolvedChainId !== "number" ||
    !Number.isSafeInteger(resolvedChainId) ||
    resolvedChainId < 1
  ) {
    throw new RangeError("chainId must be a positive safe integer");
  }
  config.chain_id = resolvedChainId;

  if (hardfork !== undefined) {
    if (typeof hardfork !== "string" || hardfork.length === 0) {
      throw new TypeError("hardfork must be a fork name");
    }
    config.hardfork = hardfork;
  }

  if (postQuantum !== undefined) {
    if (
      postQuantum === null ||
      typeof postQuantum !== "object" ||
      Array.isArray(postQuantum)
    ) {
      throw new TypeError("postQuantum must be an object");
    }
    const pqPairs: readonly [keyof typeof postQuantum, string][] = [
      ["enableEip8141", "enable_eip8141"],
      ["enablePqPrecompiles", "enable_pq_precompiles"],
    ];
    for (const [key, field] of pqPairs) {
      const value = postQuantum[key];
      if (value === undefined) continue;
      if (typeof value !== "boolean") {
        throw new TypeError(`postQuantum.${key} must be a boolean`);
      }
      config[field] = value;
    }
  }

  if (fork !== undefined) {
    if (fork === null || typeof fork !== "object" || Array.isArray(fork)) {
      throw new TypeError("fork must be an object");
    }
    const url = new URL(fork.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new TypeError("fork.url must be an HTTP(S) URL");
    }
    config.fork_url = url.href;
    if (fork.blockNumber !== undefined) {
      config.fork_block_number = parseBlockNumber(fork.blockNumber);
    }
  }

  return JSON.stringify(config);
}
