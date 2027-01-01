import { readdirSync, readFileSync } from "node:fs";
import {
  estimateGas,
  getBlock,
  getBytecode,
  getConnection,
  multicall,
  readContract,
  sendTransaction,
  simulateContract,
  switchChain,
  waitForTransactionReceipt,
  writeContract,
} from "@wagmi/core";
import { erc20Abi, numberToHex, parseGwei } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { allow } from "../src/lib/allowance";
import { BRIDGE_ROUTES, sendBridge } from "../src/lib/bridge";
import { DEMO_ACCOUNT, DEMO_RECIPIENT } from "../src/lib/demo";
import { sendAction } from "../src/lib/stake-actions";
import { EXCHANGES, poolsOf, sendSwap } from "../src/lib/swap";
import { confirmTransaction, sendToken } from "../src/lib/transfer";
import { config as live } from "../src/lib/wagmi";
import * as wallet from "../src/lib/wallet";
import { createMockConfig } from "../src/mock/config";

vi.mock("@wagmi/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@wagmi/core")>();
  return {
    ...actual,
    estimateGas: vi.fn(),
    getBlock: vi.fn(),
    getBytecode: vi.fn(),
    getConnection: vi.fn(),
    multicall: vi.fn(),
    readContract: vi.fn(),
    sendTransaction: vi.fn(),
    simulateContract: vi.fn(),
    switchChain: vi.fn(),
    waitForTransactionReceipt: vi.fn(),
    writeContract: vi.fn(),
  };
});

const nothing = async () => null;
const mock = createMockConfig(DEMO_ACCOUNT, { 1: nothing, 369: nothing });
const HASH = `0x${"12".repeat(32)}` as const;
const ONCHAIN_HASH = `0x${"34".repeat(32)}` as const;
const OTHER_ACCOUNT = "0x9999999999999999999999999999999999999999" as const;

beforeEach(() => {
  vi.resetAllMocks();
  // All goes well up to the wallet, which is on the other chain.
  vi.mocked(getConnection).mockReturnValue({
    chainId: 1,
    address: DEMO_ACCOUNT,
    status: "connected",
  } as never);
  vi.mocked(estimateGas).mockResolvedValue(21_000n as never);
  vi.mocked(getBlock).mockResolvedValue({ timestamp: 1_000n } as never);
  vi.mocked(getBytecode).mockResolvedValue(undefined as never);
  vi.mocked(readContract).mockResolvedValue((10n ** 30n) as never);
  vi.mocked(multicall).mockResolvedValue([] as never);
  vi.mocked(simulateContract).mockResolvedValue({
    request: {},
    result: true,
  } as never);
  vi.mocked(writeContract).mockResolvedValue(HASH);
  vi.mocked(sendTransaction).mockResolvedValue(HASH);
});

const route = BRIDGE_ROUTES.find(({ from }) => from === 369);
if (!route) throw new Error("No route");
const held = {
  chainId: 369 as const,
  symbol: "PLS",
  balance: 10n,
  decimals: 18,
  token: undefined,
};
const pulseX = EXCHANGES.find(({ name }) => name === "PulseX");
const [pool] = pulseX ? poolsOf(pulseX) : [];
if (!pulseX || !pool) throw new Error("No pool");
const [token0, token1] = pool.tokens;
const quote = {
  chainId: 369 as const,
  exchange: pulseX,
  hops: [{ pool, from: token0, to: token1 }],
  from: { ...held, token: token0 },
  to: { ...held, token: token1 },
  amountIn: 5n,
  amountOut: 4n,
  fee: 0.0029,
  impact: 0,
};
const transfer = { from: DEMO_ACCOUNT, to: DEMO_RECIPIENT, value: 5n, held };

/** Everything the site can send, up to where the wallet is asked. */
const sends: Record<string, (config: typeof live) => Promise<unknown>> = {
  "a coin": (config) => sendToken(config, transfer),
  "a token": (config) =>
    sendToken(config, { ...transfer, held: { ...held, token: route.token } }),
  "a token over the bridge": (config) =>
    sendBridge(config, { ...transfer, route }, () => {}),
  "a stake": (config) =>
    sendAction(config, DEMO_ACCOUNT, {
      type: "stake",
      chainId: 369,
      symbol: "DECI",
      amount: 5n,
    }),
  "a swap": (config) => sendSwap(config, DEMO_ACCOUNT, { quote, minimum: 3n }),
  "an approval": (config) => {
    vi.mocked(readContract).mockResolvedValueOnce(0n as never);
    return allow(
      config,
      DEMO_ACCOUNT,
      { chainId: 369, token: route.token, spender: DEMO_RECIPIENT, amount: 5n },
      () => {},
    );
  },
};

describe.each(Object.entries(sends))("sending %s", (_, send) => {
  it("reaches the wallet through the gateway in Live", async () => {
    await send(live);
    expect(switchChain).toHaveBeenCalledOnce();
    expect(
      vi.mocked(writeContract).mock.calls.length +
        vi.mocked(sendTransaction).mock.calls.length,
    ).toBe(1);
  });

  it("works in Demo", async () => {
    await send(mock as typeof live);
    expect(switchChain).toHaveBeenCalledOnce();
    expect(
      vi.mocked(writeContract).mock.calls.length +
        vi.mocked(sendTransaction).mock.calls.length,
    ).toBe(1);
  });
});

it("gives a swap 20 minutes by the chain's time, whatever this computer's is", async () => {
  await sendSwap(mock as typeof live, DEMO_ACCOUNT, { quote, minimum: 3n });
  const [, call] = vi.mocked(simulateContract).mock.calls[0] ?? [];
  expect(call?.functionName).toBe("multicall");
  expect(call?.args?.[0]).toBe(1_000n + 20n * 60n);
});

it("enables sends in both Live and Demo", () => {
  expect(wallet.canSend(live)).toBe(true);
  expect(wallet.canSend(mock)).toBe(true);
});

it("requests Live signing methods in WalletConnect while never requesting legacy eth_sign", () => {
  expect(wallet.WALLETCONNECT_METHODS).not.toContain("eth_sign");
  expect(wallet.WALLETCONNECT_METHODS).toContain("eth_accounts");
  expect(wallet.WALLETCONNECT_METHODS).toContain("eth_sendTransaction");
  expect(wallet.WALLETCONNECT_METHODS).toContain("eth_signTypedData_v4");
  expect(wallet.WALLETCONNECT_METHODS).toContain("personal_sign");
});

it("refuses sends whose explicit account does not match the active connected wallet", async () => {
  await expect(
    wallet.writeContract(mock, {
      account: OTHER_ACCOUNT,
      chainId: 369,
      address: route.token,
      abi: erc20Abi,
      functionName: "transfer",
      args: [DEMO_RECIPIENT, 5n],
    }),
  ).rejects.toThrow("connected wallet");

  await expect(
    wallet.sendTransaction(mock, {
      account: OTHER_ACCOUNT,
      chainId: 1,
      to: DEMO_RECIPIENT,
      value: 5n,
    }),
  ).rejects.toThrow("connected wallet");

  await expect(wallet.switchTo(mock, 369, OTHER_ACCOUNT)).rejects.toThrow(
    "connected wallet",
  );
  expect(writeContract).not.toHaveBeenCalled();
  expect(sendTransaction).not.toHaveBeenCalled();

  // Case-insensitive match with the active account succeeds.
  await wallet.sendTransaction(mock, {
    account: DEMO_ACCOUNT.toLowerCase() as typeof DEMO_ACCOUNT,
    chainId: 1,
    to: DEMO_RECIPIENT,
    value: 5n,
  });
  expect(sendTransaction).toHaveBeenCalledOnce();
});

it("attaches PulseChain EIP-1559 fees and buffered gas to PulseChain sends only", async () => {
  const pulsechainRpc = vi.fn(async ({ method }: { method: string }) => {
    if (method === "eth_getBlockByNumber") {
      return {
        number: "0x1b21f61",
        hash: `0x${"ab".repeat(32)}`,
        parentHash: `0x${"cd".repeat(32)}`,
        timestamp: "0x6b36d13c",
        gasLimit: numberToHex(45_000_000n),
        gasUsed: "0x1500000",
        baseFeePerGas: numberToHex(parseGwei("500000")),
        transactions: [],
      };
    }
    if (method === "eth_feeHistory") {
      return {
        oldestBlock: "0x1b21f4d",
        baseFeePerGas: Array(21).fill(numberToHex(parseGwei("500000"))),
        gasUsedRatio: Array(20).fill(0.7),
        reward: Array(20).fill([numberToHex(parseGwei("40000"))]),
      };
    }
    if (method === "eth_estimateGas") return numberToHex(100_000n);
    return null;
  });
  const mainnetRpc = vi.fn(nothing);
  const priced = createMockConfig(DEMO_ACCOUNT, {
    1: mainnetRpc,
    369: pulsechainRpc,
  });

  await wallet.writeContract(priced, {
    account: DEMO_ACCOUNT,
    chainId: 369,
    address: route.token,
    abi: erc20Abi,
    functionName: "transfer",
    args: [DEMO_RECIPIENT, 5n],
  });
  expect(writeContract).toHaveBeenLastCalledWith(
    priced,
    expect.objectContaining({
      chainId: 369,
      gas: 130_000n,
      maxPriorityFeePerGas: parseGwei("46000"),
      maxFeePerGas: parseGwei("1046000"),
    }),
  );

  await wallet.sendTransaction(priced, {
    account: DEMO_ACCOUNT,
    chainId: 1,
    to: DEMO_RECIPIENT,
    value: 5n,
  });
  expect(sendTransaction).toHaveBeenLastCalledWith(priced, {
    account: DEMO_ACCOUNT,
    chainId: 1,
    to: DEMO_RECIPIENT,
    value: 5n,
  });
  expect(mainnetRpc).not.toHaveBeenCalled();
});

describe("Safe connector support", () => {
  it("omits PulseChain gas injection for Safe connectors so safeTxGas stays zero", async () => {
    const pulsechainRpc = vi.fn(async ({ method }: { method: string }) => {
      if (method === "eth_getBlockByNumber") {
        return {
          number: "0x1b21f61",
          hash: `0x${"ab".repeat(32)}`,
          parentHash: `0x${"cd".repeat(32)}`,
          timestamp: "0x6b36d13c",
          gasLimit: numberToHex(45_000_000n),
          gasUsed: "0x1500000",
          baseFeePerGas: numberToHex(parseGwei("500000")),
          transactions: [],
        };
      }
      if (method === "eth_feeHistory") {
        return {
          oldestBlock: "0x1b21f4d",
          baseFeePerGas: Array(21).fill(numberToHex(parseGwei("500000"))),
          gasUsedRatio: Array(20).fill(0.7),
          reward: Array(20).fill([numberToHex(parseGwei("40000"))]),
        };
      }
      if (method === "eth_estimateGas") return numberToHex(100_000n);
      return null;
    });
    const priced = createMockConfig(DEMO_ACCOUNT, {
      1: nothing,
      369: pulsechainRpc,
    });
    vi.mocked(getConnection).mockReturnValue({
      chainId: 369,
      address: DEMO_ACCOUNT,
      status: "connected",
      connector: { type: "safe" },
    } as never);
    expect(wallet.isSafeConnector(priced)).toBe(true);

    await wallet.writeContract(priced, {
      account: DEMO_ACCOUNT,
      chainId: 369,
      address: route.token,
      abi: erc20Abi,
      functionName: "transfer",
      args: [DEMO_RECIPIENT, 5n],
    });
    const [, sent] = vi.mocked(writeContract).mock.calls.at(-1) ?? [];
    expect((sent as { gas?: bigint })?.gas).toBeUndefined();
    expect(
      pulsechainRpc.mock.calls.some(
        ([arg]) => (arg as { method: string }).method === "eth_estimateGas",
      ),
    ).toBe(false);
  });

  it("resolves safeTxHash to the on-chain txHash via Safe provider instead of hanging on public RPC", async () => {
    const request = vi.fn(async ({ method }: { method: string }) => {
      if (method === "wallet_getCallsStatus") {
        return {
          status: 200,
          receipts: [{ transactionHash: ONCHAIN_HASH, status: "0x1" }],
        };
      }
      return null;
    });
    vi.mocked(getConnection).mockReturnValue({
      chainId: 1,
      address: DEMO_ACCOUNT,
      status: "connected",
      connector: { type: "safe", getProvider: async () => ({ request }) },
    } as never);

    const onHash = vi.fn();
    await confirmTransaction(mock, { chainId: 1, hash: HASH }, onHash);
    expect(onHash).toHaveBeenCalledWith(ONCHAIN_HASH);
    expect(waitForTransactionReceipt).not.toHaveBeenCalled();
  });

  it("falls back to Safe provider eth_getTransactionReceipt and throws on Safe cancellation", async () => {
    const request = vi.fn(async ({ method }: { method: string }) => {
      if (method === "wallet_getCallsStatus") {
        throw new Error("not implemented");
      }
      if (method === "eth_getTransactionReceipt") {
        return { transactionHash: ONCHAIN_HASH, status: "0x1" };
      }
      return null;
    });
    vi.mocked(getConnection).mockReturnValue({
      chainId: 1,
      address: DEMO_ACCOUNT,
      status: "connected",
      connector: { type: "safe", getProvider: async () => ({ request }) },
    } as never);

    const onHash = vi.fn();
    await confirmTransaction(mock, { chainId: 1, hash: HASH }, onHash);
    expect(onHash).toHaveBeenCalledWith(ONCHAIN_HASH);

    const cancelled = vi.fn(async () => ({ status: 400 }));
    vi.mocked(getConnection).mockReturnValue({
      chainId: 1,
      address: DEMO_ACCOUNT,
      status: "connected",
      connector: {
        type: "safe",
        getProvider: async () => ({ request: cancelled }),
      },
    } as never);
    await expect(
      confirmTransaction(mock, { chainId: 1, hash: HASH }, vi.fn()),
    ).rejects.toThrow("cancelled");
  });
});

/** Static guard helper verifying no source file bypasses `lib/wallet.ts` to reach a live wallet. */
function findWalletGuardViolations(path: string, code: string): string[] {
  if (path === "lib/wallet.ts") return [];
  const violations: string[] = [];

  // useSwitchChain is fine: it changes the wallet's network, and sends nothing.
  const sending =
    /\b(use)?(write\w*|send(Raw)?(Transaction|Calls)\w*|deployContract|sign(Message|TypedData|Transaction|Authorization)|(get|create)WalletClient|getConnectorClient|walletClient|connectorClient|walletActions|createClient)\b|(?<!use)\bswitchChain\b/i;

  const wagmiViemImports = code.matchAll(
    /(?:import|export)\s+([\s\S]*?)\s+from\s+["'](@?wagmi[^"']*|viem[^"']*)["']/g,
  );
  for (const [, names = "", mod = ""] of wagmiViemImports) {
    // Allow TEVM-only local wallet clients in mock/{days,bridge}.ts that bind strictly to custom(chain).
    const isMockTevmClient =
      (path === "mock/days.ts" || path === "mock/bridge.ts") &&
      mod === "viem" &&
      /\bcreateWalletClient\b/.test(names) &&
      !/\b(signAuthorization|walletActions|createClient|writeContract|sendTransaction|sendRawTransaction)\b/.test(
        names,
      ) &&
      /createWalletClient\s*\(\s*\{\s*transport\b/.test(code) &&
      /\bcustom\s*\(/.test(code);
    if (isMockTevmClient) continue;
    if (sending.test(names) || names.includes("* as")) {
      violations.push(`disallowed wagmi/viem import from ${mod}`);
    }
  }

  // Block raw signing/sending RPC method strings outside internal TEVM mock handlers
  // (wagmi.ts may reference wallet_requestPermissions solely inside its read-only allowlist).
  const rpcMethods =
    path === "lib/wagmi.ts"
      ? /["'`](eth_send|eth_sign|personal_sign|personal_send|wallet_send|wallet_grantPermissions)/
      : /["'`](eth_send|eth_sign|personal_sign|personal_send|wallet_send|wallet_grantPermissions|wallet_requestPermissions)/;
  const mockRpcAllowed = new Set([
    "mock/bridge.ts",
    "mock/chain.ts",
    "mock/chain-worker.mjs",
    "mock/config.ts",
    "mock/worker.ts",
  ]);
  if (rpcMethods.test(code) && !mockRpcAllowed.has(path)) {
    violations.push("raw signing/sending RPC method string");
  }

  // Block third-party wallet SDKs everywhere and owned wallet connectors outside setup files.
  const thirdPartySdk = /["'`](@safe-global\/|@walletconnect\/|@coinbase\/)/g;
  for (const match of code.matchAll(thirdPartySdk)) {
    violations.push(`direct wallet SDK reference: ${match[1]}`);
  }
  const ownedWalletSdk =
    /["'`](@heartdapp\/(?:safe|walletconnect|coinbase-wallet))\b/g;
  for (const match of code.matchAll(ownedWalletSdk)) {
    const sdk = match[1];
    if (path === "lib/walletconnect.ts" && sdk === "@heartdapp/walletconnect")
      continue;
    if (path === "lib/wagmi.ts") continue;
    violations.push(`direct wallet SDK reference: ${sdk}`);
  }

  // Block dynamic import(...) except explicitly allowlisted non-sending lazy chunks.
  const dynamicImports = code.matchAll(/\bimport\s*\(([\s\S]*?)\)/g);
  for (const [, arg = ""] of dynamicImports) {
    const trimmed = arg.trim();
    if (
      path === "components/scan-panel.tsx" &&
      trimmed === '"@heartdapp/qr/decode"'
    )
      continue;
    if (
      path === "lib/walletconnect.ts" &&
      trimmed === '"@heartdapp/walletconnect"'
    )
      continue;
    violations.push(`dynamic import(${trimmed})`);
  }

  // Block raw provider access outside connector setup, read-only provider guard, WalletConnect session resume, and demo connector definition.
  if (/\bgetProvider\s*\(/.test(code)) {
    const allowedGetProvider =
      path === "lib/wagmi.ts" ||
      path === "lib/walletconnect.ts" ||
      path === "components/wallet-session.tsx" ||
      (path === "mock/config.ts" && !/\.getProvider\s*\(/.test(code));
    if (!allowedGetProvider) violations.push("getProvider call");
  }

  // Block direct window.ethereum / globalThis.ethereum / self.ethereum / EIP-6963 announce access everywhere.
  if (
    /\b(window|globalThis|self)\s*(\?\.|\.|\[["'`])ethereum\b/.test(code) ||
    /eip6963:announceProvider/.test(code)
  ) {
    violations.push("direct ethereum / EIP-6963 provider access");
  }

  return violations;
}

it("is the only way to the wallet", () => {
  const roots = [
    { prefix: "", url: new URL("../src/", import.meta.url) },
    { prefix: "docs/", url: new URL("../../docs/src/", import.meta.url) },
  ];
  const around = roots.flatMap(({ prefix, url }) =>
    readdirSync(url, { recursive: true, encoding: "utf8" })
      .filter((path) => /\.(tsx?|mjs|cjs|js|astro)$/.test(path))
      .flatMap((path) => {
        const code = readFileSync(new URL(path, url), "utf8");
        const found = findWalletGuardViolations(`${prefix}${path}`, code);
        return found.length ? [`${prefix}${path}: ${found.join(", ")}`] : [];
      }),
  );
  expect(around).toEqual([]);
});

it("catches static-guard bypass patterns across .ts, .astro, and mock/", () => {
  expect(
    findWalletGuardViolations(
      "lib/evil.ts",
      'import { signAuthorization } from "viem/actions";',
    ),
  ).not.toEqual([]);
  expect(
    findWalletGuardViolations(
      "lib/evil.ts",
      'import { createClient, walletActions } from "viem";',
    ),
  ).not.toEqual([]);
  expect(
    findWalletGuardViolations(
      "lib/evil.ts",
      'const mod = await import("@wagmi/core");',
    ),
  ).not.toEqual([]);
  expect(
    findWalletGuardViolations(
      "lib/evil.ts",
      'import SafeAppsSDK from "@safe-global/safe-apps-sdk";',
    ),
  ).not.toEqual([]);
  expect(
    findWalletGuardViolations(
      "lib/evil.ts",
      "const p = await connector.getProvider();",
    ),
  ).not.toEqual([]);
  expect(
    findWalletGuardViolations(
      "pages/index.astro",
      "<script>window.ethereum.request({ method: 'eth_sendTransaction' })</script>",
    ),
  ).not.toEqual([]);
  expect(
    findWalletGuardViolations(
      "mock/evil.ts",
      'import { writeContract } from "@wagmi/core";',
    ),
  ).not.toEqual([]);
  expect(
    findWalletGuardViolations(
      "lib/evil.mjs",
      "self.ethereum.request({ method: 'eth_accounts' });",
    ),
  ).not.toEqual([]);
  expect(
    findWalletGuardViolations(
      "docs/evil.astro",
      'window.addEventListener("eip6963:announceProvider", handler);',
    ),
  ).not.toEqual([]);
});
