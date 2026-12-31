import { describe, expect, it } from "vitest";
import { messages } from "../src/i18n";
import { en, type MessageKey } from "../src/i18n/en";
import { isSlippage, pressKey } from "../src/lib/slippage";

describe("messages", () => {
  it("keep the same placeholders in every language", () => {
    const placeholders = (text: string) =>
      [...(text.match(/\{\w+\}/g) ?? [])].sort() ?? [];
    for (const translated of Object.values(messages)) {
      for (const key of Object.keys(en) as MessageKey[]) {
        expect(translated[key]).not.toBe("");
        expect(placeholders(translated[key])).toEqual(placeholders(en[key]));
      }
    }
  });
});

describe("pressKey", () => {
  const type = (keys: string[], start = "0") => keys.reduce(pressKey, start);

  it("builds a percentage", () => {
    expect(type(["1", ".", "2", "5"])).toBe("1.25");
    expect(type([".", "5"])).toBe("0.5");
    expect(type([".", "."])).toBe("0.");
    expect(type(["delete", "delete", "delete"], "0.5")).toBe("0");
  });

  it("stops at 50% and four decimals", () => {
    expect(type(["9", "9"])).toBe("50");
    expect(type(["1", "2", "3", "4", "5"], "0.")).toBe("0.1234");
  });

  it("always leaves a value that can be saved", () => {
    for (const typed of ["0", "1.", "1.0", "0.0001", "50"]) {
      expect(isSlippage(String(Number(typed)))).toBe(true);
    }
    expect(isSlippage("51")).toBe(false);
    expect(isSlippage("abc")).toBe(false);
  });
});
