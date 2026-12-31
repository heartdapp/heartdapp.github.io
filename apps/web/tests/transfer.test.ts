import { contracts, tokenList } from "@heartdapp/contracts";
import { describe, expect, it } from "vitest";
import {
  balancesOf,
  chainsOf,
  parseAmount,
  recipientProblem,
  tidyAmount,
} from "../src/lib/transfer";
import type { ChainSnapshot } from "../src/lib/valuation";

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

  it("leaves out chains that hold none", () => {
    expect(balancesOf([snapshot(1, 5n)], "HEX")).toEqual([]);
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

  it("refuses the sender, the zero address and every contract the site knows", () => {
    expect(recipientProblem(me, me)).toBe("recipientSelf");
    const known = [...tokenList.tokens, ...contracts].map((c) => c.address);
    known.push("0x0000000000000000000000000000000000000000");
    for (const address of known) {
      expect(recipientProblem(address, me)).toBe("recipientContract");
    }
  });
});
