import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createWasmBackend,
  sha256Hex,
  verifyZevmWasmIntegrity,
  type WasmBackend,
  ZEVM_UPSTREAM_PACKAGE,
  ZEVM_UPSTREAM_VERSION,
  ZEVM_WASM_BYTE_LENGTH,
  ZEVM_WASM_SHA256,
} from "../src/browser.js";

const WASM_URL = new URL("../assets/zevm.wasm", import.meta.url);
const SRC_DIR = fileURLToPath(new URL("../src", import.meta.url));
const wasmBytes = readFileSync(WASM_URL);
const compiledModule = new WebAssembly.Module(wasmBytes);

async function rpcJson<T = unknown>(
  backend: WasmBackend,
  method: string,
  params: unknown[] = [],
  id = 1,
): Promise<{ result?: T; error?: { code: number; message: string } }> {
  const raw = backend.rpc(
    JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  );
  const text = typeof raw === "string" || raw === null ? raw : await raw;
  expect(text).not.toBeNull();
  return JSON.parse(text as string) as {
    result?: T;
    error?: { code: number; message: string };
  };
}

describe("vendored zevm.wasm integrity & provenance", () => {
  it("matches the exact pinned SHA-256 hash and byte length", async () => {
    expect(ZEVM_UPSTREAM_PACKAGE).toBe("@evmts/zevm");
    expect(ZEVM_UPSTREAM_VERSION).toBe("0.2.0");
    expect(wasmBytes.byteLength).toBe(ZEVM_WASM_BYTE_LENGTH);

    const nodeSha256 = createHash("sha256").update(wasmBytes).digest("hex");
    expect(nodeSha256).toBe(ZEVM_WASM_SHA256);

    const webCryptoSha256 = await sha256Hex(wasmBytes);
    expect(webCryptoSha256).toBe(ZEVM_WASM_SHA256);
    expect(await verifyZevmWasmIntegrity(wasmBytes)).toBe(true);
  });

  it("rejects tampered or truncated WASM binaries", async () => {
    const tampered = new Uint8Array(wasmBytes);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    expect(await verifyZevmWasmIntegrity(tampered)).toBe(false);
    expect(await verifyZevmWasmIntegrity(wasmBytes.subarray(0, 64))).toBe(
      false,
    );
  });

  it("contains zero eval, new Function, or global mutations in TypeScript sources", () => {
    const files = readdirSync(SRC_DIR).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const file of files) {
      const content = readFileSync(`${SRC_DIR}/${file}`, "utf8");
      expect(content, `${file} uses eval`).not.toMatch(/\beval\s*\(/);
      expect(content, `${file} uses new Function`).not.toMatch(
        /\bnew\s+Function\s*\(/,
      );
      expect(content, `${file} mutates globalThis`).not.toMatch(
        /(?<!typeof\s+)\bglobalThis\.[a-zA-Z0-9_$]+\s*=(?!=)/,
      );
    }
  });
});

describe("createWasmBackend live WASM execution", () => {
  it("executes eth_chainId, eth_blockNumber, zevm_setAccount, eth_getBalance, and eth_call", async () => {
    const backend = await createWasmBackend({
      chainId: 369,
      hardfork: "cancun",
      wasm: compiledModule,
    });
    try {
      const chainId = await rpcJson<string>(backend, "eth_chainId");
      expect(chainId.error).toBeUndefined();
      expect(chainId.result).toBe("0x171");

      const block0 = await rpcJson<string>(backend, "eth_blockNumber");
      expect(block0.error).toBeUndefined();
      expect(block0.result).toBe("0x0");

      // Mine one block and confirm blockNumber advances.
      const mineNotif = backend.rpc(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "anvil_mine",
          params: ["0x1"],
        }),
      );
      expect(mineNotif).toBeNull();

      const block1 = await rpcJson<string>(backend, "eth_blockNumber");
      expect(block1.error).toBeUndefined();
      expect(block1.result).toBe("0x1");

      // Seed an account with balance, storage, and bytecode that returns storage slot 0:
      // PUSH1 0x00, SLOAD, PUSH1 0x00, MSTORE, PUSH1 0x20, PUSH1 0x00, RETURN
      const contract = "0x1111111111111111111111111111111111111111";
      const slot0 = `0x${"0".repeat(64)}`;
      const expectedWord = `0x${"0".repeat(62)}2a`;
      const setAccountRes = backend.rpc(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "zevm_setAccount",
          params: [
            contract,
            {
              balance: "0xde0b6b3a7640000", // 1 ETH
              nonce: "0x1",
              code: "0x60005460005260206000f3",
              storage: {
                [slot0]: expectedWord,
              },
            },
          ],
        }),
      );
      expect(setAccountRes).toBeNull();

      const balance = await rpcJson<string>(backend, "eth_getBalance", [
        contract,
        "latest",
      ]);
      expect(balance.error).toBeUndefined();
      expect(balance.result).toBe("0xde0b6b3a7640000");

      // Execute the deployed contract reading slot 0.
      const storageCall = await rpcJson<string>(backend, "eth_call", [
        { to: contract },
        "latest",
      ]);
      expect(storageCall.error).toBeUndefined();
      expect(storageCall.result).toBe(expectedWord);

      // Execute stateless initcode returning 42.
      const statelessCall = await rpcJson<string>(backend, "eth_call", [
        { data: "0x602a60005260206000f3" },
        "latest",
      ]);
      expect(statelessCall.error).toBeUndefined();
      expect(statelessCall.result).toBe(expectedWord);
    } finally {
      backend.destroy();
    }
  });

  it("supports passing WasmSource directly as the first argument (BufferSource or WebAssembly.Module)", async () => {
    const fromBytes = await createWasmBackend(wasmBytes, {
      chainId: 1,
      hardfork: "osaka",
    });
    try {
      const chainId = await rpcJson<string>(fromBytes, "eth_chainId");
      expect(chainId.result).toBe("0x1");
    } finally {
      fromBytes.destroy();
    }

    const fromModule = await createWasmBackend(compiledModule);
    try {
      const chainId = await rpcJson<string>(fromModule, "eth_chainId");
      expect(chainId.result).toBe("0x7a69"); // default 31337
    } finally {
      fromModule.close();
    }
  });

  it("handles fork reads via custom fetch without real network calls", async () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const seenMethods: string[] = [];

    const zeroWord = `0x${"0".repeat(64)}`;
    const noCodeHash =
      "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470";

    const mockFetch = (async (
      _input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const body = init?.body;
      const text =
        typeof body === "string" ? body : decoder.decode(body as BufferSource);
      const asked = JSON.parse(text) as {
        id: number;
        method: string;
        params?: unknown[];
      };
      seenMethods.push(asked.method);

      let result: unknown = null;
      if (asked.method === "eth_getBlockByNumber") {
        result = {
          number: "0x10",
          hash: `0x${"11".repeat(32)}`,
          parentHash: `0x${"00".repeat(32)}`,
          timestamp: "0x65000000",
          gasLimit: "0x1c9c380",
          gasUsed: "0x0",
          baseFeePerGas: "0x3b9aca00",
          difficulty: "0x0",
          miner: "0x0000000000000000000000000000000000000000",
          nonce: "0x0000000000000000",
          extraData: "0x",
          logsBloom: `0x${"00".repeat(256)}`,
          sha3Uncles: `0x${"00".repeat(32)}`,
          stateRoot: zeroWord,
          transactionsRoot: zeroWord,
          receiptsRoot: zeroWord,
          transactions: [],
        };
      } else if (asked.method === "eth_getProof") {
        const address = String(asked.params?.[0] ?? "").toLowerCase();
        result = {
          address,
          balance: "0x1234",
          nonce: "0x2",
          codeHash: noCodeHash,
          storageHash: zeroWord,
          accountProof: [],
          storageProof: [],
        };
      } else if (asked.method === "eth_getCode") {
        result = "0x";
      }

      return {
        status: 200,
        arrayBuffer: () =>
          encoder.encode(
            JSON.stringify({ jsonrpc: "2.0", id: asked.id, result }),
          ).buffer,
      } as unknown as Response;
    }) as typeof globalThis.fetch;

    const backend = await createWasmBackend({
      chainId: 1,
      wasm: compiledModule,
      fork: { url: "https://copy.invalid", blockNumber: 16 },
      fetch: mockFetch,
    });
    try {
      const balance = await rpcJson<string>(backend, "eth_getBalance", [
        "0x2222222222222222222222222222222222222222",
        "latest",
      ]);
      expect(balance.error).toBeUndefined();
      expect(balance.result).toBe("0x1234");
      expect(seenMethods.length).toBeGreaterThan(0);
    } finally {
      backend.destroy();
    }
  });

  it("cleans up cleanly on destroy()/close(), rejects post-close calls, aborts inflight fetches, and supports repeated lifecycles", async () => {
    // 1. Idempotent destroy() and close(), post-close rejection.
    const backend = await createWasmBackend(compiledModule, { chainId: 1 });
    expect((await rpcJson<string>(backend, "eth_chainId")).result).toBe("0x1");
    backend.destroy();
    backend.destroy();
    backend.close();
    expect(() =>
      backend.rpc('{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}'),
    ).toThrow("ZEVM backend is closed");

    // 2. Repeated instantiate -> RPC -> destroy cycles (checks scratch/handle cleanup).
    for (let i = 0; i < 10; i += 1) {
      const instance = await createWasmBackend(compiledModule, {
        chainId: i + 1,
      });
      const res = await rpcJson<string>(instance, "eth_chainId");
      expect(res.result).toBe(`0x${(i + 1).toString(16)}`);
      instance.destroy();
    }

    // 3. Closing while a fork fetch is inflight aborts the fetch signal and rejects the RPC.
    let capturedSignal: AbortSignal | undefined;
    let notifyFetchStarted: (() => void) | undefined;
    const fetchStarted = new Promise<void>((resolve) => {
      notifyFetchStarted = resolve;
    });
    const hangingFetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      notifyFetchStarted?.();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason ?? new Error("aborted")),
          { once: true },
        );
      });
    }) as typeof globalThis.fetch;

    const forked = await createWasmBackend({
      chainId: 1,
      wasm: compiledModule,
      fork: { url: "https://copy.invalid", blockNumber: 1 },
      fetch: hangingFetch,
    });
    const pending = forked.rpc(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_getBalance",
        params: ["0x3333333333333333333333333333333333333333", "latest"],
      }),
    );
    expect(pending).toBeInstanceOf(Promise);
    await fetchStarted;
    forked.destroy();
    await expect(pending).rejects.toThrow("ZEVM backend is closed");
    expect(capturedSignal?.aborted).toBe(true);
  });

  it("validates backend options and rpc input strictly", async () => {
    await expect(
      createWasmBackend({ chainId: 0, wasm: compiledModule }),
    ).rejects.toThrow(RangeError);
    await expect(
      createWasmBackend({
        fork: { url: "file:///etc/passwd" },
        wasm: compiledModule,
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      createWasmBackend({
        fork: { url: "https://copy.invalid", blockNumber: -1 },
        wasm: compiledModule,
      }),
    ).rejects.toThrow(RangeError);

    const backend = await createWasmBackend(compiledModule);
    try {
      expect(() => backend.rpc(123 as unknown as string)).toThrow(TypeError);
    } finally {
      backend.destroy();
    }
  });
});
