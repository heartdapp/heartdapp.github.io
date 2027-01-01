import { createElement } from "react";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  computeNextWheelIndex,
  FORMATTER_CACHE_MAX,
  getCachedFormatter,
  getDigitTable,
  getFormatterCacheSize,
  resolveTrend,
  WHEEL_HOME_OFFSET,
  WHEEL_RAIL_LENGTH,
} from "../src/format.js";
import DefaultNumberFlow, {
  type Format,
  formatNumberParts,
  NumberFlow,
  NumberFlowGroup,
} from "../src/index.js";

describe("formatNumberParts", () => {
  it("formats currency, grouping, decimals, and stable right-to-left integer keys", () => {
    const usd: Format = {
      style: "currency",
      currency: "USD",
      currencyDisplay: "narrowSymbol",
    };
    const res = formatNumberParts(1234.56, "en-US", usd);

    expect(res.text).toBe("$1,234.56");
    expect(res.numberingSystem).toBe("latn");
    expect(res.digits).toEqual([
      "0",
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
    ]);
    expect(res.parts).toEqual([
      { kind: "symbol", type: "currency", value: "$", key: "currency:0" },
      { kind: "digit", type: "integer", value: "1", digit: 1, key: "int:3" },
      { kind: "symbol", type: "group", value: ",", key: "group:3" },
      { kind: "digit", type: "integer", value: "2", digit: 2, key: "int:2" },
      { kind: "digit", type: "integer", value: "3", digit: 3, key: "int:1" },
      { kind: "digit", type: "integer", value: "4", digit: 4, key: "int:0" },
      { kind: "symbol", type: "decimal", value: ".", key: "decimal:0" },
      { kind: "digit", type: "fraction", value: "5", digit: 5, key: "frac:0" },
      { kind: "digit", type: "fraction", value: "6", digit: 6, key: "frac:1" },
    ]);
  });

  it("keeps integer place-value and group keys stable across magnitude changes", () => {
    const a = formatNumberParts(99, "en-US");
    const b = formatNumberParts(100, "en-US");
    expect(a.parts.map((p) => p.key)).toEqual(["int:1", "int:0"]);
    expect(b.parts.map((p) => p.key)).toEqual(["int:2", "int:1", "int:0"]);

    const c = formatNumberParts(999, "en-US");
    const d = formatNumberParts(1_000, "en-US");
    expect(c.parts.map((p) => p.key)).toEqual(["int:2", "int:1", "int:0"]);
    expect(d.parts.map((p) => p.key)).toEqual([
      "int:3",
      "group:3",
      "int:2",
      "int:1",
      "int:0",
    ]);

    const e = formatNumberParts(1.2, "en-US", { minimumFractionDigits: 1 });
    const f = formatNumberParts(1.25, "en-US", { minimumFractionDigits: 2 });
    expect(e.parts.map((p) => p.key)).toEqual(["int:0", "decimal:0", "frac:0"]);
    expect(f.parts.map((p) => p.key)).toEqual([
      "int:0",
      "decimal:0",
      "frac:0",
      "frac:1",
    ]);
  });

  it("handles negative numbers, -0, compact notation, and percentages", () => {
    const negUsd = formatNumberParts(-1234.56, "en-US", {
      style: "currency",
      currency: "USD",
    });
    expect(negUsd.text).toBe("-$1,234.56");
    expect(negUsd.parts[0]).toEqual({
      kind: "symbol",
      type: "minusSign",
      value: "-",
      key: "minusSign:0",
    });

    const negZero = formatNumberParts(-0, "en-US");
    expect(negZero.text).toBe(new Intl.NumberFormat("en-US").format(-0));

    const compact = formatNumberParts(1_234_567, "en-US", {
      style: "currency",
      currency: "USD",
      notation: "compact",
      maximumFractionDigits: 2,
    });
    expect(compact.text).toBe("$1.23M");
    expect(compact.parts.at(-1)).toEqual({
      kind: "symbol",
      type: "compact",
      value: "M",
      key: "compact:0",
    });

    const pct = formatNumberParts(0, "en-US", { style: "percent" });
    expect(pct.text).toBe("0%");

    const deUsd = formatNumberParts(1234.56, "de-DE", {
      style: "currency",
      currency: "USD",
      currencyDisplay: "narrowSymbol",
    });
    expect(deUsd.text).toBe(
      new Intl.NumberFormat("de-DE", {
        style: "currency",
        currency: "USD",
        currencyDisplay: "narrowSymbol",
      }).format(1234.56),
    );
  });

  it("handles NaN, Infinity, and -Infinity safely without numeric digit wheels", () => {
    const nan = formatNumberParts(Number.NaN, "en-US", undefined, "~", " ETH");
    expect(nan.text).toBe("~NaN ETH");
    expect(nan.parts.every((p) => p.kind === "symbol")).toBe(true);

    const posInf = formatNumberParts(Number.POSITIVE_INFINITY, "en-US");
    expect(posInf.text).toBe("∞");
    expect(posInf.parts).toEqual([
      { kind: "symbol", type: "infinity", value: "∞", key: "infinity:0" },
    ]);

    const negInf = formatNumberParts(Number.NEGATIVE_INFINITY, "en-US");
    expect(negInf.text).toBe("-∞");
    expect(negInf.parts).toEqual([
      { kind: "symbol", type: "minusSign", value: "-", key: "minusSign:0" },
      { kind: "symbol", type: "infinity", value: "∞", key: "infinity:0" },
    ]);
  });

  it("supports non-Latin numeral systems via localized Intl.NumberFormat digit tables", () => {
    const ar = formatNumberParts(1234.56, "ar-EG");
    expect(ar.numberingSystem).toBe("arab");
    expect(ar.digits).toEqual([
      "٠",
      "١",
      "٢",
      "٣",
      "٤",
      "٥",
      "٦",
      "٧",
      "٨",
      "٩",
    ]);
    const arDigits = ar.parts.filter((p) => p.kind === "digit");
    expect(arDigits.map((p) => p.digit)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(arDigits.map((p) => p.value)).toEqual([
      "١",
      "٢",
      "٣",
      "٤",
      "٥",
      "٦",
    ]);
    expect(ar.text).toBe(new Intl.NumberFormat("ar-EG").format(1234.56));

    const fa = formatNumberParts(987.05, "fa-IR");
    expect(fa.numberingSystem).toBe("arabext");
    expect(fa.digits).toEqual([
      "۰",
      "۱",
      "۲",
      "۳",
      "۴",
      "۵",
      "۶",
      "۷",
      "۸",
      "۹",
    ]);
    expect(
      fa.parts.filter((p) => p.kind === "digit").map((p) => p.digit),
    ).toEqual([9, 8, 7, 0, 5]);
    expect(fa.text).toBe(new Intl.NumberFormat("fa-IR").format(987.05));

    const deva = getDigitTable("deva");
    expect(deva.digits).toEqual([
      "०",
      "१",
      "२",
      "३",
      "४",
      "५",
      "६",
      "७",
      "८",
      "९",
    ]);
  });

  it("supports prefix, suffix, minimumIntegerDigits, useGrouping: false, array/Locale tags, and scientific notation", () => {
    const padded = formatNumberParts(
      5,
      "en-US",
      { useGrouping: false, minimumIntegerDigits: 2 },
      "May ",
      ", 2027",
    );
    expect(padded.text).toBe("May 05, 2027");
    expect(padded.parts).toEqual([
      { kind: "symbol", type: "prefix", value: "May ", key: "prefix" },
      { kind: "digit", type: "integer", value: "0", digit: 0, key: "int:1" },
      { kind: "digit", type: "integer", value: "5", digit: 5, key: "int:0" },
      { kind: "symbol", type: "suffix", value: ", 2027", key: "suffix" },
    ]);

    const emptyAffixes = formatNumberParts(42, "en-US", undefined, "", "");
    expect(emptyAffixes.parts.map((p) => p.type)).toEqual([
      "integer",
      "integer",
    ]);

    const localeList = formatNumberParts(1234.5, ["de-DE", "en-US"]);
    expect(localeList.text).toBe("1.234,5");

    const intlLocale = formatNumberParts(1234.5, new Intl.Locale("en-US"));
    expect(intlLocale.text).toBe("1,234.5");

    const year = formatNumberParts(2027, "en-US", {
      useGrouping: false,
      minimumIntegerDigits: 4,
    });
    expect(year.text).toBe("2027");
    expect(year.parts.some((p) => p.type === "group")).toBe(false);

    const sci = formatNumberParts(12345, "en-US", { notation: "scientific" });
    expect(sci.parts.some((p) => p.type === "exponentInteger")).toBe(true);
    expect(sci.text).toBe(
      new Intl.NumberFormat("en-US", { notation: "scientific" }).format(12345),
    );
  });

  it("formats >15-digit numeric strings losslessly without IEEE-754 float64 rounding", () => {
    const a = formatNumberParts("1742383328093733.1", "en-US", {
      maximumFractionDigits: 8,
      minimumFractionDigits: 1,
    });
    const b = formatNumberParts("1742383328093733.3", "en-US", {
      maximumFractionDigits: 8,
      minimumFractionDigits: 1,
    });
    expect(a.text).toBe("1,742,383,328,093,733.1");
    expect(b.text).toBe("1,742,383,328,093,733.3");
    expect(resolveTrend(undefined, "100", "250")).toBe(1);
    expect(resolveTrend(undefined, "250", "100")).toBe(-1);

    const html = renderToStaticMarkup(
      createElement(NumberFlow, {
        value: "1742383328093733.1",
        locales: "en-US",
        format: { maximumFractionDigits: 8, minimumFractionDigits: 1 },
      }),
    );
    expect(html).toContain("1,742,383,328,093,733.1");
  });

  it("caches Intl.NumberFormat instances canonically and enforces bounded cache eviction", () => {
    const first = getCachedFormatter("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: undefined,
    });
    const second = getCachedFormatter("en-US", {
      currency: "USD",
      style: "currency",
    });
    expect(first).toBe(second);

    // Populate more unique formatter configs than FORMATTER_CACHE_MAX to verify bounded size.
    for (let min = 1; min <= 20; min += 1) {
      for (const locale of [
        "en-US",
        "de-DE",
        "fr-FR",
        "ja-JP",
        "es-ES",
        "it-IT",
        "nl-NL",
        "pt-BR",
      ]) {
        getCachedFormatter(locale, {
          minimumIntegerDigits: min,
          useGrouping: min % 2 === 0,
        });
      }
    }
    expect(getFormatterCacheSize()).toBeLessThanOrEqual(FORMATTER_CACHE_MAX);
  });
});

describe("resolveTrend and computeNextWheelIndex", () => {
  it("resolves default, static, and callback trends safely", () => {
    expect(resolveTrend(undefined, 10, 20)).toBe(1);
    expect(resolveTrend(undefined, 20, 10)).toBe(-1);
    expect(resolveTrend(undefined, 10, 10)).toBe(0);
    expect(resolveTrend(undefined, Number.NaN, 10)).toBe(0);
    expect(resolveTrend(undefined, 10, Number.POSITIVE_INFINITY)).toBe(0);

    expect(resolveTrend(1, 20, 10)).toBe(1);
    expect(resolveTrend(-1, 10, 20)).toBe(-1);
    expect(resolveTrend(0, 10, 20)).toBe(0);

    expect(resolveTrend((a, b) => (b - a) * 10, 5, 8)).toBe(1);
    expect(resolveTrend((a, b) => (b - a) * 10, 8, 5)).toBe(-1);
    expect(resolveTrend(() => Number.NaN, 5, 8)).toBe(0);
  });

  it("rolls digits forward, backward, with wrap-around, and stays in [0, 29]", () => {
    // 9 -> 0 upward wraps +1 into upper band (index 20)
    expect(computeNextWheelIndex(WHEEL_HOME_OFFSET + 9, 9, 0, 1)).toBe(20);
    // 0 -> 9 downward wraps -1 into lower band (index 9)
    expect(computeNextWheelIndex(WHEEL_HOME_OFFSET + 0, 0, 9, -1)).toBe(9);
    // 7 -> 3 upward wraps forward +6 (index 23)
    expect(computeNextWheelIndex(WHEEL_HOME_OFFSET + 7, 7, 3, 1)).toBe(23);
    // 3 -> 7 downward wraps backward -6 (index 7)
    expect(computeNextWheelIndex(WHEEL_HOME_OFFSET + 3, 3, 7, -1)).toBe(7);
    // Neutral trend moves directly without wrap
    expect(computeNextWheelIndex(WHEEL_HOME_OFFSET + 2, 2, 8, 0)).toBe(18);
    expect(computeNextWheelIndex(WHEEL_HOME_OFFSET + 8, 8, 2, 0)).toBe(12);
    // Unchanged digit stays in place
    expect(computeNextWheelIndex(WHEEL_HOME_OFFSET + 4, 4, 4, 1)).toBe(14);
    // Rapid chained updates near rail edges stay in bounds with matching digit
    const overflowUp = computeNextWheelIndex(28, 8, 5, 1);
    expect(overflowUp).toBeGreaterThanOrEqual(0);
    expect(overflowUp).toBeLessThan(WHEEL_RAIL_LENGTH);
    expect(overflowUp % 10).toBe(5);

    const overflowDown = computeNextWheelIndex(1, 1, 5, -1);
    expect(overflowDown).toBeGreaterThanOrEqual(0);
    expect(overflowDown).toBeLessThan(WHEEL_RAIL_LENGTH);
    expect(overflowDown % 10).toBe(5);
  });
});

describe("NumberFlow and NumberFlowGroup SSR output", () => {
  it("exports the same component as default and named export", () => {
    expect(DefaultNumberFlow).toBe(NumberFlow);
  });

  it("renders clean exact formatted text on SSR with no 0-9 digit noise or <style> tags", () => {
    const html = renderToStaticMarkup(
      createElement(NumberFlow, {
        value: 1234.56,
        locales: "en-US",
        format: { style: "currency", currency: "USD" },
      }),
    );

    expect(html).toContain("$1,234.56");
    expect(html).not.toContain("0123456789");
    expect(html).not.toContain("<style");
    expect(html).toContain('data-number-flow=""');
    expect(html).toContain("font-variant-numeric:tabular-nums");
  });

  it("escapes prefix/suffix safely and matches SSR output with renderToString", () => {
    const dustHtml = renderToStaticMarkup(
      createElement(NumberFlow, {
        value: 0.0001,
        locales: "en-US",
        format: { maximumFractionDigits: 4 },
        prefix: "+\u2066<",
        suffix: "\u2069 HEX",
      }),
    );

    expect(dustHtml).toContain("+\u2066&lt;0.0001\u2069 HEX");
    expect(dustHtml).not.toContain("<0.0001");

    const ssrString = renderToString(
      createElement(NumberFlow, {
        value: 260_000,
        locales: "en-US",
        suffix: " HDRN",
      }),
    );
    expect(ssrString).toContain("260,000 HDRN");
    expect(ssrString).not.toContain("<style");
  });

  it("renders animated={false}, non-Latin locales, NaN, Infinity, and forwards HTML attributes", () => {
    const staticHtml = renderToStaticMarkup(
      createElement(NumberFlow, {
        value: 90,
        locales: "en-US",
        animated: false,
        respectMotionPreference: false,
        willChange: true,
        trend: 1,
        className: "metric",
        id: "days-count",
        "aria-label": "90 days",
        style: { color: "red" },
      }),
    );
    expect(staticHtml).toContain('class="metric"');
    expect(staticHtml).toContain('id="days-count"');
    expect(staticHtml).toContain('aria-label="90 days"');
    expect(staticHtml).toContain("color:red");
    expect(staticHtml).toContain(">90</span>");

    const arHtml = renderToStaticMarkup(
      createElement(NumberFlow, { value: 1234.56, locales: "ar-EG" }),
    );
    expect(arHtml).toContain(new Intl.NumberFormat("ar-EG").format(1234.56));

    const nanHtml = renderToStaticMarkup(
      createElement(NumberFlow, { value: Number.NaN, locales: "en-US" }),
    );
    expect(nanHtml).toContain(">NaN</span>");

    const infHtml = renderToStaticMarkup(
      createElement(NumberFlow, {
        value: Number.NEGATIVE_INFINITY,
        locales: "en-US",
      }),
    );
    expect(infHtml).toContain(">-∞</span>");
  });

  it("renders NumberFlowGroup transparently without extra wrapper elements", () => {
    const html = renderToStaticMarkup(
      createElement(
        "p",
        { className: "stake-summary" },
        createElement(
          NumberFlowGroup,
          null,
          createElement(
            "strong",
            null,
            createElement(NumberFlow, {
              value: 12.34,
              locales: "en-US",
              suffix: " T-Shares",
            }),
            " · Ends ",
            createElement(NumberFlow, {
              value: 5,
              locales: "en-US",
              format: { useGrouping: false, minimumIntegerDigits: 2 },
            }),
          ),
        ),
      ),
    );

    expect(html).toMatch(
      /^<p class="stake-summary"><strong><span[^>]*>12\.34 T-Shares<\/span> · Ends <span[^>]*>05<\/span><\/strong><\/p>$/,
    );
  });
});
