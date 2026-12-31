import {
  createConfig,
  estimateFeesPerGas,
  estimateMaxPriorityFeePerGas,
} from "@wagmi/core";
import { custom, numberToHex, parseGwei } from "viem";
import { describe, expect, it, vi } from "vitest";
import { mainnet } from "wagmi/chains";
import {
  bufferGasLimit,
  computePulsechainFees,
  PULSECHAIN_ID,
  pulsechain,
  pulsechainGasFor,
} from "../src/lib/gas";

const gwei = (n: number | string) => parseGwei(String(n));

const ACCOUNT = "0x1111111111111111111111111111111111111111" as const;
const RECIPIENT = "0x2222222222222222222222222222222222222222" as const;

/** Real 20-block PulseChain sample (blocks 28,450,517..28,450,536). */
const LIVE_SAMPLE = {
  baseFeePerGas: [
    471_110, 429_923, 482_039, 539_242, 513_404, 542_968, 521_689, 505_617,
    560_350, 496_172, 526_521, 564_624, 522_030, 508_273, 529_853, 471_668,
    502_209, 524_394, 461_982, 417_254, 422_625,
  ].map(gwei),
  gasUsedRatio: [
    0.15, 0.98, 0.97, 0.31, 0.73, 0.34, 0.38, 0.93, 0.04, 0.74, 0.79, 0.2, 0.39,
    0.67, 0.06, 0.76, 0.68, 0.02, 0.11, 0.55,
  ],
  reward: [
    32_686, 100_000, 47_282, 100_000, 24_853, 130_107, 16_568, 30_139, 94_579,
    12_259, 8_728, 169_387, 169_387, 13_117, 1_136_813, 57_388, 33_525,
    3_500_000, 37_201, 100_000,
  ].map((tip) => [gwei(tip)]),
};

describe("computePulsechainFees", () => {
  it("tracks real PulseChain p60 tips, rejects sparse MEV spikes, and survives base-fee dips", () => {
    const fees = computePulsechainFees({
      latestBaseFee: gwei(417_254),
      feeHistory: LIVE_SAMPLE,
    });

    // Recent 4 active blocks: [57388, 33525, 37201, 100000] -> median 47294.5 Gwei; +15% = 54388.675 Gwei.
    // The 2%-full 3,500,000 Gwei block and 6%-full 1,136,813 Gwei block are excluded.
    expect(fees.maxPriorityFeePerGas).toBe(
      (((gwei(37_201) + gwei(57_388)) / 2n) * 115n) / 100n,
    );
    // Anchors on recent 5-block peak base fee (524,394 Gwei), not the temporary dip to 417,254 Gwei.
    expect(fees.maxFeePerGas).toBe(
      gwei(524_394) * 2n + fees.maxPriorityFeePerGas,
    );
  });

  it("reacts immediately to a sustained 3-block congestion surge", () => {
    const fees = computePulsechainFees({
      latestBaseFee: gwei(500_000),
      feeHistory: {
        baseFeePerGas: Array(21).fill(gwei(500_000)),
        gasUsedRatio: Array(20).fill(0.75),
        reward: [
          ...Array(17).fill([gwei(25_000)]),
          [gwei(200_000)],
          [gwei(220_000)],
          [gwei(240_000)],
        ],
      },
    });

    // Recent 5 blocks: [25k, 25k, 200k, 220k, 240k] -> median 200k; +15% = 230k.
    expect(fees.maxPriorityFeePerGas).toBe(gwei(230_000));
    expect(fees.maxFeePerGas).toBe(gwei(1_000_000) + gwei(230_000));
  });

  it("rejects 1–2 block MEV spikes inside the recent window", () => {
    const fees = computePulsechainFees({
      latestBaseFee: gwei(500_000),
      feeHistory: {
        baseFeePerGas: Array(21).fill(gwei(500_000)),
        gasUsedRatio: Array(20).fill(0.6),
        reward: [
          ...Array(18).fill([gwei(30_000)]),
          [gwei(5_000_000)],
          [gwei(8_000_000)],
        ],
      },
    });

    // Recent 5 blocks: [30k, 30k, 30k, 5M, 8M] -> median 30k; +15% = 34.5k.
    expect(fees.maxPriorityFeePerGas).toBe(gwei(34_500));
  });

  it("anchors on nextBaseFee when the latest block was full and baseFee is rising", () => {
    const fees = computePulsechainFees({
      latestBaseFee: gwei(500_000),
      feeHistory: {
        baseFeePerGas: [gwei(480_000), gwei(500_000), gwei(562_500)],
        gasUsedRatio: [0.6, 1.0],
        reward: [[gwei(40_000)], [gwei(40_000)]],
      },
    });

    expect(fees.maxPriorityFeePerGas).toBe(gwei(46_000));
    expect(fees.maxFeePerGas).toBe(gwei(562_500) * 2n + gwei(46_000));
  });

  it("uses all non-zero tips if every recent block was sparse (<10% full)", () => {
    const fees = computePulsechainFees({
      latestBaseFee: gwei(400_000),
      feeHistory: {
        baseFeePerGas: [gwei(400_000), gwei(360_000), gwei(320_000)],
        gasUsedRatio: [0.02, 0.03],
        reward: [[gwei(20_000)], [gwei(30_000)]],
      },
    });

    expect(fees.maxPriorityFeePerGas).toBe((gwei(25_000) * 115n) / 100n);
  });

  it("falls back to 10% of baseFee when all rewards are zero on live PulseChain", () => {
    const fees = computePulsechainFees({
      latestBaseFee: gwei(500_000),
      feeHistory: {
        baseFeePerGas: [gwei(500_000), gwei(500_000)],
        gasUsedRatio: [0],
        reward: [[0n]],
      },
    });

    expect(fees.maxPriorityFeePerGas).toBe(gwei(50_000));
    expect(fees.maxFeePerGas).toBe(gwei(1_050_000));
  });

  it("keeps fees valid and tiny on Demo mock PulseChain (baseFee = 7 wei)", () => {
    const fees = computePulsechainFees({
      latestBaseFee: 7n,
      feeHistory: {
        baseFeePerGas: Array(21).fill(7n),
        gasUsedRatio: Array(20).fill(0),
        reward: Array(20).fill([0n]),
      },
    });

    expect(fees.maxPriorityFeePerGas).toBe(1n);
    expect(fees.maxFeePerGas).toBe(15n);
  });

  it("detects and overrides go-pulse's 500 Gwei cap when eth_feeHistory is unavailable", () => {
    const fees = computePulsechainFees({
      latestBaseFee: gwei(500_000),
      fallbackPriorityFee: gwei(500),
    });

    expect(fees.maxPriorityFeePerGas).toBe(gwei(50_000));
    expect(fees.maxFeePerGas).toBe(gwei(1_050_000));
  });

  it("keeps a healthy Erigon fallback priority fee when eth_feeHistory is unavailable", () => {
    const fees = computePulsechainFees({
      latestBaseFee: gwei(500_000),
      fallbackPriorityFee: gwei(36_000),
    });

    expect(fees.maxPriorityFeePerGas).toBe(gwei(41_400));
    expect(fees.maxFeePerGas).toBe(gwei(1_041_400));
  });
});

describe("bufferGasLimit", () => {
  it("does not bloat plain EOA native PLS transfers", () => {
    expect(bufferGasLimit(21_000n, { hasData: false })).toBe(21_000n);
    expect(bufferGasLimit(25_200n, { hasData: false })).toBe(25_200n);
  });

  it("buffers empty-calldata sends to smart-contract recipients by +30%", () => {
    expect(bufferGasLimit(40_000n, { hasData: false })).toBe(52_000n);
  });

  it("buffers contract calls by +30% and clamps to 90% of the block gas limit", () => {
    expect(
      bufferGasLimit(200_000n, {
        hasData: true,
        blockGasLimit: 45_000_000n,
      }),
    ).toBe(260_000n);

    expect(
      bufferGasLimit(38_000_000n, {
        hasData: true,
        blockGasLimit: 45_000_000n,
      }),
    ).toBe(40_500_000n);
  });

  it("never shrinks below the raw estimate even if it exceeds 90% of block gas limit", () => {
    expect(
      bufferGasLimit(42_000_000n, {
        hasData: true,
        blockGasLimit: 45_000_000n,
      }),
    ).toBe(42_000_000n);
  });
});

function makeConfig(
  pulsechainRpc: (args: {
    method: string;
    params?: unknown;
  }) => Promise<unknown>,
  mainnetRpc: (args: {
    method: string;
    params?: unknown;
  }) => Promise<unknown> = async () => {
    throw new Error("Unexpected mainnet RPC call");
  },
) {
  return createConfig({
    chains: [mainnet, pulsechain],
    transports: {
      [mainnet.id]: custom({ request: mainnetRpc }, { retryCount: 0 }),
      [pulsechain.id]: custom({ request: pulsechainRpc }, { retryCount: 0 }),
    },
    ssr: true,
  });
}

function mockBlock(baseFee: bigint, gasLimit = 45_000_000n) {
  return {
    number: "0x1b21f61",
    hash: `0x${"ab".repeat(32)}`,
    parentHash: `0x${"cd".repeat(32)}`,
    timestamp: "0x6b36d13c",
    gasLimit: numberToHex(gasLimit),
    gasUsed: "0x1500000",
    baseFeePerGas: numberToHex(baseFee),
    transactions: [],
  };
}

function mockFeeHistoryResponse(baseFee: bigint, tip: bigint, blocks = 20) {
  return {
    oldestBlock: "0x1b21f4d",
    baseFeePerGas: Array(blocks + 1).fill(numberToHex(baseFee)),
    gasUsedRatio: Array(blocks).fill(0.65),
    reward: Array(blocks).fill([numberToHex(tip)]),
  };
}

describe("pulsechain chain fees integration", () => {
  it("uses eth_feeHistory in wagmi estimateFeesPerGas and estimateMaxPriorityFeePerGas", async () => {
    const methods: string[] = [];
    const config = makeConfig(async ({ method }) => {
      methods.push(method);
      if (method === "eth_getBlockByNumber") return mockBlock(gwei(500_000));
      if (method === "eth_feeHistory") {
        return mockFeeHistoryResponse(gwei(500_000), gwei(40_000));
      }
      if (method === "eth_maxPriorityFeePerGas") {
        return numberToHex(gwei(500)); // Broken Geth cap — must never be used here.
      }
      throw new Error(`Unexpected method ${method}`);
    });

    const eip1559 = await estimateFeesPerGas(config, {
      chainId: PULSECHAIN_ID,
    });
    expect(eip1559.maxPriorityFeePerGas).toBe(gwei(46_000));
    expect(eip1559.maxFeePerGas).toBe(gwei(1_046_000));
    expect(methods).toContain("eth_feeHistory");
    expect(methods).not.toContain("eth_maxPriorityFeePerGas");

    const tip = await estimateMaxPriorityFeePerGas(config, {
      chainId: PULSECHAIN_ID,
    });
    expect(tip).toBe(gwei(46_000));

    const legacy = await estimateFeesPerGas(config, {
      chainId: PULSECHAIN_ID,
      type: "legacy",
    });
    expect(legacy.gasPrice).toBe(gwei(1_046_000));
  });

  it("ignores go-pulse's 500 Gwei cap even when eth_feeHistory errors", async () => {
    const config = makeConfig(async ({ method }) => {
      if (method === "eth_getBlockByNumber") return mockBlock(gwei(500_000));
      if (method === "eth_feeHistory") throw new Error("method not available");
      if (method === "eth_maxPriorityFeePerGas") return numberToHex(gwei(500));
      throw new Error(`Unexpected method ${method}`);
    });

    const fees = await estimateFeesPerGas(config, { chainId: PULSECHAIN_ID });
    expect(fees.maxPriorityFeePerGas).toBe(gwei(50_000));
    expect(fees.maxFeePerGas).toBe(gwei(1_050_000));
  });
});

describe("pulsechainGasFor", () => {
  it("enriches PulseChain contract calls with buffered gas and EIP-1559 fees without passing fees to eth_estimateGas", async () => {
    let estimateGasParam: Record<string, unknown> | undefined;
    const config = makeConfig(async ({ method, params }) => {
      if (method === "eth_getBlockByNumber") return mockBlock(gwei(500_000));
      if (method === "eth_feeHistory") {
        return mockFeeHistoryResponse(gwei(500_000), gwei(40_000));
      }
      if (method === "eth_estimateGas") {
        estimateGasParam = (params as [Record<string, unknown>])[0];
        return numberToHex(200_000n);
      }
      throw new Error(`Unexpected method ${method}`);
    });

    const extra = await pulsechainGasFor(config, {
      chainId: PULSECHAIN_ID,
      account: ACCOUNT,
      to: RECIPIENT,
      data: "0xa9059cbb",
    });

    expect(extra).toEqual({
      gas: 260_000n,
      maxPriorityFeePerGas: gwei(46_000),
      maxFeePerGas: gwei(1_046_000),
    });
    expect(estimateGasParam?.maxFeePerGas).toBeUndefined();
    expect(estimateGasParam?.maxPriorityFeePerGas).toBeUndefined();
    expect(estimateGasParam?.gasPrice).toBeUndefined();
  });

  it("keeps plain PulseChain EOA transfers unbuffered", async () => {
    const config = makeConfig(async ({ method }) => {
      if (method === "eth_getBlockByNumber") return mockBlock(gwei(500_000));
      if (method === "eth_feeHistory") {
        return mockFeeHistoryResponse(gwei(500_000), gwei(40_000));
      }
      if (method === "eth_estimateGas") return numberToHex(25_200n);
      throw new Error(`Unexpected method ${method}`);
    });

    const extra = await pulsechainGasFor(config, {
      chainId: PULSECHAIN_ID,
      account: ACCOUNT,
      to: RECIPIENT,
      value: 1_000n,
    });

    expect(extra).toEqual({
      gas: 25_200n,
      maxPriorityFeePerGas: gwei(46_000),
      maxFeePerGas: gwei(1_046_000),
    });
  });

  it("does not touch Ethereum mainnet transactions", async () => {
    const rpc = vi.fn();
    const config = makeConfig(rpc, rpc);

    const extra = await pulsechainGasFor(config, {
      chainId: 1,
      account: ACCOUNT,
      to: RECIPIENT,
      value: 1_000n,
    });

    expect(extra).toEqual({});
    expect(rpc).not.toHaveBeenCalled();
  });

  it("preserves caller-supplied gas, gasPrice, or EIP-1559 fees", async () => {
    const rpc = vi.fn(async ({ method }: { method: string }) => {
      if (method === "eth_getBlockByNumber") return mockBlock(gwei(500_000));
      if (method === "eth_feeHistory") {
        return mockFeeHistoryResponse(gwei(500_000), gwei(40_000));
      }
      if (method === "eth_estimateGas") return numberToHex(100_000n);
      throw new Error(`Unexpected method ${method}`);
    });
    const config = makeConfig(rpc);

    // Caller gave everything -> zero RPC calls.
    expect(
      await pulsechainGasFor(config, {
        chainId: PULSECHAIN_ID,
        to: RECIPIENT,
        gas: 300_000n,
        maxFeePerGas: gwei(900_000),
        maxPriorityFeePerGas: gwei(50_000),
      }),
    ).toEqual({});
    expect(rpc).not.toHaveBeenCalled();

    // Caller gave legacy gasPrice -> never injects EIP-1559 fields, still buffers gas.
    expect(
      await pulsechainGasFor(config, {
        chainId: PULSECHAIN_ID,
        to: RECIPIENT,
        data: "0xd0e30db0",
        gasPrice: gwei(600_000),
      }),
    ).toEqual({ gas: 130_000n });

    // Caller gave only maxPriorityFeePerGas -> derives consistent maxFeePerGas.
    expect(
      await pulsechainGasFor(config, {
        chainId: PULSECHAIN_ID,
        to: RECIPIENT,
        gas: 100_000n,
        maxPriorityFeePerGas: gwei(80_000),
      }),
    ).toEqual({ maxFeePerGas: gwei(1_080_000) });

    // Caller gave only maxFeePerGas lower than estimated tip -> clamps tip to maxFeePerGas.
    expect(
      await pulsechainGasFor(config, {
        chainId: PULSECHAIN_ID,
        to: RECIPIENT,
        gas: 100_000n,
        maxFeePerGas: gwei(20_000),
      }),
    ).toEqual({ maxPriorityFeePerGas: gwei(20_000) });
  });

  it("omits gas estimation when omitGas is true (Safe connector)", async () => {
    const rpc = vi.fn(async ({ method }: { method: string }) => {
      if (method === "eth_getBlockByNumber") return mockBlock(gwei(500_000));
      if (method === "eth_feeHistory") {
        return mockFeeHistoryResponse(gwei(500_000), gwei(40_000));
      }
      if (method === "eth_estimateGas") return numberToHex(200_000n);
      throw new Error(`Unexpected method ${method}`);
    });
    const config = makeConfig(rpc);

    const extra = await pulsechainGasFor(config, {
      chainId: PULSECHAIN_ID,
      account: ACCOUNT,
      to: RECIPIENT,
      data: "0xa9059cbb",
      omitGas: true,
    });

    expect(extra).toEqual({
      maxPriorityFeePerGas: gwei(46_000),
      maxFeePerGas: gwei(1_046_000),
    });
    expect(extra.gas).toBeUndefined();
    expect(
      rpc.mock.calls.some(
        ([arg]) => (arg as { method: string }).method === "eth_estimateGas",
      ),
    ).toBe(false);
  });

  it("fails open gracefully when RPC calls throw", async () => {
    const config = makeConfig(async () => {
      throw new Error("RPC down");
    });

    const extra = await pulsechainGasFor(config, {
      chainId: PULSECHAIN_ID,
      account: ACCOUNT,
      to: RECIPIENT,
      data: "0xd0e30db0",
    });

    expect(extra).toEqual({});
  });
});
