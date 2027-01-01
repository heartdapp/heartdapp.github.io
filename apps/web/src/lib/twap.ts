import {
  type Config,
  estimateFeesPerGas,
  getBalance,
  getBlock,
  multicall,
  readContract,
  simulateContract,
} from "@wagmi/core";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  type Hash,
  type Hex,
  parseAbi,
  zeroAddress,
} from "viem";
import { isMock } from "../mock/config";
import { DEMO_TWAP_ADDRESS } from "../mock/twap-bytecode";
import { type AllowStep, allow } from "./allowance";
import { BLOCK_SECONDS } from "./bridge";
import { PULSECHAIN_ID, pulsechainGasFor } from "./gas";
import { portfolioChains } from "./snapshot";
import {
  encodePath,
  minimumOf,
  readSwapQuote,
  type SwapHop,
  type SwapQuote,
  TOO_MUCH,
} from "./swap";
import type { ChainId, TokenBalance } from "./transfer";
import { tokensOn } from "./valuation";
import {
  checkActiveAccount,
  createKeeperKey,
  sendKeeperTransaction,
  switchTo,
  writeContract,
} from "./wallet";

/** Configurable interval presets between TWAP chunks (in seconds): 0 (every block), 1m, 5m, 15m, 1h. */
export const TWAP_INTERVAL_PRESETS = [0, 60, 300, 900, 3600] as const;
export type TwapInterval = (typeof TWAP_INTERVAL_PRESETS)[number];
export const DEFAULT_TWAP_INTERVAL: TwapInterval = 300;

/** Matches `TwapSwap.MAX_CHUNKS` in `contracts/twap/src/TwapSwap.sol`. */
export const TWAP_MAX_CHUNKS = 500;

/**
 * Hard on-chain catastrophe floor ratio (50% of initial chunk quote) enforced inside `TwapSwap`.
 * Live execution still uses the user's tight `slippage` setting (e.g. 0.5%) against the live quote;
 * this floor guarantees a compromised browser keeper key can never force a catastrophic fill.
 */
const ONCHAIN_FLOOR_BPS = 5_000n;
const BPS = 10_000n;

/** Estimated gas per chunk execution + final keeper gas sweep. */
const GAS_PER_CHUNK = 450_000n;
const SWEEP_GAS = 21_000n;

function minBigInt(a: bigint, b: bigint): bigint {
  if (a < b) return a;
  return b;
}

function maxBigInt(a: bigint, b: bigint): bigint {
  if (a > b) return a;
  return b;
}

/**
 * Deployed mainnet addresses for `contracts/twap/src/TwapSwap.sol`.
 * Populated per chain once deployed and verified on PulseScan / Etherscan / Sourcify.
 */
export const LIVE_TWAP_ADDRESS: Partial<Record<ChainId, Address>> = {};

/** Returns the active `TwapSwap` contract address for `chainId`, or `undefined` if not yet deployed on Live. */
export function twapAddressFor(
  config: Config,
  chainId: ChainId,
): Address | undefined {
  if (isMock(config)) return DEMO_TWAP_ADDRESS;
  return LIVE_TWAP_ADDRESS[chainId];
}

export const twapAbi = parseAbi([
  "struct HopRun { uint8 kind; address[] path; bytes v3Path; }",
  "struct Order { address owner; address keeper; address tokenIn; address tokenOut; uint256 totalAmount; uint256 remaining; uint256 chunkSize; uint256 minOutPerChunk; uint256 totalReceived; uint64 createdAt; uint64 lastExecutedAt; uint64 lastExecutedBlock; uint32 minInterval; uint32 totalChunks; uint32 filledChunks; bool active; }",
  "function createOrder(address tokenIn, address tokenOut, uint256 totalAmount, uint256 chunkSize, uint32 minInterval, uint256 minOutPerChunk, address keeper) payable returns (uint256 orderId)",
  "function executeChunk(uint256 orderId, address router, HopRun[] runs, uint256 minOut) returns (uint256 received)",
  "function cancelOrder(uint256 orderId)",
  "function setKeeper(uint256 orderId, address newKeeper) payable",
  "function getOrder(uint256 orderId) view returns (Order)",
  "function getOwnerOrders(address owner) view returns (uint256[])",
  "event OrderCreated(uint256 indexed orderId, address indexed owner, address indexed keeper, address tokenIn, address tokenOut, uint256 totalAmount, uint256 chunkSize, uint32 minInterval, uint256 minOutPerChunk)",
]);

export interface TwapHopRun {
  kind: number;
  path: Address[];
  v3Path: Hex;
}

export interface TwapOrder {
  /** Stable identifier across chains and contracts. */
  key: string;
  chainId: ChainId;
  contract: Address;
  orderId: bigint;
  owner: Address;
  keeper: Address;
  /** `undefined` means native ETH / PLS. */
  tokenIn?: Address;
  /** `undefined` means native ETH / PLS. */
  tokenOut?: Address;
  symbolIn: string;
  symbolOut: string;
  decimalsIn: number;
  decimalsOut: number;
  totalAmount: bigint;
  remaining: bigint;
  chunkSize: bigint;
  minOutPerChunk: bigint;
  totalReceived: bigint;
  createdAt: number;
  lastExecutedAt: number;
  lastExecutedBlock: bigint;
  minInterval: number;
  totalChunks: number;
  filledChunks: number;
  active: boolean;
  /** Chain block timestamp (seconds) when this order was read, for clock-skew-safe countdowns. */
  chainTime: number;
  /** Chain block number when this order was read, for every-block (minInterval === 0) pacing. */
  chainBlock: bigint;
  /** Wall-clock timestamp (ms) when this order was read. */
  fetchedAt: number;
}

export interface TwapDraft {
  enabled: boolean;
  /** Amount per transaction typed in `chunkUnit` (`$` or token units). */
  chunkText: string;
  /** Unit in which `chunkText` was entered, so flipping Swap between `$` and tokens never reinterprets it. */
  chunkUnit?: "usd" | "units";
  /** Seconds between chunks. */
  intervalSeconds: TwapInterval;
}

export const DEFAULT_TWAP_DRAFT: TwapDraft = {
  enabled: false,
  chunkText: "",
  intervalSeconds: DEFAULT_TWAP_INTERVAL,
};

/** Formats a duration or interval in seconds (`1 block`, `1m`, `5m`, `1h`, `1h 30m`). */
export function formatTwapDuration(
  seconds: number,
  t: {
    (key: "twapEveryBlock"): string;
    (key: "twapShortHours", values: { hours: string }): string;
    (
      key: "twapShortHoursMinutes",
      values: { hours: string; minutes: string },
    ): string;
    (key: "twapShortMinutes", values: { minutes: string }): string;
  },
  formatInteger: (n: number) => string,
): string {
  if (seconds === 0) return t("twapEveryBlock");
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0)
    return t("twapShortMinutes", { minutes: formatInteger(minutes) });
  if (minutes === 0)
    return t("twapShortHours", { hours: formatInteger(hours) });
  return t("twapShortHoursMinutes", {
    hours: formatInteger(hours),
    minutes: formatInteger(minutes),
  });
}

export interface TwapPlan {
  chunks: number;
  firstChunk: bigint;
  lastChunk: bigint;
  totalSeconds: number;
  tooManyChunks: boolean;
}

/** Computes chunk count, first/last chunk amounts, and total schedule duration for a TWAP split. */
export function planTwapChunks(
  totalAmount: bigint,
  chunkSize: bigint,
  intervalSeconds: number,
  chainId: ChainId = 369,
): TwapPlan | undefined {
  if (totalAmount <= 0n || chunkSize <= 0n) return undefined;
  const effectiveChunk = chunkSize > totalAmount ? totalAmount : chunkSize;
  const chunksBig = (totalAmount - 1n) / effectiveChunk + 1n;
  const tooManyChunks = chunksBig > BigInt(TWAP_MAX_CHUNKS);
  const chunks = tooManyChunks ? TWAP_MAX_CHUNKS + 1 : Number(chunksBig);
  const remainder = totalAmount % effectiveChunk;
  const lastChunk = remainder === 0n ? effectiveChunk : remainder;
  const stepSeconds =
    intervalSeconds === 0 ? BLOCK_SECONDS[chainId] : intervalSeconds;
  const totalSeconds = Math.max(0, chunks - 1) * stepSeconds;
  return {
    chunks,
    firstChunk: effectiveChunk,
    lastChunk,
    totalSeconds,
    tooManyChunks,
  };
}

/**
 * Estimates total output across all TWAP chunks assuming the market rebalances back to the first-chunk
 * price between intervals (`firstChunkOut * totalAmount / firstChunk`).
 */
export function estimateTwapOutput(
  totalAmount: bigint,
  firstChunk: bigint,
  firstChunkOut: bigint,
): bigint {
  if (totalAmount <= 0n || firstChunk <= 0n || firstChunkOut <= 0n) return 0n;
  return (firstChunkOut * totalAmount) / firstChunk;
}

/** Hard on-chain floor for a full chunk (50% of initial chunk quote, clamped to at least 1 wei). */
export function onChainFloorOf(firstChunkOut: bigint): bigint {
  if (firstChunkOut <= 0n) return 0n;
  const floor = (firstChunkOut * ONCHAIN_FLOOR_BPS) / BPS;
  return floor > 0n ? floor : 1n;
}

/** Gas stipend forwarded to the ephemeral browser keeper for `chunks` executions + final sweep. */
export function estimateKeeperGas(
  chunks: number,
  feePerGas: bigint | undefined,
): bigint | undefined {
  if (chunks <= 0 || feePerGas === undefined) return undefined;
  const gasUnits = BigInt(chunks) * GAS_PER_CHUNK + SWEEP_GAS;
  // 1.5x safety headroom; unused gas is swept back to the owner automatically.
  return (gasUnits * feePerGas * 3n) / 2n;
}

/** Encodes a Heartdapp `SwapQuote` into strictly validated `TwapSwap.HopRun[]` structs. */
export function encodeTwapRuns({ exchange, hops }: SwapQuote): TwapHopRun[] {
  const runs: SwapHop[][] = [];
  for (const hop of hops) {
    const run = runs.at(-1);
    if (run?.[0]?.pool.version === hop.pool.version) run.push(hop);
    else runs.push([hop]);
  }
  return runs.map((run) => {
    const [first] = run;
    if (!first) throw new Error("No pools");
    if (first.pool.version === "V3") {
      return { kind: 3, path: [], v3Path: encodePath(run) };
    }
    const path = [first.from, ...run.map((hop) => hop.to)];
    if (exchange.v2Style === "uniswap") {
      return { kind: 0, path, v3Path: "0x" };
    }
    return {
      kind: first.pool.version === "V1" ? 1 : 2,
      path,
      v3Path: "0x",
    };
  });
}

function tokenMetaOf(
  chainId: ChainId,
  token: Address,
): {
  address?: Address;
  symbol: string;
  decimals: number;
} {
  const chain = portfolioChains.find(({ id }) => id === chainId);
  if (token.toLowerCase() === zeroAddress) {
    return {
      address: undefined,
      symbol: chain?.symbol ?? "ETH",
      decimals: 18,
    };
  }
  const lower = token.toLowerCase();
  const known = tokensOn(chainId).find(
    ({ address }) => address.toLowerCase() === lower,
  );
  if (known) {
    return {
      address: getAddress(known.address),
      symbol: known.symbol,
      decimals: known.decimals,
    };
  }
  return {
    address: getAddress(token),
    symbol: `${token.slice(0, 6)}…`,
    decimals: 18,
  };
}

export const orderKeyOf = (
  chainId: ChainId,
  contract: Address,
  orderId: bigint,
) => `${chainId}:${contract.toLowerCase()}:${orderId.toString()}`;

/** Reads all on-chain TWAP orders for `accounts` across every chain with a configured `TwapSwap` contract. */
export async function readOwnerTwapOrders(
  config: Config,
  accounts: readonly Address[],
): Promise<TwapOrder[]> {
  if (accounts.length === 0) return [];
  const results: TwapOrder[] = [];

  await Promise.all(
    portfolioChains.map(async ({ id: chainId }) => {
      const contract = twapAddressFor(config, chainId);
      if (!contract) return;

      const idCalls = accounts.map((owner) => ({
        address: contract,
        abi: twapAbi,
        functionName: "getOwnerOrders" as const,
        args: [owner] as const,
      }));
      const idResults = await multicall(config, {
        chainId,
        contracts: idCalls,
        allowFailure: true,
      }).catch(() => []);

      const orderIds: bigint[] = [];
      for (const entry of idResults) {
        if (entry?.status === "success" && Array.isArray(entry.result)) {
          for (const id of entry.result) orderIds.push(id);
        }
      }
      if (orderIds.length === 0) return;

      const uniqueIds = [...new Set(orderIds.map((id) => id.toString()))].map(
        (id) => BigInt(id),
      );
      const [block, orderResults] = await Promise.all([
        getBlock(config, { chainId }).catch(() => undefined),
        multicall(config, {
          chainId,
          contracts: uniqueIds.map((orderId) => ({
            address: contract,
            abi: twapAbi,
            functionName: "getOrder" as const,
            args: [orderId] as const,
          })),
          allowFailure: true,
        }).catch(() => []),
      ]);
      const fetchedAt = Date.now();
      const chainTime = block
        ? Number(block.timestamp)
        : Math.floor(fetchedAt / 1_000);
      const chainBlock = block?.number ?? 0n;

      for (let i = 0; i < uniqueIds.length; i += 1) {
        const orderId = uniqueIds[i];
        const entry = orderResults[i];
        if (!orderId || entry?.status !== "success" || !entry.result) continue;
        const raw = entry.result;
        if (raw.owner.toLowerCase() === zeroAddress) continue;
        const input = tokenMetaOf(chainId, raw.tokenIn);
        const output = tokenMetaOf(chainId, raw.tokenOut);
        results.push({
          key: orderKeyOf(chainId, contract, orderId),
          chainId,
          contract,
          orderId,
          owner: getAddress(raw.owner),
          keeper: getAddress(raw.keeper),
          tokenIn: input.address,
          tokenOut: output.address,
          symbolIn: input.symbol,
          symbolOut: output.symbol,
          decimalsIn: input.decimals,
          decimalsOut: output.decimals,
          totalAmount: raw.totalAmount,
          remaining: raw.remaining,
          chunkSize: raw.chunkSize,
          minOutPerChunk: raw.minOutPerChunk,
          totalReceived: raw.totalReceived,
          createdAt: Number(raw.createdAt),
          lastExecutedAt: Number(raw.lastExecutedAt),
          lastExecutedBlock: raw.lastExecutedBlock,
          minInterval: Number(raw.minInterval),
          totalChunks: Number(raw.totalChunks),
          filledChunks: Number(raw.filledChunks),
          active: raw.active,
          chainTime,
          chainBlock,
          fetchedAt,
        });
      }
    }),
  );

  // Active orders first, then newest first.
  return results.sort(
    (a, b) =>
      Number(b.active) - Number(a.active) ||
      b.createdAt - a.createdAt ||
      (b.orderId > a.orderId ? 1 : b.orderId < a.orderId ? -1 : 0),
  );
}

export type TwapStep = AllowStep | "send";

export interface CreateTwapRequest {
  chainId: ChainId;
  from: TokenBalance;
  to: TokenBalance;
  totalAmount: bigint;
  chunkSize: bigint;
  intervalSeconds: TwapInterval;
  minOutPerChunk: bigint;
  gasStipend: bigint;
  keeper: { address: Address; privateKey: Hex };
}

/** Approves (for ERC-20) and creates an on-chain TWAP order, funding the browser keeper in the same tx. */
export async function sendCreateTwapOrder(
  config: Config,
  account: Address,
  request: CreateTwapRequest,
  onStep: (step: TwapStep) => void = () => {},
  signal?: AbortSignal,
): Promise<Hash> {
  const contract = twapAddressFor(config, request.chainId);
  if (!contract) {
    throw new Error("TWAP contract is not deployed on this network yet");
  }
  signal?.throwIfAborted();

  if (request.from.token) {
    await allow(
      config,
      account,
      {
        chainId: request.chainId,
        token: request.from.token,
        spender: contract,
        amount: request.totalAmount,
      },
      onStep,
      signal,
    );
    signal?.throwIfAborted();
    checkActiveAccount(config, account);
  }

  onStep("send");
  const tokenIn = request.from.token ?? zeroAddress;
  const tokenOut = request.to.token ?? zeroAddress;
  const value =
    (request.from.token ? 0n : request.totalAmount) + request.gasStipend;

  const { request: simulated } = await simulateContract(config, {
    account,
    chainId: request.chainId,
    address: contract,
    abi: twapAbi,
    functionName: "createOrder",
    args: [
      tokenIn,
      tokenOut,
      request.totalAmount,
      request.chunkSize,
      request.intervalSeconds,
      request.minOutPerChunk,
      request.keeper.address,
    ],
    value,
  });
  signal?.throwIfAborted();
  await switchTo(config, request.chainId, account);
  signal?.throwIfAborted();
  return writeContract(config, simulated);
}

/** Cancels an active on-chain TWAP order from `account` (the owner). */
export async function sendCancelTwapOrder(
  config: Config,
  account: Address,
  order: Pick<TwapOrder, "chainId" | "contract" | "orderId">,
  signal?: AbortSignal,
): Promise<Hash> {
  signal?.throwIfAborted();
  const { request: simulated } = await simulateContract(config, {
    account,
    chainId: order.chainId,
    address: order.contract,
    abi: twapAbi,
    functionName: "cancelOrder",
    args: [order.orderId],
  });
  signal?.throwIfAborted();
  await switchTo(config, order.chainId, account);
  signal?.throwIfAborted();
  return writeContract(config, simulated);
}

/** Rotates an order's keeper to a new browser key (and funds it with gas) from `account` (the owner). */
export async function sendRotateTwapKeeper(
  config: Config,
  account: Address,
  order: Pick<TwapOrder, "chainId" | "contract" | "orderId">,
  gasStipend: bigint,
  signal?: AbortSignal,
): Promise<{ hash: Hash; keeper: { address: Address; privateKey: Hex } }> {
  signal?.throwIfAborted();
  const keeper = createKeeperKey();
  const { request: simulated } = await simulateContract(config, {
    account,
    chainId: order.chainId,
    address: order.contract,
    abi: twapAbi,
    functionName: "setKeeper",
    args: [order.orderId, keeper.address],
    value: gasStipend,
  });
  signal?.throwIfAborted();
  await switchTo(config, order.chainId, account);
  signal?.throwIfAborted();
  const hash = await writeContract(config, simulated);
  return { hash, keeper };
}

export type ChunkAttemptResult =
  | { kind: "sent"; hash: Hash; quote: SwapQuote }
  | { kind: "inactive" }
  | { kind: "wait"; readyAtMs: number }
  | { kind: "paused_impact"; impact: number }
  | { kind: "paused_floor"; amountOut: bigint; floor: bigint }
  | { kind: "paused_allowance" }
  | { kind: "paused_gas" }
  | { kind: "no_quote" };

/** Selector for `TwapSwap.SameBlock()` (`keccak256("SameBlock()")[:4]`). */
const SAME_BLOCK_SELECTOR = "0x6dde4588";

function isSameBlockRevert(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current; depth += 1) {
    if (typeof current === "object" && current !== null) {
      const record = current as {
        data?: unknown;
        cause?: unknown;
        message?: unknown;
        shortMessage?: unknown;
      };
      if (
        typeof record.data === "string" &&
        record.data.toLowerCase().startsWith(SAME_BLOCK_SELECTOR)
      ) {
        return true;
      }
      if (
        (typeof record.data === "object" &&
          record.data !== null &&
          (record.data as { errorName?: unknown }).errorName === "SameBlock") ||
        (typeof record.message === "string" &&
          record.message.includes("SameBlock")) ||
        (typeof record.shortMessage === "string" &&
          record.shortMessage.includes("SameBlock"))
      ) {
        return true;
      }
      current = record.cause;
    } else {
      break;
    }
  }
  return false;
}

/**
 * Checks on-chain order readiness, fetches a fresh live quote, verifies slippage & impact guards,
 * simulates `TwapSwap.executeChunk`, and submits from the ephemeral browser keeper key.
 */
export async function executeTwapChunk(
  config: Config,
  order: TwapOrder,
  privateKey: Hex,
  slippagePercent: string,
): Promise<ChunkAttemptResult> {
  // Always re-read live on-chain order state and block timestamp so another tab or clock skew cannot race.
  const [latest, block] = await Promise.all([
    readContract(config, {
      chainId: order.chainId,
      address: order.contract,
      abi: twapAbi,
      functionName: "getOrder",
      args: [order.orderId],
    }),
    getBlock(config, { chainId: order.chainId }),
  ]);
  if (!latest.active || latest.remaining === 0n) {
    return { kind: "inactive" };
  }

  if (
    latest.lastExecutedBlock > 0n &&
    block.number !== null &&
    block.number <= latest.lastExecutedBlock
  ) {
    return { kind: "wait", readyAtMs: Date.now() + 2_000 };
  }

  const chainNowSec = Number(block.timestamp);
  if (latest.lastExecutedAt > 0n && latest.minInterval > 0) {
    const remainingSec =
      Number(latest.lastExecutedAt) + Number(latest.minInterval) - chainNowSec;
    if (remainingSec > 0) {
      return { kind: "wait", readyAtMs: Date.now() + remainingSec * 1_000 };
    }
  }

  const chunkIn = minBigInt(latest.remaining, latest.chunkSize);

  // For ERC-20 pull-on-execute orders, verify owner still holds and approves `chunkIn`.
  if (order.tokenIn) {
    const [ownerBalance, ownerAllowance] = await Promise.all([
      readContract(config, {
        chainId: order.chainId,
        address: order.tokenIn,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [order.owner],
      }),
      readContract(config, {
        chainId: order.chainId,
        address: order.tokenIn,
        abi: erc20Abi,
        functionName: "allowance",
        args: [order.owner, order.contract],
      }),
    ]);
    if (ownerBalance < chunkIn || ownerAllowance < chunkIn) {
      return { kind: "paused_allowance" };
    }
  }

  const fromToken: TokenBalance = {
    chainId: order.chainId,
    symbol: order.symbolIn,
    token: order.tokenIn,
    decimals: order.decimalsIn,
    balance: chunkIn,
  };
  const toToken: TokenBalance = {
    chainId: order.chainId,
    symbol: order.symbolOut,
    token: order.tokenOut,
    decimals: order.decimalsOut,
    balance: 0n,
  };

  const quote = await readSwapQuote(config, {
    from: fromToken,
    to: toToken,
    amount: chunkIn,
  });
  if (!quote || quote.amountOut <= 0n) {
    return { kind: "no_quote" };
  }
  if (quote.impact > TOO_MUCH) {
    return { kind: "paused_impact", impact: quote.impact };
  }

  const liveMinOut = minimumOf(quote.amountOut, slippagePercent);
  const floorOut = (latest.minOutPerChunk * chunkIn) / latest.chunkSize;
  if (quote.amountOut < floorOut) {
    return {
      kind: "paused_floor",
      amountOut: quote.amountOut,
      floor: floorOut,
    };
  }
  const minOut = maxBigInt(liveMinOut, floorOut);
  if (minOut <= 0n) return { kind: "no_quote" };

  // Check keeper has enough native coin to pay gas before attempting simulation/send.
  const keeperBalance = await getBalance(config, {
    chainId: order.chainId,
    address: order.keeper,
  }).catch(() => ({ value: 0n }));
  if (keeperBalance.value === 0n) {
    return { kind: "paused_gas" };
  }

  const runs = encodeTwapRuns(quote);
  const data = encodeFunctionData({
    abi: twapAbi,
    functionName: "executeChunk",
    args: [order.orderId, quote.exchange.router, runs, minOut],
  });

  // Simulate as keeper first so reverted swaps never waste keeper gas.
  try {
    await simulateContract(config, {
      account: order.keeper,
      chainId: order.chainId,
      address: order.contract,
      abi: twapAbi,
      functionName: "executeChunk",
      args: [order.orderId, quote.exchange.router, runs, minOut],
    });
  } catch (error) {
    if (isSameBlockRevert(error)) {
      return { kind: "wait", readyAtMs: Date.now() + 2_000 };
    }
    throw error;
  }

  const hash = await sendKeeperTransaction(config, {
    chainId: order.chainId,
    privateKey,
    to: order.contract,
    data,
  });
  return { kind: "sent", hash, quote };
}

/** Sweeps any remaining native gas balance from an ephemeral keeper address back to `recipient`. */
export async function sweepKeeperGas(
  config: Config,
  chainId: ChainId,
  keeperAddress: Address,
  privateKey: Hex,
  recipient: Address,
): Promise<Hash | undefined> {
  const { value: balance } = await getBalance(config, {
    chainId,
    address: keeperAddress,
  }).catch(() => ({ value: 0n }));
  if (balance <= 0n) return undefined;

  let maxFeePerGas: bigint | undefined;
  let maxPriorityFeePerGas: bigint | undefined;
  if (chainId === PULSECHAIN_ID) {
    const fees = await pulsechainGasFor(config, {
      chainId,
      account: keeperAddress,
      to: recipient,
      gas: SWEEP_GAS,
    });
    maxFeePerGas = fees.maxFeePerGas;
    maxPriorityFeePerGas = fees.maxPriorityFeePerGas;
  }
  if (maxFeePerGas === undefined || maxPriorityFeePerGas === undefined) {
    const fees = await estimateFeesPerGas(config, { chainId });
    maxFeePerGas ??= fees.maxFeePerGas;
    maxPriorityFeePerGas ??= fees.maxPriorityFeePerGas;
  }
  const gasCost = SWEEP_GAS * maxFeePerGas;
  if (balance <= gasCost) return undefined;

  return sendKeeperTransaction(config, {
    chainId,
    privateKey,
    to: recipient,
    value: balance - gasCost,
    gas: SWEEP_GAS,
    maxFeePerGas,
    maxPriorityFeePerGas,
  });
}
