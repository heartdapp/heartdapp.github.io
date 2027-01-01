import { contracts, tokenList } from "@heartdapp/contracts";
import {
  estimateGas,
  getConnection,
  readContract,
  sendTransaction,
  simulateContract,
  switchChain,
  waitForTransactionReceipt,
  writeContract,
} from "@wagmi/core";
import { getAddress, type Hash } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { allow } from "../src/lib/allowance";
import { DEMO_ACCOUNT, DEMO_RECIPIENT } from "../src/lib/demo";
import {
  balancesOf,
  CONFIRM_TIMEOUT_MS,
  chainsOf,
  confirmTransaction,
  parseAmount,
  recipientProblem,
  sendToken,
  tidyAmount,
  tokensIn,
} from "../src/lib/transfer";
import type { ChainSnapshot } from "../src/lib/valuation";
import { createMockConfig } from "../src/mock/config";

vi.mock("@wagmi/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@wagmi/core")>();
  return {
    ...actual,
    estimateGas: vi.fn(),
    getConnection: vi.fn(),
    readContract: vi.fn(),
    sendTransaction: vi.fn(),
    simulateContract: vi.fn(),
    switchChain: vi.fn(),
    waitForTransactionReceipt: vi.fn(),
    writeContract: vi.fn(),
  };
});

const addressOf = (chainId: number, symbol: string) => {
  const found = tokenList.tokens.find(
    (token) => token.chainId === chainId && token.symbol === symbol,
  );
  if (!found) throw new Error(`no ${symbol}`);
  return found.address;
};
const snapshot = (
  chainId: 1 | 369,
  native: bigint,
  balances: Record<string, bigint> = {},
): ChainSnapshot => ({
  chainId,
  native: {
    symbol: chainId === 1 ? "ETH" : "PLS",
    wrapped: addressOf(chainId, chainId === 1 ? "WETH" : "WPLS"),
    balance: native,
  },
  balances: new Map(
    Object.entries(balances).map(([symbol, value]) => [
      addressOf(chainId, symbol),
      value,
    ]),
  ),
  pools: new Map(),
});

const HASH = `0x${"11".repeat(32)}` as Hash;
const NEW_HASH = `0x${"22".repeat(32)}` as Hash;
const nothing = async () => null;
const mockConfig = createMockConfig(DEMO_ACCOUNT, { 1: nothing, 369: nothing });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getConnection).mockReturnValue({
    chainId: 1,
    address: DEMO_ACCOUNT,
    status: "connected",
  } as never);
  vi.mocked(estimateGas).mockResolvedValue(21_000n as never);
  vi.mocked(simulateContract).mockResolvedValue({
    request: {},
    result: true,
  } as never);
  vi.mocked(writeContract).mockResolvedValue(HASH);
  vi.mocked(sendTransaction).mockResolvedValue(HASH);
});

describe("parseAmount", () => {
  it("reads amounts exactly", () => {
    expect(parseAmount("1.5", 8)).toBe(150_000_000n);
    expect(parseAmount("12", 18)).toBe(12n * 10n ** 18n);
    expect(parseAmount(".5", 6)).toBe(500_000n);
    expect(parseAmount("5.", 6)).toBe(5_000_000n);
    // Too long for a floating-point number.
    expect(parseAmount("5.994012345678901234", 18)).toBe(
      5_994_012_345_678_901_234n,
    );
  });

  it("refuses anything else instead of guessing", () => {
    for (const text of ["", ".", "0", "0.0", "-1", "+1", "1e3", "0x10"]) {
      expect(parseAmount(text, 18)).toBeUndefined();
    }
    for (const text of ["1,000", "1.2.3", "1 HEX", "abc", "٣"]) {
      expect(parseAmount(text, 18)).toBeUndefined();
    }
    // One more digit than the token has, which would otherwise be rounded.
    expect(parseAmount("0.123456789", 8)).toBeUndefined();
  });
});

it("takes a comma as the decimal point only when it can't mean thousands", () => {
  expect(tidyAmount("1,")).toBe("1.");
  expect(tidyAmount("1,5")).toBe("1.5");
  expect(tidyAmount(" 12 ")).toBe("12");
  expect(tidyAmount("1,000")).toBe("1,000");
  expect(tidyAmount("1,000.50")).toBe("1,000.50");
  expect(tidyAmount("1,000,000")).toBe("1,000,000");
});

describe("balancesOf", () => {
  const own = [
    snapshot(1, 5n, { HEX: 7n, WETH: 3n }),
    snapshot(369, 9n, { HEX: 11n }),
  ];

  it("finds a token on each chain with its own address and decimals", () => {
    expect(balancesOf(own, "HEX")).toEqual([
      {
        chainId: 1,
        symbol: "HEX",
        token: addressOf(1, "HEX"),
        decimals: 8,
        balance: 7n,
      },
      {
        chainId: 369,
        symbol: "HEX",
        token: addressOf(369, "HEX"),
        decimals: 8,
        balance: 11n,
      },
    ]);
  });

  it("gives ETH and PLS no token address, and keeps WETH apart from ETH", () => {
    expect(balancesOf(own, "ETH")).toEqual([
      { chainId: 1, symbol: "ETH", decimals: 18, balance: 5n },
    ]);
    expect(balancesOf(own, "PLS")).toEqual([
      { chainId: 369, symbol: "PLS", decimals: 18, balance: 9n },
    ]);
    expect(balancesOf(own, "WETH")).toMatchObject([
      { chainId: 1, token: addressOf(1, "WETH"), balance: 3n },
    ]);
  });

  it("keeps the bridge's copies apart by contract, after the token itself", () => {
    const wallet = [
      snapshot(1, 0n, { pHEX: 2n }),
      snapshot(369, 0n, { HEX: 11n, eHEX: 4n }),
    ];
    expect(balancesOf(wallet, "HEX")).toMatchObject([
      { chainId: 369, symbol: "HEX", token: addressOf(369, "HEX") },
      { chainId: 1, symbol: "pHEX", token: addressOf(1, "pHEX"), balance: 2n },
      { chainId: 369, symbol: "eHEX", token: addressOf(369, "eHEX") },
    ]);
  });

  it("sorts native PulseChain WPLS/PLSX/INC before unprefixed bridged Ethereum copies", () => {
    const wallet = [
      snapshot(1, 0n, { WPLS: 1n, PLSX: 2n, INC: 3n, DAI: 4n, USDC: 5n }),
      snapshot(369, 0n, {
        WPLS: 10n,
        PLSX: 20n,
        INC: 30n,
        DAI: 40n,
        USDC: 50n,
      }),
    ];
    for (const symbol of ["WPLS", "PLSX", "INC"]) {
      expect(balancesOf(wallet, symbol).map(({ chainId }) => chainId)).toEqual([
        369, 1,
      ]);
    }
    for (const symbol of ["DAI", "USDC"]) {
      expect(balancesOf(wallet, symbol).map(({ chainId }) => chainId)).toEqual([
        1, 369,
      ]);
    }
  });

  it("leaves out chains that hold none", () => {
    expect(balancesOf([snapshot(1, 5n)], "HEX")).toEqual([]);
  });

  it("refuses multi-wallet snapshots with duplicate chainIds", () => {
    expect(() => tokensIn([snapshot(1, 5n), snapshot(1, 10n)])).toThrow(
      "duplicate chainId",
    );
    expect(() =>
      balancesOf([snapshot(369, 5n), snapshot(369, 10n)], "PLS"),
    ).toThrow("duplicate chainId");
  });
});

it("lists the chains a token is on", () => {
  const ids = (symbol: string) => chainsOf(symbol).map(({ id }) => id);
  expect(ids("HEX")).toEqual([1, 369]);
  expect(ids("ETH")).toEqual([1]);
  expect(ids("PLSX")).toEqual([1, 369]);
});

describe("recipientProblem", () => {
  const me = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
  const other = "0x220866B1A2219f40e72f5c628B65D54268cA3A9D";

  it("allows another wallet", () => {
    expect(recipientProblem(other, me)).toBeUndefined();
  });

  it("refuses the sender, burn addresses, proxy implementations, and every contract the site knows", () => {
    expect(recipientProblem(me, me)).toBe("recipientSelf");
    const known = [
      ...tokenList.tokens.map((c) => c.address),
      ...contracts.flatMap((c) =>
        c.implementation ? [c.address, c.implementation] : [c.address],
      ),
      "0x0000000000000000000000000000000000000000" as const,
      "0x000000000000000000000000000000000000dEaD" as const,
      "0x0000000000000000000000000000000000000369" as const,
    ];
    for (const address of known) {
      expect(recipientProblem(getAddress(address), me)).toBe(
        "recipientContract",
      );
    }
  });
});

describe("sendToken boundary guards", () => {
  const nativeHeld = {
    chainId: 1 as const,
    symbol: "ETH",
    decimals: 18,
    balance: 100n,
  };

  it("rejects zero value and invalid recipients before touching RPC or wallet", async () => {
    await expect(
      sendToken(mockConfig, {
        from: DEMO_ACCOUNT,
        to: DEMO_RECIPIENT,
        value: 0n,
        held: nativeHeld,
      }),
    ).rejects.toThrow("greater than zero");

    await expect(
      sendToken(mockConfig, {
        from: DEMO_ACCOUNT,
        to: DEMO_ACCOUNT,
        value: 10n,
        held: nativeHeld,
      }),
    ).rejects.toThrow("recipientSelf");

    await expect(
      sendToken(mockConfig, {
        from: DEMO_ACCOUNT,
        to: "0x000000000000000000000000000000000000dEaD",
        value: 10n,
        held: nativeHeld,
      }),
    ).rejects.toThrow("recipientContract");

    expect(estimateGas).not.toHaveBeenCalled();
    expect(switchChain).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it("pre-flight simulates native transfers via estimateGas before switchTo/sendTransaction", async () => {
    vi.mocked(estimateGas).mockRejectedValueOnce(
      new Error("insufficient funds"),
    );
    await expect(
      sendToken(mockConfig, {
        from: DEMO_ACCOUNT,
        to: DEMO_RECIPIENT,
        value: 100n,
        held: { ...nativeHeld, chainId: 369, symbol: "PLS" },
      }),
    ).rejects.toThrow("insufficient funds");

    expect(estimateGas).toHaveBeenCalledOnce();
    expect(switchChain).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
  });
});

describe("confirmTransaction", () => {
  it("calls onHash only on repriced, never on cancelled or replaced, and passes explicit timeout", async () => {
    vi.mocked(waitForTransactionReceipt).mockImplementationOnce(
      async (_config, params) => {
        expect(params.timeout).toBe(CONFIRM_TIMEOUT_MS);
        params.onReplaced?.({
          reason: "repriced",
          transaction: { hash: NEW_HASH },
        } as never);
        return {} as never;
      },
    );
    const onRepriced = vi.fn();
    await confirmTransaction(
      mockConfig,
      { chainId: 1, hash: HASH },
      onRepriced,
    );
    expect(onRepriced).toHaveBeenCalledWith(NEW_HASH);

    for (const reason of ["cancelled", "replaced"] as const) {
      vi.mocked(waitForTransactionReceipt).mockImplementationOnce(
        async (_config, params) => {
          params.onReplaced?.({
            reason,
            transaction: { hash: NEW_HASH },
          } as never);
          return {} as never;
        },
      );
      const onHash = vi.fn();
      await expect(
        confirmTransaction(mockConfig, { chainId: 1, hash: HASH }, onHash),
      ).rejects.toThrow("Transaction replaced");
      expect(onHash).not.toHaveBeenCalled();
    }
  });

  it("aborts cleanly when AbortSignal fires", async () => {
    const controller = new AbortController();
    vi.mocked(waitForTransactionReceipt).mockImplementationOnce(
      () => new Promise(() => {}),
    );
    const pending = confirmTransaction(
      mockConfig,
      { chainId: 1, hash: HASH },
      vi.fn(),
      { signal: controller.signal },
    );
    controller.abort(new Error("user closed drawer"));
    await expect(pending).rejects.toThrow("user closed drawer");
  });
});

describe("allow()", () => {
  const token = addressOf(1, "HEX");

  it("retries transient RPC errors in the post-confirmation polling loop instead of aborting", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(readContract)
        .mockResolvedValueOnce(0n as never) // initial check: needs approval
        .mockRejectedValueOnce(new Error("429 rate limited")) // poll 1: transient error
        .mockRejectedValueOnce(new Error("502 bad gateway")) // poll 2: transient error
        .mockResolvedValueOnce(100n as never); // poll 3: confirmed!
      vi.mocked(waitForTransactionReceipt).mockResolvedValueOnce({} as never);

      const steps: string[] = [];
      const promise = allow(
        mockConfig,
        DEMO_ACCOUNT,
        { chainId: 1, token, spender: DEMO_RECIPIENT, amount: 50n },
        (step) => steps.push(step),
      );
      await vi.advanceTimersByTimeAsync(4_000);
      await expect(promise).resolves.toBe(true);
      expect(steps).toEqual(["allow", "allowing"]);
      expect(readContract).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts before writeContract when AbortSignal is aborted", async () => {
    const controller = new AbortController();
    vi.mocked(readContract).mockResolvedValueOnce(0n as never);
    vi.mocked(simulateContract).mockImplementationOnce(async () => {
      controller.abort(new Error("cancelled"));
      return { request: {}, result: true } as never;
    });

    await expect(
      allow(
        mockConfig,
        DEMO_ACCOUNT,
        { chainId: 1, token, spender: DEMO_RECIPIENT, amount: 50n },
        vi.fn(),
        controller.signal,
      ),
    ).rejects.toThrow("cancelled");
    expect(writeContract).not.toHaveBeenCalled();
  });
});
