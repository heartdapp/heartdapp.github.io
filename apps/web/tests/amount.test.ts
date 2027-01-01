import { describe, expect, it } from "vitest";
import {
  amountText,
  amountValue,
  NO_AMOUNT,
  pressAmount,
  testAmount,
  typeAmount,
} from "../src/lib/amount";

type Units = Parameters<typeof pressAmount>[2];
const hex: Units = { decimals: 8, price: undefined };
const ether: Units = { decimals: 18, price: undefined };
const inDollars = (decimals: number, price: number): Units => ({
  decimals,
  price,
});
const press = (keys: string, units = hex) =>
  [...keys].reduce(
    (text, key) => pressAmount(text, key === "<" ? "delete" : key, units),
    "0",
  );

describe("the keypad", () => {
  it.each([
    ["25", "25"],
    ["007", "7"],
    [".5", "0.5"],
    ["1.2.3", "1.23"],
    ["12<", "1"],
    ["1<<<", "0"],
    ["1.<", "1"],
    ["1.123456789", "1.12345678"],
  ])("reads %s as %s", (keys, text) => {
    expect(press(keys)).toBe(text);
  });

  it("stops at cents for dollars, and at what a token can have", () => {
    expect(press("1.239", inDollars(8, 2))).toBe("1.23");
    expect(press("1.1234567", { decimals: 6, price: undefined })).toBe(
      "1.123456",
    );
  });

  it("caps significant digits at 15 so float64 display matches exact parseUnits", () => {
    expect(press("999999999999999", hex)).toBe("999999999999999");
    expect(press("9999999999999999", hex)).toBe("999999999999999");
    expect(typeAmount("0", "10000000000000001", hex)).toBe("0");
    expect(typeAmount("0", "10000000000.12345678", hex)).toBe("0");
    expect(typeAmount("0", "10000000000.1234", hex)).toBe("10000000000.1234");
  });

  it("never blocks deleting characters from >15-digit Max or flipped amounts", () => {
    const com: Units = { decimals: 12, price: undefined };
    expect(typeAmount("1742383328093733.2", "1742383328093733.", com)).toBe(
      "1742383328093733.",
    );
    expect(typeAmount("1742383328093733.", "1742383328093733", com)).toBe(
      "1742383328093733",
    );
    expect(typeAmount("1742383328093733", "174238332809373", com)).toBe(
      "174238332809373",
    );
    expect(typeAmount("89664702574508.72", "89664702574508.7", com)).toBe(
      "89664702574508.7",
    );
  });
});

describe("typing and pasting", () => {
  it.each([
    ["0", "05", "5"],
    ["1", "1,", "1."],
    ["0", "1,5", "1.5"],
    ["0", "$1,234.56", "1234.56"],
    ["0", "1.234,56", "1234.56"],
    ["0", "1\u202f234,56\u00a0$", "1234.56"],
    ["0", "$\u00a01.234,56", "1234.56"],
    ["0", "\u200f1,234.56\u00a0US$", "1234.56"],
    ["0", "1,23,456.78", "123456.78"],
    ["0", "1,000,000", "1000000"],
    ["0", "1.000.000", "1000000"],
    ["0", " 12 000 ", "12000"],
    ["12", "", "0"],
  ])("turns %s into %s as %s", (before, typed, text) => {
    expect(typeAmount(before, typed, hex)).toBe(text);
  });

  it.each(["1,000", "abc", "1e5", "-3", "1.2.3"])(
    "keeps what was there instead of guessing at %s",
    (typed) => {
      expect(typeAmount("7", typed, hex)).toBe("7");
    },
  );
});

describe("an amount's value", () => {
  it("is exact when it was filled in", () => {
    const balance = 1_884_200_000_000_000_001n;
    expect(amountValue({ text: "0", exact: balance }, ether)).toBe(balance);
    expect(amountText(balance, ether)).toBe("1.8842");
    expect(amountText(250_000_000n, inDollars(8, 1))).toBe("2.50");
    // Never more than there is.
    expect(amountText(199_900_000n, inDollars(8, 1))).toBe("1.99");
  });

  it("comes from dollars at the token's price", () => {
    expect(amountValue({ text: "25" }, inDollars(6, 1))).toBe(25_000_000n);
    expect(amountValue({ text: "10" }, inDollars(8, 0.0005))).toBe(
      2_000_000_000_000n,
    );
    expect(amountValue(NO_AMOUNT, inDollars(8, 0.0005))).toBe(0n);
    expect(amountValue({ text: "10" }, inDollars(8, 0))).toBe(0n);
  });

  it.each([
    [18, 1644.37],
    [8, 0.000382],
    [12, 2.88e-13],
    [18, 4.8e-6],
  ])(
    "reads the same dollars back with %d decimals at $%d",
    (decimals, price) => {
      const units = inDollars(decimals, price);
      for (const text of ["0.01", "1", "24.99", "25", "1234.56"])
        expect(amountText(amountValue({ text }, units), units)).toBe(text);
    },
  );
  it("never emits scientific notation or throws on huge USD amounts or extreme prices", () => {
    // 22-digit USD input (>= 1e21) must not crash parseUnits.
    expect(
      amountValue({ text: "1000000000000000000000" }, inDollars(6, 1)),
    ).toBe(10n ** 27n);
    // Low-price token (COM ~ 2.88e-13) with 10-digit USD input exceeds 1e21 tokens.
    expect(
      amountValue({ text: "1000000000" }, inDollars(12, 2.88e-13)),
    ).toBeGreaterThan(0n);
    // Non-finite prices return 0n / "0" safely.
    expect(amountValue({ text: "10" }, inDollars(8, Number.NaN))).toBe(0n);
    expect(
      amountValue({ text: "10" }, inDollars(8, Number.POSITIVE_INFINITY)),
    ).toBe(0n);
    // Huge exact bigint in amountText must not emit "2e+21".
    const huge = amountText(10n ** 36n, inDollars(18, 2000));
    expect(huge).not.toMatch(/[eE]/);
    expect(huge).toMatch(/^\d+$/);
  });

  it("truncates excess fractional digits in units mode instead of rounding half-up", () => {
    expect(
      amountValue({ text: "0.12345678" }, { decimals: 6, price: undefined }),
    ).toBe(123_456n);
  });
});

describe("a test amount", () => {
  it("is about a dollar, or a hundredth of a small balance", () => {
    expect(testAmount(500_000_000n, inDollars(6, 1))).toBe(1_000_000n);
    expect(testAmount(5_000_000n, inDollars(6, 1))).toBe(50_000n);
    expect(testAmount(5_000_000n, { decimals: 6, price: undefined })).toBe(
      50_000n,
    );
  });

  it("is never less than the bridge takes, and never exceeds balance", () => {
    expect(testAmount(5_000_000n, inDollars(6, 1), 60_000n)).toBe(60_000n);
    expect(testAmount(50_000n, inDollars(6, 1), 60_000n)).toBe(0n);
    expect(testAmount(0n, inDollars(6, 1))).toBe(0n);
  });

  it("handles dust balances and extreme prices without falling back to 1% or crashing", () => {
    expect(testAmount(50n, { decimals: 6, price: undefined })).toBe(1n);
    // Extreme high price where $1 < 1 smallest unit clamps to 1n instead of falling back to 1% of balance.
    expect(testAmount(500_000_000n, inDollars(6, 1e9))).toBe(1n);
    // Extreme low price does not crash parseUnits.
    expect(testAmount(500_000_000n, inDollars(6, 1e-25))).toBe(5_000_000n);
  });
});
