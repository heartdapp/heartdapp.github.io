import { readFileSync } from "node:fs";
import {
  type Address,
  concat,
  createPublicClient,
  custom,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  type Hash,
  type Hex,
  keccak256,
  numberToHex,
  parseGwei,
  RpcRequestError,
  SwitchChainError,
} from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Config, createConfig, createConnector } from "wagmi";
import { mainnet } from "wagmi/chains";
import { openLab } from "../../mock-chains/lab";
import { moveLock } from "../../mock-chains/past";
import {
  BRIDGE,
  bridgeAbis,
  messageIn,
  routeFrom,
  sendBridge,
} from "../../src/lib/bridge";
import { DEMO_ACCOUNT, DEMO_RECIPIENT } from "../../src/lib/demo";
import { pulsechain } from "../../src/lib/gas";
import { lockContract } from "../../src/lib/stake-reads";
import { signBridge } from "../../src/mock/bridge";
import {
  fullCodes,
  type MockChain,
  type RpcRequest,
  type SavedChain,
  savedSource,
  slotOf,
  startChain,
  word,
} from "../../src/mock/chain";
import { createMockConfig, isMock } from "../../src/mock/config";
import { storeDay } from "../../src/mock/days";
import { readMockHistory } from "../../src/mock/history";
import { createMockNetwork } from "../../src/mock/network";
import { SENT_METHOD } from "../../src/mock/sent";
import { MOCK_VALIDATORS } from "../../src/mock/validators";
import {
  compileWasm,
  createBlockRunner,
  createSignQueue,
  readRequiredConfirmations,
} from "../../src/mock/worker";
import { openCopies } from "./setup";

const nothing = async () => null;

const readState = (chainId: 1 | 369): SavedChain =>
  JSON.parse(
    readFileSync(
      new URL(`../../src/mock/state/${chainId}.json`, import.meta.url),
      "utf8",
    ),
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("M74: isMock uses an unforgeable WeakSet", () => {
  it("recognizes only configs created by createMockConfig", () => {
    const mock = createMockConfig(DEMO_ACCOUNT, { 1: nothing, 369: nothing });
    expect(isMock(mock)).toBe(true);

    const forgedConnector = createConnector(() => ({
      id: "demo",
      name: "Demo",
      type: "demo",
      connect: async () => ({ accounts: [DEMO_ACCOUNT] as never, chainId: 1 }),
      disconnect: async () => {},
      getAccounts: async () => [DEMO_ACCOUNT],
      getChainId: async () => 1,
      isAuthorized: async () => true,
      getProvider: async () => ({ request: nothing }),
      onAccountsChanged() {},
      onChainChanged() {},
      onDisconnect() {},
    }));
    const forged = createConfig({
      chains: [mainnet, pulsechain],
      transports: {
        [mainnet.id]: custom({ request: nothing }),
        [pulsechain.id]: custom({ request: nothing }),
      },
      connectors: [forgedConnector],
      storage: null,
      ssr: true,
    }) as Config;

    expect(forged.connectors.some(({ type }) => type === "demo")).toBe(true);
    expect(isMock(forged)).toBe(false);
  });
});

describe("M75: storeDay funding and block-production error recovery", () => {
  it("funds MOCK_VALIDATORS[0] and clears code before dailyDataUpdate", async () => {
    const { labs } = await openCopies();
    try {
      const lab = labs[1];
      const validator = MOCK_VALIDATORS[0];
      if (!validator) throw new Error("No mock validator");
      await lab.ask("anvil_setBalance", validator, "0x0");
      await lab.ask("anvil_setCode", validator, "0x60006000fd");
      await lab.skipDays(1);
      await expect(storeDay(lab.chain)).resolves.toBeUndefined();
      const code = await lab.client.getCode({ address: validator });
      expect(code).toBeUndefined();
    } finally {
      labs[1].chain.close();
      labs[369].chain.close();
    }
  }, 60_000);

  it("keeps producing blocks after storeDay or evm_mine fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let failMineOnce = true;
    const chain: MockChain = {
      async request({ method }) {
        if (method === "evm_mine" && failMineOnce) {
          failMineOnce = false;
          throw new Error("transient mine error");
        }
        return null;
      },
      close() {},
    };
    const runner = createBlockRunner({
      chainId: 1,
      chain,
      startNumber: 100,
      startTimestamp: 86_395, // 5s before UTC midnight; +12s crosses day boundary
      onReceipt: () => {},
      onDayChange: async () => {
        throw new Error("storeDay boom");
      },
    });

    // Tick 1 fails inside evm_mine — head must not advance and mining chain must recover.
    await runner.tick();
    expect(runner.head()).toBe(100);

    // Tick 2 crosses UTC midnight; onDayChange throws, yet block still advances and wakes waiters.
    const waited = runner.nextBlock();
    await runner.tick();
    await waited;
    expect(runner.head()).toBe(101);

    // Tick 3 continues normally.
    await runner.tick();
    expect(runner.head()).toBe(102);
  });
});

describe("M76: mock network worker lifecycle, backoff, and close()", () => {
  it("terminates on error, backs off respawns, rejects on messageerror, cleans up postMessage throw, and supports close()", async () => {
    interface FakeWorkerInstance {
      onmessage: ((event: MessageEvent) => void) | null;
      onmessageerror: (() => void) | null;
      onerror: (() => void) | null;
      postMessage: ReturnType<typeof vi.fn>;
      terminate: ReturnType<typeof vi.fn>;
    }
    const instances: FakeWorkerInstance[] = [];
    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      onerror: (() => void) | null = null;
      postMessage = vi.fn();
      terminate = vi.fn();
      constructor() {
        instances.push(this);
      }
    }
    vi.stubGlobal("Worker", FakeWorker);
    let now = 10_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    const network = createMockNetwork();
    const client = network.config.getClient({ chainId: 1 });

    // 1. onerror terminates worker and rejects in-flight call.
    const first = client.request({ method: "eth_blockNumber" });
    expect(instances).toHaveLength(1);
    const w1 = instances[0];
    w1?.onerror?.();
    await expect(first).rejects.toThrow("No mock chains");
    expect(w1?.terminate).toHaveBeenCalledOnce();

    // 2. Backoff blocks immediate respawn (no 1 Hz storm).
    await expect(client.request({ method: "eth_blockNumber" })).rejects.toThrow(
      "No mock chains",
    );
    expect(instances).toHaveLength(1);

    // 3. After backoff elapses, a new worker spawns; onmessageerror rejects pending request instead of hanging.
    now += 2_000;
    const second = client.request({ method: "eth_blockNumber" });
    expect(instances).toHaveLength(2);
    const w2 = instances[1];
    w2?.onmessageerror?.();
    await expect(second).rejects.toThrow(
      "Mock chain message could not be read",
    );

    // 4. Synchronous postMessage throw rejects and removes entry from waiting map.
    w2?.postMessage.mockImplementationOnce(() => {
      throw new Error("DataCloneError");
    });
    await expect(client.request({ method: "eth_blockNumber" })).rejects.toThrow(
      "DataCloneError",
    );

    // 5. close() terminates the active worker, rejects in-flight calls, and prevents future spawns.
    const inflight = client.request({ method: "eth_blockNumber" });
    network.close();
    expect(w2?.terminate).toHaveBeenCalledOnce();
    await expect(inflight).rejects.toThrow("Mock chains closed");
    await expect(client.request({ method: "eth_blockNumber" })).rejects.toThrow(
      "Mock chains closed",
    );
    expect(instances).toHaveLength(2);

    // 6. Circuit breaker caps respawns after repeated failures on a fresh network.
    const failing = createMockNetwork();
    const failClient = failing.config.getClient({ chainId: 1 });
    const startCount = instances.length;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      now += 60_000;
      const pending = failClient.request({ method: "eth_blockNumber" });
      instances.at(-1)?.onerror?.();
      await expect(pending).rejects.toThrow("No mock chains");
    }
    expect(instances.length - startCount).toBe(4);
    now += 60_000;
    await expect(
      failClient.request({ method: "eth_blockNumber" }),
    ).rejects.toThrow("No mock chains");
    expect(instances.length - startCount).toBe(4);
    failing.close();
  });
});

describe("M77: pending receipt retention and serialized bridge signing", () => {
  it("retains pending hashes with null receipts until mined, and drops hashes absent from mempool or past TTL", async () => {
    const delayed = `0x${"aa".repeat(32)}` as Hash;
    const dropped = `0x${"bb".repeat(32)}` as Hash;
    const expired = `0x${"cc".repeat(32)}` as Hash;
    let tick = 0;
    const receiptsSeen: Hash[] = [];

    const chain: MockChain = {
      async request({ method, params }) {
        if (method === "eth_sendTransaction") {
          return (params as [{ hash: Hash }])[0].hash;
        }
        if (method === "evm_mine") {
          tick += 1;
          return null;
        }
        if (method === "eth_getTransactionReceipt") {
          const [hash] = params as [Hash];
          if (hash === delayed && tick >= 2)
            return { transactionHash: hash, blockNumber: "0x2", logs: [] };
          return null;
        }
        if (method === "eth_getTransactionByHash") {
          const [hash] = params as [Hash];
          if (hash === dropped) return null;
          return { hash };
        }
        return null;
      },
      close() {},
    };

    const runner = createBlockRunner({
      chainId: 1,
      chain,
      startNumber: 1,
      startTimestamp: 1_000,
      pendingTtlBlocks: 2,
      onReceipt: (receipt) => {
        receiptsSeen.push(receipt.transactionHash as Hash);
      },
    });

    await runner.request({
      method: "eth_sendTransaction",
      params: [{ hash: delayed }],
    });
    await runner.request({
      method: "eth_sendTransaction",
      params: [{ hash: dropped }],
    });
    await runner.request({
      method: "eth_sendTransaction",
      params: [{ hash: expired }],
    });
    expect(runner.pendingCount()).toBe(3);

    // Block 1: delayed has null receipt (kept), dropped is gone from mempool (pruned), expired has TTL 1 left (kept).
    await runner.tick();
    expect(receiptsSeen).toEqual([]);
    expect(runner.pendingCount()).toBe(2);

    // Block 2: delayed gets receipt and triggers onReceipt; expired hits TTL 0 and is pruned.
    await runner.tick();
    expect(receiptsSeen).toEqual([delayed]);
    expect(runner.pendingCount()).toBe(0);
  });

  it("serializes concurrent sign tasks and recovers if one rejects", async () => {
    const enqueue = createSignQueue();
    const order: string[] = [];
    const first = enqueue(async () => {
      order.push("start-1");
      await new Promise((r) => setTimeout(r, 15));
      order.push("end-1");
      return "ok-1";
    });
    const second = enqueue(async () => {
      order.push("start-2");
      throw new Error("boom");
    });
    const third = enqueue(async () => {
      order.push("start-3");
      return "ok-3";
    });

    await expect(first).resolves.toBe("ok-1");
    await expect(second).rejects.toThrow("boom");
    await expect(third).resolves.toBe("ok-3");
    expect(order).toEqual(["start-1", "end-1", "start-2", "start-3"]);
  });

  it("signs two concurrent bridge transfers on PulseChain without nonce collisions", async () => {
    const { labs, config } = await openCopies();
    try {
      const route = routeFrom(1, "USDC");
      if (!route) throw new Error("No USDC route");
      const hash1 = await sendBridge(
        config,
        { from: DEMO_ACCOUNT, to: DEMO_RECIPIENT, value: 1_000_000n, route },
        () => {},
      );
      const hash2 = await sendBridge(
        config,
        { from: DEMO_ACCOUNT, to: DEMO_RECIPIENT, value: 2_000_000n, route },
        () => {},
      );
      const [r1, r2] = await Promise.all([
        labs[1].client.getTransactionReceipt({ hash: hash1 }),
        labs[1].client.getTransactionReceipt({ hash: hash2 }),
      ]);
      const msg1 = messageIn(1, r1.logs);
      const msg2 = messageIn(1, r2.logs);
      if (!msg1 || !msg2) throw new Error("Missing bridge messages");

      await labs[369].ask("evm_setAutomine", false);
      const enqueue = createSignQueue();
      const signAll = async (message: typeof msg1) => {
        let count = 0;
        for (;;) {
          const tx = await enqueue(() =>
            signBridge(labs[369].chain, 1, { message }),
          );
          if (!tx) break;
          count += 1;
          await labs[369].ask("evm_mine");
        }
        return count;
      };
      const [c1, c2] = await Promise.all([signAll(msg1), signAll(msg2)]);
      expect(c1).toBe(5);
      expect(c2).toBe(5);
    } finally {
      labs[1].chain.close();
      labs[369].chain.close();
    }
  }, 60_000);
});

describe("M78: non-sequential signatures, exhaustion check, and on-chain confirmations", () => {
  it("selects unsigned validators out of order and throws if exhausted before threshold", async () => {
    const { labs, config } = await openCopies();
    try {
      const route = routeFrom(1, "USDC");
      if (!route) throw new Error("No USDC route");
      const hash = await sendBridge(
        config,
        { from: DEMO_ACCOUNT, to: DEMO_RECIPIENT, value: 1_000_000n, route },
        () => {},
      );
      const receipt = await labs[1].client.getTransactionReceipt({ hash });
      const message = messageIn(1, receipt.logs);
      if (!message) throw new Error("No message");

      // Pre-sign out of order with validators[1] and validators[3].
      await labs[369].trying(async () => {
        const v1 = MOCK_VALIDATORS[1];
        const v3 = MOCK_VALIDATORS[3];
        if (!v1 || !v3) throw new Error("Missing validators");
        await labs[369].send(
          v1,
          BRIDGE[369].messages,
          bridgeAbis.homeAmb.concat([
            {
              type: "function",
              name: "executeAffirmation",
              stateMutability: "nonpayable",
              inputs: [{ name: "message", type: "bytes" }],
              outputs: [],
            },
          ] as never) as never,
          "executeAffirmation" as never,
          [message.data] as never,
        );
        await labs[369].send(
          v3,
          BRIDGE[369].messages,
          [
            {
              type: "function",
              name: "executeAffirmation",
              stateMutability: "nonpayable",
              inputs: [{ name: "message", type: "bytes" }],
              outputs: [],
            },
          ] as const,
          "executeAffirmation",
          [message.data],
        );

        // signBridge should pick v0, v2, v4 in order (3 remaining signatures), then return false.
        const remaining: (Hex | false)[] = [];
        for (let i = 0; i < 4; i += 1) {
          remaining.push(await signBridge(labs[369].chain, 1, { message }));
        }
        expect(remaining.slice(0, 3).every((h) => typeof h === "string")).toBe(
          true,
        );
        expect(remaining[3]).toBe(false);
      });

      // Raise on-chain requiredSignatures to 6 (> 5 MOCK_VALIDATORS) and assert signBridge throws cleanly.
      await labs[369].trying(async () => {
        const validatorContract = await labs[369].client.readContract({
          address: BRIDGE[369].messages,
          abi: [
            {
              type: "function",
              name: "validatorContract",
              stateMutability: "view",
              inputs: [],
              outputs: [{ type: "address" }],
            },
          ] as const,
          functionName: "validatorContract",
        });
        const reqSlot = BigInt(
          keccak256(
            encodeAbiParameters(
              [{ type: "bytes32" }, { type: "uint256" }],
              [keccak256(new TextEncoder().encode("requiredSignatures")), 0n],
            ),
          ),
        );
        const current = await labs[369].read(validatorContract, reqSlot);
        expect(current).toBe(5n);
        await labs[369].write(validatorContract, reqSlot, 6n);
        for (let i = 0; i < 5; i += 1) {
          expect(
            typeof (await signBridge(labs[369].chain, 1, { message })),
          ).toBe("string");
        }
        await expect(
          signBridge(labs[369].chain, 1, { message }),
        ).rejects.toThrow("All 5 mock validators have signed");
      });

      // Verify on-chain requiredBlockConfirmations reading on both chains.
      expect(await readRequiredConfirmations(labs[1].chain, 1)).toBe(65);
      expect(await readRequiredConfirmations(labs[369].chain, 369)).toBe(65);
    } finally {
      labs[1].chain.close();
      labs[369].chain.close();
    }
  }, 60_000);
});

describe("M79: demoWallet chain routing, withFee/params guards, and WASM fallback", () => {
  it("honors connect({ chainId: 1 }) from 369 and rejects unknown chains in connect/getProvider", async () => {
    const calls: { on: number; method: string }[] = [];
    const mock = createMockConfig(DEMO_ACCOUNT, {
      1: async ({ method }) => {
        calls.push({ on: 1, method });
        return "0x1";
      },
      369: async ({ method }) => {
        calls.push({ on: 369, method });
        return "0x171";
      },
    });
    const [connector] = mock.connectors;
    if (!connector) throw new Error("No connector");

    await connector.switchChain?.({ chainId: pulsechain.id });
    expect(await connector.getChainId()).toBe(pulsechain.id);

    const connected = await connector.connect({ chainId: mainnet.id });
    expect(connected.chainId).toBe(mainnet.id);
    expect(await connector.getChainId()).toBe(mainnet.id);

    await expect(connector.connect({ chainId: 56 })).rejects.toBeInstanceOf(
      SwitchChainError,
    );
    await expect(connector.getProvider({ chainId: 56 })).rejects.toBeInstanceOf(
      SwitchChainError,
    );

    const provider369 = (await connector.getProvider({
      chainId: pulsechain.id,
    })) as { request: (r: RpcRequest) => Promise<unknown> };
    await provider369.request({ method: "eth_chainId" });
    expect(calls.at(-1)).toEqual({ on: 369, method: "eth_chainId" });
  });

  it("handles undefined eth_sendTransaction params and EIP-1559 fields cleanly", async () => {
    const { labs } = await openCopies();
    try {
      // Missing params should not throw TypeError from destructuring undefined.
      await expect(
        labs[369].chain.request({ method: "eth_sendTransaction" }),
      ).rejects.toBeInstanceOf(RpcRequestError);

      // EIP-1559 transaction without explicit gas succeeds without gasPrice/maxFeePerGas conflict.
      const hash = await labs[369].chain.request({
        method: "eth_sendTransaction",
        params: [
          {
            from: DEMO_ACCOUNT,
            to: DEMO_RECIPIENT,
            value: "0x1",
            maxFeePerGas: numberToHex(parseGwei("1000000")),
            maxPriorityFeePerGas: numberToHex(parseGwei("50000")),
          },
        ],
      });
      expect(typeof hash).toBe("string");
    } finally {
      labs[1].chain.close();
      labs[369].chain.close();
    }
  }, 60_000);

  it("falls back to WebAssembly.compile(arrayBuffer) when compileStreaming fails on MIME type", async () => {
    // Minimal valid WASM module: magic header \0asm + version 1
    const minimalWasm = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);
    const streamingSpy = vi
      .spyOn(WebAssembly, "compileStreaming")
      .mockRejectedValueOnce(
        new TypeError(
          "Incorrect response MIME type. Expected 'application/wasm'.",
        ),
      );
    const compiled = await compileWasm(
      async () =>
        new Response(minimalWasm, {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
    );
    expect(streamingSpy).toHaveBeenCalledOnce();
    expect(compiled).toBeInstanceOf(WebAssembly.Module);
  });
});

describe("M80: readMockHistory clamping, missing client guard, and canonical bridge log filter", () => {
  it("returns [] when chain client is missing", async () => {
    const ethOnly = createConfig({
      chains: [mainnet],
      transports: { [mainnet.id]: custom({ request: nothing }) },
      storage: null,
      ssr: true,
    }) as Config;
    expect(await readMockHistory(ethOnly, DEMO_ACCOUNT, 369)).toEqual([]);
  });

  it("clamps negative ages and ignores spoofed TokensBridgingInitiated logs from non-bridge contracts", async () => {
    const txHash = `0x${"44".repeat(32)}` as Hash;
    const messageId = `0x${"55".repeat(32)}` as Hash;
    const usdc = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" as Address;
    const spoofedContract =
      "0x9999999999999999999999999999999999999999" as Address;

    const ambTopics = encodeEventTopics({
      abi: bridgeAbis.foreignAmb,
      eventName: "UserRequestForAffirmation",
      args: { messageId },
    });
    const bridgeTopics = encodeEventTopics({
      abi: bridgeAbis.homeOmnibridge,
      eventName: "TokensBridgingInitiated",
      args: { token: usdc, sender: DEMO_ACCOUNT, messageId },
    });
    const spoofedLog = {
      address: spoofedContract,
      topics: bridgeTopics,
      data: encodeAbiParameters([{ type: "uint256" }], [999_999_000_000n]),
      blockNumber: "0x64",
      transactionHash: txHash,
      logIndex: "0x0",
      transactionIndex: "0x0",
      blockHash: `0x${"66".repeat(32)}`,
      removed: false,
    };
    const realLog = {
      address: BRIDGE[1].tokens,
      topics: bridgeTopics,
      data: encodeAbiParameters([{ type: "uint256" }], [123_000_000n]),
      blockNumber: "0x64",
      transactionHash: txHash,
      logIndex: "0x1",
      transactionIndex: "0x0",
      blockHash: `0x${"66".repeat(32)}`,
      removed: false,
    };
    const ambData = concat([
      messageId,
      BRIDGE[1].tokens,
      BRIDGE[369].tokens,
      `0x${"00".repeat(32)}`,
    ]);
    const ambLog = {
      address: BRIDGE[1].messages,
      topics: ambTopics,
      data: encodeAbiParameters([{ type: "bytes" }], [ambData]),
      blockNumber: "0x64",
      transactionHash: txHash,
      logIndex: "0x2",
      transactionIndex: "0x0",
      blockHash: `0x${"66".repeat(32)}`,
      removed: false,
    };

    const config = createMockConfig(DEMO_ACCOUNT, {
      1: async ({ method, params }) => {
        if (method === SENT_METHOD) return [txHash];
        if (method === "eth_getTransactionReceipt") {
          return {
            transactionHash: txHash,
            blockNumber: "0x64",
            blockHash: `0x${"66".repeat(32)}`,
            from: DEMO_ACCOUNT,
            to: BRIDGE[1].tokens,
            status: "0x1",
            logs: [spoofedLog, realLog, ambLog],
          };
        }
        if (method === "eth_getTransactionByHash") {
          return {
            hash: txHash,
            from: DEMO_ACCOUNT,
            to: BRIDGE[1].tokens,
          };
        }
        if (method === "eth_getBlockByNumber") {
          const [tag] = (params as [string]) ?? [];
          // Simulate clock skew where latest block timestamp is behind receipt block timestamp.
          return {
            number: tag === "latest" ? "0x63" : "0x64",
            timestamp: tag === "latest" ? "0x3e8" : "0x3f4",
            transactions: [],
          };
        }
        return null;
      },
      369: nothing,
    });

    const before = Date.now();
    const history = await readMockHistory(config, DEMO_ACCOUNT, 1);
    const after = Date.now();
    expect(history).toHaveLength(1);
    expect(history[0]?.amount).toBe(123);
    expect(history[0]?.sentAt).toBeGreaterThanOrEqual(before);
    expect(history[0]?.sentAt).toBeLessThanOrEqual(after);
  });
});

describe("M81: BASE lock accounting in 369.json and moveLock collision/self-wipe guards", () => {
  it("keeps shipped 369.json BASE USER_AMOUNT_STAKED equal to sum of locks with zero orphaned periodEndTotal slots", () => {
    const state = readState(369);
    const baseAddr = lockContract("BASE");
    const storage = state.accounts[baseAddr]?.storage ?? {};
    const me = DEMO_ACCOUNT.toLowerCase() as Address;
    const userMap = keccak256(
      encodeAbiParameters(
        [{ type: "address" }, { type: "uint256" }],
        [me, 11n],
      ),
    );
    const lockSlot = (id: bigint) =>
      BigInt(
        keccak256(
          encodeAbiParameters(
            [{ type: "uint256" }, { type: "bytes32" }],
            [id, userMap],
          ),
        ),
      );
    const stakedSlot = keccak256(
      encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [me, 6n]),
    );
    const userStaked = BigInt(storage[stakedSlot] ?? "0x0");
    let sum = 0n;
    for (const id of [1n, 3n, 5n, 7n, 9n, 11n]) {
      const bal = BigInt(storage[word(lockSlot(id) + 1n)] ?? "0x0");
      sum += bal;
    }
    expect(userStaked).toBe(103_000n * 10n ** 8n);
    expect(sum).toBe(userStaked);

    // No orphaned periodEndTotal[7] or [9] on lock[5] (expiryPeriod = 5).
    const endMap5 = lockSlot(5n) + 4n;
    for (const period of [7n, 9n]) {
      const slot = keccak256(
        encodeAbiParameters(
          [{ type: "uint256" }, { type: "uint256" }],
          [period, endMap5],
        ),
      );
      expect(BigInt(storage[slot] ?? "0x0")).toBe(0n);
    }
  });

  it("rejects colliding start periods and preserves lock state when periods[0] === now", async () => {
    const { labs } = await openCopies();
    try {
      const lab = labs[369];
      const baseAddr = lockContract("BASE");
      const userMap = BigInt(slotOf(DEMO_ACCOUNT, 11n));
      const lockAt = (id: number) => BigInt(slotOf(BigInt(id), word(userMap)));

      // Collision: moving lock[11] onto already-occupied period 5 must throw.
      await expect(
        moveLock(lab, DEMO_ACCOUNT, "BASE", 11, [5]),
      ).rejects.toThrow("already exists");

      // Empty or duplicate periods must throw.
      await expect(moveLock(lab, DEMO_ACCOUNT, "BASE", 11, [])).rejects.toThrow(
        "No periods",
      );
      await expect(
        moveLock(lab, DEMO_ACCOUNT, "BASE", 11, [7, 7]),
      ).rejects.toThrow("Duplicate periods");

      // Self-move (periods[0] === now): must NOT self-wipe lock[11].
      await lab.trying(async () => {
        const beforeBal = await lab.read(baseAddr, lockAt(11) + 1n);
        expect(beforeBal).toBe(8_000n * 10n ** 8n);
        await moveLock(lab, DEMO_ACCOUNT, "BASE", 11, [11, 13]);
        expect(await lab.read(baseAddr, lockAt(11) + 1n)).toBe(beforeBal);
        expect(await lab.read(baseAddr, lockAt(11) + 3n)).toBe(13n);
        expect(await lab.read(baseAddr, lockAt(11) + 5n)).toBe(1n);
      });
    } finally {
      labs[1].chain.close();
      labs[369].chain.close();
    }
  }, 60_000);
});

describe("M82: lab.send restores contract bytecode on write failure", () => {
  it("restores impersonated contract code even when writeContract throws", async () => {
    const saved = readState(369);
    const lab = await openLab(369, savedSource(saved));
    try {
      const contractFrom = BRIDGE[369].tokens;
      const originalCode = await lab.client.getCode({ address: contractFrom });
      expect(originalCode && originalCode !== "0x").toBe(true);

      // Deploy a tiny contract that succeeds only when extcodesize(msg.sender) > 0:
      // simulateContract runs before anvil_setCode(from, "0x") and passes, then
      // wallet.writeContract runs after anvil_setCode(from, "0x") and reverts.
      const target = "0x000000000000000000000000000000000000beef" as Address;
      await lab.ask(
        "anvil_setCode",
        target,
        "0x333b600014600957005b60006000fd",
      );
      const pingAbi = [
        {
          type: "function",
          name: "ping",
          stateMutability: "nonpayable",
          inputs: [],
          outputs: [],
        },
      ] as const;

      await expect(
        lab.send(contractFrom, target, pingAbi, "ping", []),
      ).rejects.toThrow();

      const restoredCode = await lab.client.getCode({ address: contractFrom });
      expect(restoredCode).toBe(originalCode);
    } finally {
      lab.chain.close();
    }
  }, 60_000);
});

describe("M83: fullCodes bounds validation and savedSource key normalization", () => {
  it("throws on out-of-range SimilarCode.like indices", () => {
    expect(() => fullCodes([{ like: 0, parts: [] }])).toThrow(
      "Invalid SimilarCode.like",
    );
    expect(() => fullCodes(["0x1234", { like: -1, parts: [] }])).toThrow(
      "Invalid SimilarCode.like",
    );
    expect(() => fullCodes(["0x1234", { like: 2, parts: [] }])).toThrow(
      "Invalid SimilarCode.like",
    );
  });

  it("normalizes checksummed addresses and unpadded/uppercase storage slots in savedSource", async () => {
    const checksummed = getAddress(DEMO_ACCOUNT);
    const saved: SavedChain = {
      chainId: 1,
      block: { number: "0x1", timestamp: "0x1" },
      codes: ["0x6001"],
      accounts: {
        [checksummed]: {
          balance: "0x10",
          nonce: "0x2",
          code: 0,
          storage: { "0x1": "0x2a", "0x0A": "0x07" },
        },
      },
      hexDays: [],
      sent: [],
    };
    const missing: string[] = [];
    const source = savedSource(saved, (address, slot) => {
      missing.push(`${address}:${slot ?? ""}`);
    });
    const lower = checksummed.toLowerCase() as Address;
    expect(source.code(checksummed)).toBe("0x6001");
    expect(source.code(lower)).toBe("0x6001");
    expect((await source.account(checksummed)).balance).toBe("0x10");
    const known = source.known();
    expect(known[lower]?.storage[word(1n)]).toBe(word(0x2an));
    expect(known[lower]?.storage[word(0xan)]).toBe(word(7n));
    expect(missing).toEqual([]);

    // Missing slot reports normalized lowercase address and padded 32-byte slot.
    source.slot(checksummed, "0x99" as Hash);
    expect(missing).toEqual([`${lower}:${word(0x99n)}`]);
  });

  it("exposes startChain and rejects invalid code indices in savedSource", async () => {
    expect(typeof startChain).toBe("function");
    expect(typeof createPublicClient).toBe("function");
    const bad: SavedChain = {
      chainId: 1,
      block: { number: "0x1", timestamp: "0x1" },
      codes: [],
      accounts: {
        [DEMO_ACCOUNT.toLowerCase() as Address]: { code: 3 },
      },
      hexDays: [],
      sent: [],
    };
    const source = savedSource(bad);
    expect(() => source.known()).toThrow("Invalid code index");
  });
});
