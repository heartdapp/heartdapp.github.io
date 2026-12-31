import { readdirSync, readFileSync } from "node:fs";
import {
  getBlock,
  getConnection,
  multicall,
  readContract,
  sendTransaction,
  simulateContract,
  switchChain,
  writeContract,
} from "@wagmi/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { allow } from "../src/lib/allowance";
import { BRIDGE_ROUTES, sendBridge } from "../src/lib/bridge";
import { DEMO_ACCOUNT, DEMO_RECIPIENT } from "../src/lib/demo";
import { sendAction } from "../src/lib/stake-actions";
import { EXCHANGES, poolsOf, sendSwap } from "../src/lib/swap";
import { sendToken } from "../src/lib/transfer";
import { config as live } from "../src/lib/wagmi";
import * as wallet from "../src/lib/wallet";
import { createMockConfig } from "../src/mock/config";

vi.mock("@wagmi/core", () => ({
  getBlock: vi.fn(),
  getConnection: vi.fn(),
  multicall: vi.fn(),
  readContract: vi.fn(),
  sendTransaction: vi.fn(),
  simulateContract: vi.fn(),
  switchChain: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  writeContract: vi.fn(),
}));

const nothing = async () => null;
const mock = createMockConfig(DEMO_ACCOUNT, { 1: nothing, 369: nothing });
const HASH = `0x${"12".repeat(32)}` as const;
const asked = [writeContract, sendTransaction, switchChain];

beforeEach(() => {
  vi.resetAllMocks();
  // All goes well up to the wallet, which is on the other chain.
  vi.mocked(getConnection).mockReturnValue({ chainId: 1 } as never);
  vi.mocked(getBlock).mockResolvedValue({ timestamp: 1_000n } as never);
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
  it("never reaches the wallet in Live", async () => {
    await expect(send(live)).rejects.toThrow("read-only");
    for (const call of asked) expect(call).not.toHaveBeenCalled();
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

it("tells Live from Demo", () => {
  expect(wallet.canSend(live)).toBe(false);
  expect(wallet.canSend(mock)).toBe(true);
});

it("is the only way to the wallet", () => {
  const src = new URL("../src/", import.meta.url);
  // useSwitchChain is fine: it changes the wallet's network, and sends nothing.
  const sending =
    /\b(use)?(write\w*|send(Raw)?(Transaction|Calls)\w*|deployContract|sign(Message|TypedData|Transaction)|(get|create)WalletClient|getConnectorClient|walletClient|connectorClient)\b|(?<!use)\bswitchChain\b/i;
  const around = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((path) => /\.tsx?$/.test(path) && path !== "lib/wallet.ts")
    // The mock chains only ever get what stays in the page.
    .filter((path) => !path.startsWith("mock/"))
    .filter((path) => {
      const code = readFileSync(new URL(path, src), "utf8");
      const imports = code.matchAll(
        /import\s([^;]*?)\sfrom\s"(@?wagmi[^"]*|viem[^"]*)"/g,
      );
      return (
        /["'`](eth_send|eth_sign|personal_sign|wallet_send)/.test(code) ||
        [...imports].some(
          ([, names = ""]) => sending.test(names) || names.includes("* as"),
        )
      );
    });
  expect(around).toEqual([]);
});
