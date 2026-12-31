import { describe, expect, it } from "vitest";
import { messages } from "../src/i18n";
import type { Language } from "../src/i18n/languages";
import {
  dayFormat,
  dayNumbers,
  formatAmount,
  formatCompact,
  formatShare,
  formatUsd,
  rollingParts,
} from "../src/lib/format";

const AMOUNTS = [
  0, 0.000001, 0.00009999, 0.0001, 0.005, 0.01, 0.2159, 1, 3.69, 999.99994,
  999.99999, 1_000, 1_234.5678, 987_654_321.123,
];

describe("rolling numbers", () => {
  it.each([
    ["amount", formatAmount],
    ["usd", formatUsd],
    ["share", formatShare],
    ["compact", formatCompact],
  ] as const)("spells a %s the way its text does", (as, format) => {
    for (const amount of AMOUNTS) {
      const parts = rollingParts(amount, as);
      const digits = new Intl.NumberFormat("en-US", parts.format);
      expect(parts.prefix + digits.format(parts.value)).toBe(format(amount));
    }
  });
});

describe("rolling dates", () => {
  it.each(Object.keys(messages) as Language[])(
    "spells every day of a year in %s",
    (language) => {
      for (let index = 0; index < 366; index += 1) {
        const day = Date.UTC(2028, 0, 1 + index);
        const numbers = dayNumbers(language, day);
        expect(
          numbers
            .map(({ before, value, after }) => before + value + after)
            .join(""),
        ).toBe(dayFormat(language).format(day));
        expect(numbers.some(({ value }) => value === 2028)).toBe(true);
      }
    },
  );
});
