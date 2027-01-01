import { type Config, getConnection } from "@wagmi/core";
import {
  type AccessList,
  type Account,
  type Address,
  type Chain,
  type Client,
  type Hex,
  hexToBigInt,
  type Transport,
} from "viem";
import {
  estimateGas,
  getBlock,
  getFeeHistory,
  getGasPrice,
} from "viem/actions";
import { pulsechain as basePulsechain } from "viem/chains";

/** PulseChain mainnet chain ID. */
export const PULSECHAIN_ID = basePulsechain.id;

/**
 * Number of recent blocks queried via `eth_feeHistory` (~3.3 minutes at 10s blocks).
 * Long enough to reject MEV outliers while tracking current congestion.
 */
const FEE_HISTORY_BLOCKS = 20;

/** Recent block window used to react quickly when congestion jumps or dips briefly. */
const RECENT_BLOCKS = 5;

/** Minimum active blocks inside `RECENT_BLOCKS` required before `recentMedian` can raise the tip. */
const MIN_RECENT_ACTIVE_BLOCKS = 3;

/**
 * Reward percentile within each block (matches Geth/Erigon's default 60th percentile oracle)
 * so transactions clear ahead of the median without paying p75–p90 MEV bot tips.
 */
const REWARD_PERCENTILE = 60;

/**
 * Blocks below 10% gas utilization on PulseChain often contain only 1–3 high-tip MEV/arb
 * transactions. Ignoring them when busier blocks exist avoids skewing tips upward.
 */
const MIN_ACTIVE_GAS_RATIO = 0.1;

/**
 * `maxFeePerGas` headroom above the recent peak `baseFeePerGas`.
 * 2x covers ~6 consecutive 100%-full blocks (~60s of wallet approval time at +12.5%/block)
 * without overpaying, since EIP-1559 only burns the actual block base fee.
 */
export const PULSECHAIN_BASE_FEE_MULTIPLIER = 2;

/** Small tip cushion (+15%) so transactions stay ahead of competing p60 estimates. */
const PRIORITY_FEE_BUFFER_NUM = 115n;
const PRIORITY_FEE_BUFFER_DEN = 100n;

/**
 * `go-pulse` (Geth) nodes inherit upstream go-ethereum's 500 Gwei `DefaultMaxPrice` cap,
 * clamping `eth_maxPriorityFeePerGas` ~70x–150x below real PulseChain tips.
 */
const GETH_DEFAULT_MAX_TIP = 500_000_000_000n;

/** Base fee threshold above which a <= 500 Gwei tip indicates the `go-pulse` cap. */
const HIGH_BASE_FEE_THRESHOLD = 5_000_000_000_000n;

/** Fallback tip share of `baseFeePerGas` (10%) when history has no usable tips or hits the cap. */
const FALLBACK_TIP_BASE_FEE_DIVISOR = 10n;

/** Gas limit safety buffer (+30%) for contract calls on PulseChain. */
const CONTRACT_GAS_BUFFER_NUM = 130n;
const CONTRACT_GAS_BUFFER_DEN = 100n;

/** Threshold below which an empty-calldata send is treated as a plain EOA transfer. */
const EOA_TRANSFER_GAS_CEILING = 26_000n;

/** Never suggest a gas limit above 90% of the block gas limit (matches MetaMask). */
const MAX_BLOCK_GAS_NUM = 9n;
const MAX_BLOCK_GAS_DEN = 10n;

export interface FeeHistorySample {
  baseFeePerGas: readonly bigint[];
  gasUsedRatio: readonly number[];
  reward?: readonly (readonly bigint[])[];
}

export interface PulsechainFees {
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

export interface ComputePulsechainFeesInput {
  latestBaseFee: bigint;
  feeHistory?: FeeHistorySample;
  /** Used only when `feeHistory` could not be fetched. */
  fallbackPriorityFee?: bigint;
  /** Multiplier applied to the anchored base fee (defaults to 2x). */
  multiply?: (baseFee: bigint) => bigint;
}

function maxBigInt(values: readonly bigint[]): bigint {
  let peak = 0n;
  for (const value of values) {
    if (value > peak) peak = value;
  }
  return peak;
}

function minBigInt(a: bigint, b: bigint): bigint {
  if (a < b) return a;
  return b;
}

function medianBigInt(values: readonly bigint[]): bigint {
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0n;
  const low = sorted[mid - 1] ?? 0n;
  const high = sorted[mid] ?? 0n;
  return (low + high) / 2n;
}

function bufferPriorityFee(tip: bigint): bigint {
  const buffered = (tip * PRIORITY_FEE_BUFFER_NUM) / PRIORITY_FEE_BUFFER_DEN;
  return buffered > 1n ? buffered : 1n;
}

function fallbackTipFromBaseFee(baseFee: bigint): bigint {
  const share = baseFee / FALLBACK_TIP_BASE_FEE_DIVISOR;
  return share > 1n ? share : 1n;
}

/** Hard upper bounds so a single compromised public PulseChain RPC cannot inject absurd EIP-1559 fees. */
export const MAX_PULSECHAIN_BASE_FEE = 500_000_000n * 10n ** 9n; // 0.5 PLS / gas (~1,000x normal mainnet)
export const MAX_PULSECHAIN_PRIORITY_FEE = 100_000_000n * 10n ** 9n; // 0.1 PLS / gas
const MAX_TIP_TO_BASE_FEE_RATIO = 2n;

/**
 * Computes resilient EIP-1559 fee parameters for PulseChain from `eth_feeHistory` (bypassing
 * `go-pulse`'s 500 Gwei `eth_maxPriorityFeePerGas` cap and guarding against 10s-block base-fee swings).
 */
export function computePulsechainFees({
  latestBaseFee,
  feeHistory,
  fallbackPriorityFee,
  multiply = (base) => base * BigInt(PULSECHAIN_BASE_FEE_MULTIPLIER),
}: ComputePulsechainFeesInput): PulsechainFees {
  const recentBaseFees = feeHistory?.baseFeePerGas.slice(-RECENT_BLOCKS) ?? [];
  const rawBaseFeeAnchor = maxBigInt([latestBaseFee, ...recentBaseFees]);
  const baseFeeAnchor = minBigInt(rawBaseFeeAnchor, MAX_PULSECHAIN_BASE_FEE);

  let maxPriorityFeePerGas: bigint;

  if (feeHistory?.reward && feeHistory.reward.length > 0) {
    const entries = feeHistory.reward.map((percentiles, index) => ({
      tip: percentiles[0] ?? 0n,
      ratio: feeHistory.gasUsedRatio[index] ?? 1,
    }));
    const active = entries.filter(
      ({ tip, ratio }) => tip > 0n && ratio >= MIN_ACTIVE_GAS_RATIO,
    );
    const nonZero =
      active.length > 0 ? active : entries.filter(({ tip }) => tip > 0n);

    if (nonZero.length > 0) {
      const longMedian = medianBigInt(nonZero.map(({ tip }) => tip));
      const recentActive = entries
        .slice(-RECENT_BLOCKS)
        .filter(({ tip, ratio }) => tip > 0n && ratio >= MIN_ACTIVE_GAS_RATIO)
        .map(({ tip }) => tip);
      const rawTip =
        recentActive.length >= MIN_RECENT_ACTIVE_BLOCKS
          ? maxBigInt([longMedian, medianBigInt(recentActive)])
          : longMedian;
      maxPriorityFeePerGas = bufferPriorityFee(rawTip);
    } else {
      maxPriorityFeePerGas = fallbackTipFromBaseFee(baseFeeAnchor);
    }
  } else {
    const isCappedByGeth =
      fallbackPriorityFee !== undefined &&
      fallbackPriorityFee <= GETH_DEFAULT_MAX_TIP &&
      baseFeeAnchor >= HIGH_BASE_FEE_THRESHOLD;

    if (
      fallbackPriorityFee === undefined ||
      fallbackPriorityFee <= 0n ||
      isCappedByGeth
    ) {
      maxPriorityFeePerGas = fallbackTipFromBaseFee(baseFeeAnchor);
    } else {
      maxPriorityFeePerGas = bufferPriorityFee(fallbackPriorityFee);
    }
  }

  // Bound priority tips against both base-fee ratio and an absolute ceiling from untrusted RPCs.
  const ratioCeiling = maxBigInt([
    1n,
    baseFeeAnchor * MAX_TIP_TO_BASE_FEE_RATIO,
  ]);
  maxPriorityFeePerGas = minBigInt(
    maxPriorityFeePerGas,
    minBigInt(ratioCeiling, MAX_PULSECHAIN_PRIORITY_FEE),
  );

  const multipliedBase = multiply(baseFeeAnchor);
  const maxFeePerGas =
    maxBigInt([multipliedBase, baseFeeAnchor]) + maxPriorityFeePerGas;

  return { maxFeePerGas, maxPriorityFeePerGas };
}

/**
 * Adds a safety margin to a PulseChain `eth_estimateGas` result so stateful calls
 * (swaps, staking, bridge) do not revert out of gas when state shifts before inclusion.
 */
export function bufferGasLimit(
  estimated: bigint,
  { hasData, blockGasLimit }: { hasData: boolean; blockGasLimit?: bigint },
): bigint {
  if (!hasData && estimated <= EOA_TRANSFER_GAS_CEILING) return estimated;
  const buffered =
    (estimated * CONTRACT_GAS_BUFFER_NUM) / CONTRACT_GAS_BUFFER_DEN;
  if (blockGasLimit === undefined || blockGasLimit <= 0n) return buffered;
  const cap = (blockGasLimit * MAX_BLOCK_GAS_NUM) / MAX_BLOCK_GAS_DEN;
  if (buffered <= cap) return buffered;
  return estimated > cap ? estimated : cap;
}

async function readFallbackPriorityFee(
  client: Client<Transport, Chain | undefined>,
  latestBaseFee: bigint,
): Promise<bigint | undefined> {
  try {
    const hex = await client.request({ method: "eth_maxPriorityFeePerGas" });
    return hexToBigInt(hex);
  } catch {
    try {
      const gasPrice = await getGasPrice(client);
      return gasPrice > latestBaseFee ? gasPrice - latestBaseFee : 0n;
    } catch {
      return undefined;
    }
  }
}

async function fetchPulsechainFees(
  client: Client<Transport, Chain | undefined>,
  latestBaseFee: bigint,
  multiply?: (baseFee: bigint) => bigint,
): Promise<PulsechainFees> {
  try {
    const feeHistory = await getFeeHistory(client, {
      blockCount: FEE_HISTORY_BLOCKS,
      blockTag: "latest",
      rewardPercentiles: [REWARD_PERCENTILE],
    });
    return computePulsechainFees({ latestBaseFee, feeHistory, multiply });
  } catch {
    const fallbackPriorityFee = await readFallbackPriorityFee(
      client,
      latestBaseFee,
    );
    return computePulsechainFees({
      latestBaseFee,
      fallbackPriorityFee,
      multiply,
    });
  }
}

/**
 * PulseChain chain definition with `eth_feeHistory`-based EIP-1559 fee estimation.
 * Used by both wagmi reads (`useEstimateFeesPerGas`) and transaction submission (`lib/wallet.ts`).
 */
export const pulsechain = {
  ...basePulsechain,
  fees: {
    baseFeeMultiplier: PULSECHAIN_BASE_FEE_MULTIPLIER,
    async maxPriorityFeePerGas({ block, client }) {
      const latestBaseFee = block.baseFeePerGas ?? 0n;
      const { maxPriorityFeePerGas } = await fetchPulsechainFees(
        client,
        latestBaseFee,
      );
      return maxPriorityFeePerGas;
    },
    async estimateFeesPerGas({ block, client, multiply, type }) {
      const latestBaseFee = block.baseFeePerGas ?? 0n;
      const fees = await fetchPulsechainFees(client, latestBaseFee, multiply);
      if (type === "legacy") return { gasPrice: fees.maxFeePerGas };
      return fees;
    },
  },
} as const satisfies Chain;

export interface PulsechainGasInput {
  chainId?: number;
  account?: Address | Account | null;
  to?: Address;
  data?: Hex;
  value?: bigint;
  accessList?: AccessList;
  gas?: bigint;
  gasPrice?: bigint;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
  /** Skip gas limit estimation (e.g. Safe App connectors where non-zero gas sets safeTxGas). */
  omitGas?: boolean;
}

export interface PulsechainGasEnrichment {
  gas?: bigint;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
  /** Skip gas limit estimation (e.g. Safe App connectors where non-zero gas sets safeTxGas). */
  omitGas?: boolean;
}

/**
 * Estimates PulseChain EIP-1559 fees and buffered gas limit in a single parallel round-trip.
 * Leaves Ethereum mainnet and caller-supplied values untouched, and fails open on RPC errors
 * so a transient estimation hiccup never blocks a transaction.
 */
export async function pulsechainGasFor(
  config: Config,
  tx: PulsechainGasInput,
): Promise<PulsechainGasEnrichment> {
  if (tx.chainId !== PULSECHAIN_ID) return {};

  const isSafe =
    tx.omitGas || getConnection(config)?.connector?.type === "safe";
  const needsFee =
    tx.gasPrice === undefined &&
    (tx.maxFeePerGas === undefined || tx.maxPriorityFeePerGas === undefined);
  const needsGas = !isSafe && tx.gas === undefined && tx.to !== undefined;
  if (!needsFee && !needsGas) return {};

  let client: Client<Transport, Chain | undefined>;
  try {
    client = config.getClient({ chainId: PULSECHAIN_ID });
  } catch {
    return {};
  }

  const [blockResult, historyResult, gasResult] = await Promise.allSettled([
    getBlock(client, { blockTag: "latest" }),
    needsFee
      ? getFeeHistory(client, {
          blockCount: FEE_HISTORY_BLOCKS,
          blockTag: "latest",
          rewardPercentiles: [REWARD_PERCENTILE],
        })
      : Promise.resolve(undefined),
    needsGas
      ? // Omit fee params here so execution gas estimation does not revert on 2x fee headroom.
        estimateGas(client, {
          account: tx.account ?? undefined,
          to: tx.to,
          data: tx.data,
          value: tx.value,
          accessList: tx.accessList,
        })
      : Promise.resolve(undefined),
  ]);

  const block =
    blockResult.status === "fulfilled" ? blockResult.value : undefined;
  const feeHistory =
    historyResult.status === "fulfilled" ? historyResult.value : undefined;
  const result: PulsechainGasEnrichment = {};

  if (needsFee) {
    const latestBaseFee =
      block?.baseFeePerGas ?? feeHistory?.baseFeePerGas.at(-1);
    if (latestBaseFee !== undefined) {
      const fallbackPriorityFee = feeHistory
        ? undefined
        : await readFallbackPriorityFee(client, latestBaseFee);
      const estimated = computePulsechainFees({
        latestBaseFee,
        feeHistory,
        fallbackPriorityFee,
      });

      if (tx.maxPriorityFeePerGas !== undefined) {
        const baseHeadroom =
          estimated.maxFeePerGas - estimated.maxPriorityFeePerGas;
        result.maxFeePerGas = maxBigInt([
          baseHeadroom + tx.maxPriorityFeePerGas,
          tx.maxPriorityFeePerGas,
        ]);
      } else if (tx.maxFeePerGas !== undefined) {
        result.maxPriorityFeePerGas = minBigInt(
          estimated.maxPriorityFeePerGas,
          tx.maxFeePerGas,
        );
      } else {
        result.maxFeePerGas = estimated.maxFeePerGas;
        result.maxPriorityFeePerGas = estimated.maxPriorityFeePerGas;
      }
    }
  }

  if (
    needsGas &&
    gasResult.status === "fulfilled" &&
    typeof gasResult.value === "bigint" &&
    gasResult.value > 0n
  ) {
    result.gas = bufferGasLimit(gasResult.value, {
      hasData: Boolean(tx.data && tx.data !== "0x"),
      blockGasLimit: block?.gasLimit,
    });
  }

  return result;
}
