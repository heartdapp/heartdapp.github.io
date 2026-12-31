import { describe, expect, it } from "vitest";
import {
  decimalsIn,
  isSlippage,
  pressKey,
  SLIPPAGE_PRESETS,
} from "../src/lib/slippage";
import { minimumOf } from "../src/lib/swap";

describe("slippage", () => {
  it("validates slippage bounds and decimal precision", () => {
    for (const preset of SLIPPAGE_PRESETS)
      expect(isSlippage(preset)).toBe(true);
    expect(isSlippage("0")).toBe(true);
    expect(isSlippage("50")).toBe(true);
    expect(isSlippage("0.0001")).toBe(true);

    for (const bad of [
      "",
      "-0.5",
      "50.0001",
      "51",
      "0.",
      ".5",
      "0.12345",
      "NaN",
      "Infinity",
      "abc",
    ]) {
      expect(isSlippage(bad), bad).toBe(false);
    }
  });

  it("edits keypad entries cleanly and ignores invalid keys", () => {
    expect(pressKey("0", "5")).toBe("5");
    expect(pressKey("0", ".")).toBe("0.");
    expect(pressKey("0.5", "delete")).toBe("0.");
    expect(pressKey("0.5", "a")).toBe("0.5");
    expect(pressKey("49", "5")).toBe("50");
    expect(pressKey("0.1234", "5")).toBe("0.1234");
    expect(decimalsIn("1.234")).toBe(3);
  });

  it("enforces valid slippage in minimumOf", () => {
    expect(() => minimumOf(1_000_000n, "NaN")).toThrow("Invalid slippage");
    expect(() => minimumOf(1_000_000n, "-1")).toThrow("Invalid slippage");
    expect(() => minimumOf(1_000_000n, "50.1")).toThrow("Invalid slippage");
    expect(() => minimumOf(1_000_000n, "0.")).toThrow("Invalid slippage");
    expect(() => minimumOf(-1n, "0.5")).toThrow("non-negative");
  });
});
