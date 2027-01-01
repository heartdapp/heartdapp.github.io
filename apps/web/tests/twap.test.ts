import { readFileSync } from "node:fs";
import { connect } from "@wagmi/core";
import { parseUnits } from "viem";
import { describe, expect, it } from "vitest";
import { mainnet } from "wagmi/chains";
import { openLab } from "../mock-chains/lab";
import { DEMO_ACCOUNT } from "../src/lib/demo";
import { pulsechain } from "../src/lib/gas";
import {
  EXCHANGES,
  poolsOf,
  readSwapQuote,
  type SwapQuote,
} from "../src/lib/swap";
import type { TokenBalance } from "../src/lib/transfer";
import {
  encodeTwapRuns,
  estimateKeeperGas,
  estimateTwapOutput,
  executeTwapChunk,
  onChainFloorOf,
  planTwapChunks,
  readOwnerTwapOrders,
  sendCancelTwapOrder,
  sendCreateTwapOrder,
  sweepKeeperGas,
  TWAP_MAX_CHUNKS,
  type TwapOrder,
  twapAddressFor,
} from "../src/lib/twap";
import {
  deriveRuntime,
  loadKeeperKey,
  removeKeeperKey,
  saveKeeperKey,
  setOrderPaused,
} from "../src/lib/twap-keeper";
import { createKeeperKey } from "../src/lib/wallet";
import { type SavedChain, savedSource } from "../src/mock/chain";
import { createMockConfig } from "../src/mock/config";
import { DEMO_TWAP_ADDRESS } from "../src/mock/twap-bytecode";

const readJson = <T>(path: string): T =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as T;

const nothing = async () => null;
const mockConfig = createMockConfig(DEMO_ACCOUNT, { 1: nothing, 369: nothing });
const liveConfig = { chains: [mainnet, pulsechain], connectors: [] } as never;

describe("twap math, routing, and keeper state", () => {
  it("computes chunk counts, partial final chunks, max cap, and output estimates", () => {
    expect(planTwapChunks(0n, 50n, 300)).toBeUndefined();
    expect(planTwapChunks(100n, 0n, 300)).toBeUndefined();

    // 920 split into 50 per swap => 19 swaps (18 x 50 + 1 x 20), 18 intervals = 90m.
    expect(planTwapChunks(920n, 50n, 300)).toEqual({
      chunks: 19,
      firstChunk: 50n,
      lastChunk: 20n,
      totalSeconds: 18 * 300,
      tooManyChunks: false,
    });

    // Chunk >= total collapses to 1 instant swap.
    expect(planTwapChunks(30n, 50n, 300)).toEqual({
      chunks: 1,
      firstChunk: 30n,
      lastChunk: 30n,
      totalSeconds: 0,
      tooManyChunks: false,
    });

    // Over 500 chunks sets tooManyChunks.
    expect(planTwapChunks(501n, 1n, 60)?.tooManyChunks).toBe(true);
    expect(planTwapChunks(BigInt(TWAP_MAX_CHUNKS), 1n, 60)?.tooManyChunks).toBe(
      false,
    );

    // Every-block interval (0) estimates duration using chain block time (10s on PulseChain, 12s on Ethereum).
    expect(planTwapChunks(300n, 100n, 0, 369)?.totalSeconds).toBe(20);
    expect(planTwapChunks(300n, 100n, 0, 1)?.totalSeconds).toBe(24);

    // Output estimate extrapolates first chunk rate across total amount.
    expect(estimateTwapOutput(1_000n, 100n, 43n)).toBe(430n);
    // Hard on-chain floor is 50% of first chunk output (min 1 wei).
    expect(onChainFloorOf(1_000n)).toBe(500n);
    expect(onChainFloorOf(1n)).toBe(1n);
    expect(onChainFloorOf(0n)).toBe(0n);

    // Gas stipend scales linearly with chunk count and includes sweep tx + 1.5x headroom.
    const gas = estimateKeeperGas(10, 1_000_000_000n);
    expect(gas).toBe(((10n * 450_000n + 21_000n) * 1_000_000_000n * 3n) / 2n);
    expect(estimateKeeperGas(10, undefined)).toBeUndefined();
  });

  it("resolves Demo TwapSwap address and returns undefined on undeployed Live chains", () => {
    expect(twapAddressFor(mockConfig, 369)).toBe(DEMO_TWAP_ADDRESS);
    expect(twapAddressFor(mockConfig, 1)).toBe(DEMO_TWAP_ADDRESS);
    expect(twapAddressFor(liveConfig, 369)).toBeUndefined();
    expect(twapAddressFor(liveConfig, 1)).toBeUndefined();
  });

  it("encodes PulseX V1/V2 and Uniswap V2/V3 hops into TwapSwap HopRun structs", () => {
    const pulseX = EXCHANGES.find(({ name }) => name === "PulseX");
    const uniswap = EXCHANGES.find(({ name }) => name === "Uniswap");
    if (!pulseX || !uniswap) throw new Error("Missing exchanges");
    const [v2Pool] = poolsOf(pulseX).filter((p) => p.version === "V2");
    const [v3Pool] = poolsOf(uniswap).filter((p) => p.version === "V3");
    if (!v2Pool || !v3Pool) throw new Error("Missing pools");

    const v2Quote: SwapQuote = {
      chainId: 369,
      exchange: pulseX,
      hops: [{ pool: v2Pool, from: v2Pool.tokens[0], to: v2Pool.tokens[1] }],
      from: {
        chainId: 369,
        symbol: "A",
        token: v2Pool.tokens[0],
        decimals: 18,
        balance: 100n,
      },
      to: {
        chainId: 369,
        symbol: "B",
        token: v2Pool.tokens[1],
        decimals: 18,
        balance: 0n,
      },
      amountIn: 100n,
      amountOut: 95n,
      fee: 0.0029,
      impact: 0.01,
    };
    expect(encodeTwapRuns(v2Quote)).toEqual([
      {
        kind: 2,
        path: [v2Pool.tokens[0], v2Pool.tokens[1]],
        v3Path: "0x",
      },
    ]);

    const v3Quote: SwapQuote = {
      ...v2Quote,
      chainId: 1,
      exchange: uniswap,
      hops: [{ pool: v3Pool, from: v3Pool.tokens[0], to: v3Pool.tokens[1] }],
    };
    const [v3Run] = encodeTwapRuns(v3Quote);
    expect(v3Run?.kind).toBe(3);
    expect(v3Run?.path).toEqual([]);
    expect(v3Run?.v3Path.length).toBe(2 + 43 * 2);
  });

  it("tracks browser keeper keys, manual pause state, and clock-skew-safe countdowns", () => {
    const keeper = createKeeperKey();
    const order: TwapOrder = {
      key: `369:${DEMO_TWAP_ADDRESS}:1`,
      chainId: 369,
      contract: DEMO_TWAP_ADDRESS,
      orderId: 1n,
      owner: DEMO_ACCOUNT,
      keeper: keeper.address,
      tokenIn: "0x2b591e99afe9f32eaa6214f7b7629768c40eeb39",
      tokenOut: "0x15d38573d2feeb82e7ad5187ab8c1d52810b1f07",
      symbolIn: "HEX",
      symbolOut: "USDC",
      decimalsIn: 8,
      decimalsOut: 6,
      totalAmount: 1_000n,
      remaining: 500n,
      chunkSize: 500n,
      minOutPerChunk: 100n,
      totalReceived: 250n,
      createdAt: 1_700_000_000,
      lastExecutedAt: 1_700_000_100,
      lastExecutedBlock: 100n,
      minInterval: 300,
      totalChunks: 2,
      filledChunks: 1,
      active: true,
      chainTime: 1_700_000_200,
      chainBlock: 101n,
      fetchedAt: 10_000,
    };

    // Without keeper key saved on this browser => no_keeper.
    expect(deriveRuntime(order, true).state).toBe("no_keeper");

    // Save keeper key => waiting with remainingSec = (100 + 300 - 200) = 200s from fetchedAt.
    saveKeeperKey(true, keeper.address, keeper.privateKey);
    expect(loadKeeperKey(true, keeper.address)).toBe(keeper.privateKey);
    const waiting = deriveRuntime(order, true);
    expect(waiting.state).toBe("waiting");
    expect(waiting.nextRunAt).toBe(10_000 + 200_000);

    // Manual pause / resume.
    setOrderPaused(true, order.key, true);
    expect(deriveRuntime(order, true).state).toBe("paused_manual");
    setOrderPaused(true, order.key, false);
    expect(deriveRuntime(order, true).state).toBe("waiting");

    // Inactive states.
    expect(
      deriveRuntime({ ...order, active: false, remaining: 0n }, true).state,
    ).toBe("done");
    expect(
      deriveRuntime({ ...order, active: false, remaining: 500n }, true).state,
    ).toBe("cancelled");

    removeKeeperKey(true, keeper.address);
    expect(loadKeeperKey(true, keeper.address)).toBeUndefined();
  });
});

describe("twap end-to-end on Demo PulseChain EVM (real TwapSwap bytecode + PulseX pools)", () => {
  it("approves, creates a 3-chunk TWAP, executes chunks from ephemeral keeper, cancels remainder, and sweeps gas", async () => {
    const saved = readJson<SavedChain>("../src/mock/state/369.json");
    const lab = await openLab(369, savedSource(saved));
    try {
      const config = createMockConfig(DEMO_ACCOUNT, {
        1: nothing,
        369: (req) => lab.chain.request(req),
      });
      const [connector] = config.connectors;
      if (!connector) throw new Error("Missing demo connector");
      await connect(config, { connector, chainId: 369 });

      const hexBalance: TokenBalance = {
        chainId: 369,
        symbol: "HEX",
        token: "0x2b591e99afe9f32eaa6214f7b7629768c40eeb39",
        decimals: 8,
        balance: parseUnits("100000", 8),
      };
      const usdcToken: TokenBalance = {
        chainId: 369,
        symbol: "USDC",
        token: "0x15d38573d2feeb82e7ad5187ab8c1d52810b1f07",
        decimals: 6,
        balance: 0n,
      };
      const totalAmount = parseUnits("3000", 8);
      const chunkSize = parseUnits("1000", 8);

      const firstQuote = await readSwapQuote(config, {
        from: hexBalance,
        to: usdcToken,
        amount: chunkSize,
      });
      if (!firstQuote)
        throw new Error("Expected live PulseX quote for HEX -> USDC");

      const keeper = createKeeperKey();
      const gasStipend = parseUnits("50000", 18); // ample PLS for 3 chunks + sweep on Demo PulseChain

      const createHash = await sendCreateTwapOrder(config, DEMO_ACCOUNT, {
        chainId: 369,
        from: hexBalance,
        to: usdcToken,
        totalAmount,
        chunkSize,
        intervalSeconds: 60,
        minOutPerChunk: onChainFloorOf(firstQuote.amountOut),
        gasStipend,
        keeper,
      });
      const createReceipt = await lab.client.getTransactionReceipt({
        hash: createHash,
      });
      expect(createReceipt.status).toBe("success");

      // Order is visible on-chain via getOwnerOrders + getOrder.
      const orders = await readOwnerTwapOrders(config, [DEMO_ACCOUNT]);
      expect(orders).toHaveLength(1);
      const [order] = orders;
      if (!order) throw new Error("Expected created order");
      expect(order.active).toBe(true);
      expect(order.totalChunks).toBe(3);
      expect(order.filledChunks).toBe(0);
      expect(order.remaining).toBe(totalAmount);
      expect(order.keeper.toLowerCase()).toBe(keeper.address.toLowerCase());

      // Chunk 1 executes immediately from the ephemeral browser keeper key!
      const attempt1 = await executeTwapChunk(
        config,
        order,
        keeper.privateKey,
        "1",
      );
      expect(attempt1.kind).toBe("sent");
      if (attempt1.kind !== "sent") throw new Error("Chunk 1 failed");
      const receipt1 = await lab.client.getTransactionReceipt({
        hash: attempt1.hash,
      });
      expect(receipt1.status).toBe("success");

      const [after1] = await readOwnerTwapOrders(config, [DEMO_ACCOUNT]);
      expect(after1?.filledChunks).toBe(1);
      expect(after1?.remaining).toBe(totalAmount - chunkSize);
      expect(after1?.totalReceived).toBeGreaterThan(0n);

      // Immediately attempting chunk 2 before 60s returns { kind: "wait" } without sending a tx.
      if (!after1) throw new Error("Missing order after chunk 1");
      const early = await executeTwapChunk(
        config,
        after1,
        keeper.privateKey,
        "1",
      );
      expect(early.kind).toBe("wait");

      // Advance PulseChain block timestamp by 65s and execute chunk 2.
      await lab.mine(1, 65);
      const [ready2] = await readOwnerTwapOrders(config, [DEMO_ACCOUNT]);
      if (!ready2) throw new Error("Missing order for chunk 2");
      const attempt2 = await executeTwapChunk(
        config,
        ready2,
        keeper.privateKey,
        "1",
      );
      expect(attempt2.kind).toBe("sent");
      if (attempt2.kind !== "sent") throw new Error("Chunk 2 failed");
      const receipt2 = await lab.client.getTransactionReceipt({
        hash: attempt2.hash,
      });
      expect(receipt2.status).toBe("success");

      const [after2] = await readOwnerTwapOrders(config, [DEMO_ACCOUNT]);
      expect(after2?.filledChunks).toBe(2);
      expect(after2?.remaining).toBe(chunkSize);
      expect(after2?.totalReceived).toBeGreaterThan(after1.totalReceived);

      // Owner cancels the final remaining chunk; unswapped HEX was never escrowed.
      if (!after2) throw new Error("Missing order after chunk 2");
      const cancelHash = await sendCancelTwapOrder(
        config,
        DEMO_ACCOUNT,
        after2,
      );
      const cancelReceipt = await lab.client.getTransactionReceipt({
        hash: cancelHash,
      });
      expect(cancelReceipt.status).toBe("success");

      const [afterCancel] = await readOwnerTwapOrders(config, [DEMO_ACCOUNT]);
      expect(afterCancel?.active).toBe(false);
      expect(afterCancel?.remaining).toBe(0n);

      // Sweep leftover PLS gas from ephemeral keeper back to DEMO_ACCOUNT.
      const sweepHash = await sweepKeeperGas(
        config,
        369,
        keeper.address,
        keeper.privateKey,
        DEMO_ACCOUNT,
      );
      expect(sweepHash).toBeDefined();
      if (sweepHash) {
        const sweepReceipt = await lab.client.getTransactionReceipt({
          hash: sweepHash,
        });
        expect(sweepReceipt.status).toBe("success");
      }
      const leftoverKeeperPls = await lab.client.getBalance({
        address: keeper.address,
      });
      // Leftover keeper balance should now be tiny dust (<= 1 block gas headroom, well under initial 50,000 PLS).
      expect(leftoverKeeperPls).toBeLessThan(gasStipend / 2n);

      // Every-block TWAP (intervalSeconds: 0) executes back-to-back across consecutive blocks!
      const fastKeeper = createKeeperKey();
      const fastCreateHash = await sendCreateTwapOrder(config, DEMO_ACCOUNT, {
        chainId: 369,
        from: hexBalance,
        to: usdcToken,
        totalAmount: parseUnits("2000", 8),
        chunkSize: parseUnits("1000", 8),
        intervalSeconds: 0,
        minOutPerChunk: onChainFloorOf(firstQuote.amountOut),
        gasStipend,
        keeper: fastKeeper,
      });
      expect(
        (await lab.client.getTransactionReceipt({ hash: fastCreateHash }))
          .status,
      ).toBe("success");
      const allOrders = await readOwnerTwapOrders(config, [DEMO_ACCOUNT]);
      const fastOrder = allOrders.find(
        (o) => o.keeper.toLowerCase() === fastKeeper.address.toLowerCase(),
      );
      if (!fastOrder) throw new Error("Missing every-block order");
      expect(fastOrder.minInterval).toBe(0);

      // Chunk 1 runs immediately; chunk 2 runs on the very next mined block (~10s, zero 60s wait!).
      const fast1 = await executeTwapChunk(
        config,
        fastOrder,
        fastKeeper.privateKey,
        "1",
      );
      expect(fast1.kind).toBe("sent");
      if (fast1.kind === "sent") {
        expect(
          (await lab.client.getTransactionReceipt({ hash: fast1.hash })).status,
        ).toBe("success");
      }
      // Without mining a new block, executeTwapChunk sees block.number <= lastExecutedBlock and waits.
      const sameBlock = await executeTwapChunk(
        config,
        fastOrder,
        fastKeeper.privateKey,
        "1",
      );
      expect(sameBlock.kind).toBe("wait");

      // Mine 1 single block (10s) -> chunk 2 executes and completes the order!
      await lab.mine(1, 10);
      const fast2 = await executeTwapChunk(
        config,
        fastOrder,
        fastKeeper.privateKey,
        "1",
      );
      expect(fast2.kind).toBe("sent");
      if (fast2.kind === "sent") {
        expect(
          (await lab.client.getTransactionReceipt({ hash: fast2.hash })).status,
        ).toBe("success");
      }
      const afterFast = (
        await readOwnerTwapOrders(config, [DEMO_ACCOUNT])
      ).find((o) => o.key === fastOrder.key);
      expect(afterFast?.active).toBe(false);
      expect(afterFast?.filledChunks).toBe(2);
    } finally {
      lab.chain.close();
    }
  }, 30_000);
});
