import { describe, expect, it } from "vitest";
import { messages } from "../src/i18n";
import { LANGUAGES, type Language } from "../src/i18n/languages";
import {
  currencyAffixes,
  dayFormat,
  dayNumbers,
  decimalSeparator,
  formatAmount,
  formatCompact,
  formatInteger,
  formatPercent,
  formatShare,
  formatSlippage,
  formatUsd,
  numberLocale,
  percentAffixes,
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
  ] as const)(
    "spells a %s the way its text does in every language",
    (as, format) => {
      for (const lang of LANGUAGES) {
        const locale = numberLocale(lang);
        for (const amount of AMOUNTS) {
          const parts = rollingParts(amount, as);
          const digits = new Intl.NumberFormat(locale, parts.format);
          expect(parts.prefix + digits.format(parts.value) + parts.suffix).toBe(
            format(amount, lang),
          );
        }
      }
    },
  );
});

describe("localized numbers", () => {
  it("uses each locale's separators, grouping, compact units and affixes", () => {
    expect(formatUsd(1_234.56, "en")).toBe("$1,234.56");
    expect(formatUsd(0.001, "en")).toBe("\u2066<$0.01\u2069");
    expect(formatUsd(1_234.56, "de")).toBe("1.234,56\u00a0$");
    expect(formatUsd(0.001, "de")).toBe("\u2066<0,01\u00a0$\u2069");
    expect(formatUsd(1_234.56, "fr")).toBe("1\u202f234,56\u00a0$");
    expect(formatUsd(1_234.56, "pt-BR")).toBe("$\u00a01.234,56");

    expect(formatAmount(123_456.78, "hi")).toBe("1,23,456.78");
    expect(formatAmount(0.00001, "de")).toBe("\u2066<0,0001\u2069");
    expect(formatCompact(1_482_000, "zh")).toBe("148.2万");
    expect(formatCompact(1_482_000, "zh-Hant")).toBe("148.2萬");
    expect(formatCompact(1_482_000, "ko")).toBe("148.2만");
    expect(formatCompact(1_482_000, "de")).toBe("1,482\u00a0Mio.");

    expect(formatShare(0, "fr")).toBe("0\u00a0%");
    expect(formatShare(0.0005, "tr")).toBe("\u2066<%0,1\u2069");
    expect(formatShare(0.125, "tr")).toBe("%12,5");

    expect(formatInteger(5_555, "en")).toBe("5,555");
    expect(formatInteger(5_555, "de")).toBe("5.555");
    expect(formatInteger(5_555, "fr")).toBe("5\u202f555");

    expect(formatSlippage("0.5", "en")).toBe("0.5%");
    expect(formatSlippage("0.5", "de")).toBe("0,5\u00a0%");
    expect(formatSlippage("0.5", "tr")).toBe("%0,5");

    expect(formatPercent(0.2, "en")).toBe("20%");
    expect(formatPercent(0.0369, "de")).toBe("3,69\u00a0%");
    expect(formatPercent(0.0369, "tr")).toBe("%3,69");

    expect(decimalSeparator("en")).toBe(".");
    expect(decimalSeparator("de")).toBe(",");
    expect(decimalSeparator("ar")).toBe(".");

    expect(currencyAffixes("en")).toEqual({
      before: "$",
      after: "",
      decimal: ".",
    });
    expect(currencyAffixes("de")).toEqual({
      before: "",
      after: "\u00a0$",
      decimal: ",",
    });
    expect(percentAffixes("tr")).toEqual({
      before: "%",
      after: "",
      decimal: ",",
    });
  });

  it("always uses ASCII digits for every language so NumberFlow never sees non-Latin numerals", () => {
    for (const lang of LANGUAGES) {
      expect(formatAmount(12_345.67, lang)).toMatch(/[0-9]/);
      expect(formatAmount(12_345.67, lang)).not.toMatch(
        /[\u0660-\u0669\u0966-\u096f\u0e50-\u0e59]/,
      );
    }
  });

  it("isolates dust `<` strings in LTR isolate marks for RTL locales and guards negative shares", () => {
    for (const lang of ["ar", "he"] as const) {
      expect(formatUsd(0.001, lang)).toMatch(/^\u2066<.*\u2069$/);
      expect(formatAmount(0.00001, lang)).toMatch(/^\u2066<.*\u2069$/);
      expect(formatShare(0.0005, lang)).toMatch(/^\u2066<.*\u2069$/);
    }
    expect(formatShare(-1e-17, "en")).toBe("0%");
    expect(formatShare(Number.NaN, "en")).toBe("0%");
    expect(rollingParts(-1e-17, "share")).toMatchObject({
      value: 0,
      prefix: "",
      suffix: "",
    });
    expect(formatUsd(-0, "en")).toBe("$0.00");
    expect(formatAmount(-0, "en")).toBe("0");
  });
});

describe("rolling dates", () => {
  it("guards out-of-range or non-finite day timestamps instead of throwing RangeError", () => {
    for (const bad of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1e20,
      -1e20,
    ]) {
      expect(dayFormat("en").format(bad)).toBe("—");
      expect(dayFormat("en").formatToParts(bad)).toEqual([
        { type: "literal", value: "—" },
      ]);
      expect(dayNumbers("en", bad)).toEqual([]);
    }
  });
  it.each(Object.keys(messages) as Language[])(
    "spells every day of a year in %s",
    (language) => {
      const expectedYear = language === "th" ? 2571 : 2028;
      for (let index = 0; index < 366; index += 1) {
        const day = Date.UTC(2028, 0, 1 + index);
        const numbers = dayNumbers(language, day);
        const joined = numbers
          .map(
            ({ before, value, digits, after }) =>
              before + String(value).padStart(digits, "0") + after,
          )
          .join("");
        expect(joined).toBe(
          dayFormat(language)
            .formatToParts(day)
            .map(({ value }) => value)
            .join(""),
        );
        // Node/ICU uses U+202F in formatToParts for ru/uk where format() writes an ASCII space.
        expect(joined.replaceAll("\u202f", " ")).toBe(
          dayFormat(language).format(day).replaceAll("\u202f", " "),
        );
        expect(numbers.some(({ value }) => value === expectedYear)).toBe(true);
      }
    },
  );
});
