export type Format = Intl.NumberFormatOptions;

export type NumberFlowValue = number | `${number}`;

export type Trend = -1 | 0 | 1 | ((oldValue: number, value: number) => number);

export type NumberPartType = Intl.NumberFormatPartTypes | "prefix" | "suffix";

export interface DigitPart {
  readonly kind: "digit";
  readonly type: "integer" | "fraction" | "exponentInteger";
  readonly value: string;
  readonly digit: number;
  readonly key: string;
}

export interface SymbolPart {
  readonly kind: "symbol";
  readonly type: NumberPartType;
  readonly value: string;
  readonly key: string;
}

export type NumberPart = DigitPart | SymbolPart;

export interface FormattedNumberParts {
  readonly parts: readonly NumberPart[];
  readonly text: string;
  readonly digits: readonly string[];
  readonly locale: string;
  readonly numberingSystem: string;
}

/** Maximum entries kept in the Intl.NumberFormat LRU cache. */
export const FORMATTER_CACHE_MAX = 128;

/** Maximum entries kept in the localized digit table cache. */
export const DIGIT_TABLE_CACHE_MAX = 64;

/** Number of cells in a 3x repeated 0..9 digit rail (indices 0..29, resting home band 10..19). */
export const WHEEL_RAIL_LENGTH = 30;
export const WHEEL_HOME_OFFSET = 10;

interface DigitTable {
  readonly digits: readonly string[];
  readonly lookup: ReadonlyMap<string, number>;
}

const LATIN_DIGITS: readonly string[] = [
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
];

const LATIN_TABLE: DigitTable = {
  digits: LATIN_DIGITS,
  lookup: new Map(LATIN_DIGITS.map((glyph, index) => [glyph, index])),
};

const formatterCache = new Map<string, Intl.NumberFormat>();
const digitTableCache = new Map<string, DigitTable>([["latn", LATIN_TABLE]]);

function serializeLocales(locales?: Intl.LocalesArgument): string {
  if (locales === undefined) return "";
  if (typeof locales === "string") return JSON.stringify(locales);
  if (Array.isArray(locales)) {
    return JSON.stringify(locales.map((entry) => String(entry)));
  }
  return JSON.stringify(String(locales));
}

function serializeFormat(format?: Format): string {
  if (!format) return "";
  const entries: [string, unknown][] = [];
  for (const key of Object.keys(format).sort()) {
    const val = format[key as keyof Format];
    if (val !== undefined) {
      entries.push([key, val]);
    }
  }
  return JSON.stringify(entries);
}

/** Returns a cached Intl.NumberFormat instance using a bounded LRU map. */
export function getCachedFormatter(
  locales?: Intl.LocalesArgument,
  format?: Format,
): Intl.NumberFormat {
  const cacheKey = `${serializeLocales(locales)}|${serializeFormat(format)}`;
  const hit = formatterCache.get(cacheKey);
  if (hit) {
    formatterCache.delete(cacheKey);
    formatterCache.set(cacheKey, hit);
    return hit;
  }

  const created = new Intl.NumberFormat(locales, format);
  if (formatterCache.size >= FORMATTER_CACHE_MAX) {
    const oldestKey = formatterCache.keys().next().value;
    if (oldestKey !== undefined) {
      formatterCache.delete(oldestKey);
    }
  }
  formatterCache.set(cacheKey, created);
  return created;
}

/** Current size of the Intl.NumberFormat cache (for diagnostics and testing). */
export function getFormatterCacheSize(): number {
  return formatterCache.size;
}

/** Returns the localized glyphs for digits 0..9 and reverse glyph-to-digit lookup for a numbering system. */
export function getDigitTable(numberingSystem: string): DigitTable {
  const hit = digitTableCache.get(numberingSystem);
  if (hit) {
    if (numberingSystem !== "latn") {
      digitTableCache.delete(numberingSystem);
      digitTableCache.set(numberingSystem, hit);
    }
    return hit;
  }

  const digitFormatter = new Intl.NumberFormat(`en-u-nu-${numberingSystem}`, {
    useGrouping: false,
    maximumFractionDigits: 0,
  });
  const digits: string[] = [];
  const lookup = new Map<string, number>();
  for (let d = 0; d < 10; d += 1) {
    const glyph = digitFormatter.format(d);
    digits.push(glyph);
    lookup.set(glyph, d);
  }
  const table: DigitTable = { digits, lookup };

  if (digitTableCache.size >= DIGIT_TABLE_CACHE_MAX) {
    for (const candidateKey of digitTableCache.keys()) {
      if (candidateKey !== "latn") {
        digitTableCache.delete(candidateKey);
        break;
      }
    }
  }
  digitTableCache.set(numberingSystem, table);
  return table;
}

/** Splits a string into Unicode code points so surrogate-pair numeral systems remain intact. */
function splitCodePoints(text: string): string[] {
  return Array.from(text);
}

/**
 * Formats a number into ordered, stably keyed digit and symbol parts using a cached
 * `Intl.NumberFormat`. Integer digits and group separators are keyed right-to-left by place value,
 * while fraction digits are keyed left-to-right from the decimal point.
 */
export function formatNumberParts(
  value: NumberFlowValue,
  locales?: Intl.LocalesArgument,
  format?: Format,
  prefix?: string,
  suffix?: string,
): FormattedNumberParts {
  const formatter = getCachedFormatter(locales, format);
  const resolved = formatter.resolvedOptions();
  const numberingSystem = resolved.numberingSystem || "latn";
  const { digits, lookup } = getDigitTable(numberingSystem);
  // ES2023 Intl.NumberFormat v3 accepts decimal strings directly; lib.es2020.intl omits that overload.
  const rawParts = formatter.formatToParts(value as number);

  // Count integer and exponentInteger digits up front so right-to-left place keys stay stable across magnitude changes.
  let remainingIntegerDigits = 0;
  let remainingExponentDigits = 0;
  for (const part of rawParts) {
    if (part.type === "integer") {
      remainingIntegerDigits += splitCodePoints(part.value).length;
    } else if (part.type === "exponentInteger") {
      remainingExponentDigits += splitCodePoints(part.value).length;
    }
  }

  const parts: NumberPart[] = [];
  const symbolCounts = new Map<string, number>();

  if (prefix !== undefined && prefix.length > 0) {
    parts.push({
      kind: "symbol",
      type: "prefix",
      value: prefix,
      key: "prefix",
    });
  }

  let fractionIndex = 0;

  for (const raw of rawParts) {
    if (
      raw.type === "integer" ||
      raw.type === "fraction" ||
      raw.type === "exponentInteger"
    ) {
      const chars = splitCodePoints(raw.value);
      for (const ch of chars) {
        let key: string;
        if (raw.type === "integer") {
          remainingIntegerDigits -= 1;
          key = `int:${remainingIntegerDigits}`;
        } else if (raw.type === "fraction") {
          key = `frac:${fractionIndex}`;
          fractionIndex += 1;
        } else {
          remainingExponentDigits -= 1;
          key = `exp:${remainingExponentDigits}`;
        }

        const numericDigit = lookup.get(ch);
        if (numericDigit !== undefined) {
          parts.push({
            kind: "digit",
            type: raw.type,
            value: ch,
            digit: numericDigit,
            key,
          });
        } else {
          parts.push({
            kind: "symbol",
            type: raw.type,
            value: ch,
            key: `sym:${key}`,
          });
        }
      }
      continue;
    }

    if (raw.type === "group") {
      parts.push({
        kind: "symbol",
        type: "group",
        value: raw.value,
        key: `group:${remainingIntegerDigits}`,
      });
      continue;
    }

    const seen = symbolCounts.get(raw.type) ?? 0;
    symbolCounts.set(raw.type, seen + 1);
    parts.push({
      kind: "symbol",
      type: raw.type,
      value: raw.value,
      key: `${raw.type}:${seen}`,
    });
  }

  if (suffix !== undefined && suffix.length > 0) {
    parts.push({
      kind: "symbol",
      type: "suffix",
      value: suffix,
      key: "suffix",
    });
  }

  let text = "";
  for (const part of parts) {
    text += part.value;
  }

  return {
    parts,
    text,
    digits,
    locale: resolved.locale,
    numberingSystem,
  };
}

/** Resolves rolling direction (-1, 0, or 1) from the trend prop and old/new numeric values. */
export function resolveTrend(
  trend: Trend | undefined,
  oldValue: NumberFlowValue,
  newValue: NumberFlowValue,
): -1 | 0 | 1 {
  const oldNum = typeof oldValue === "string" ? Number(oldValue) : oldValue;
  const newNum = typeof newValue === "string" ? Number(newValue) : newValue;
  if (typeof trend === "function") {
    const result = trend(oldNum, newNum);
    if (!Number.isFinite(result) || result === 0) return 0;
    return result > 0 ? 1 : -1;
  }
  if (trend === -1 || trend === 0 || trend === 1) {
    return trend;
  }
  if (!Number.isFinite(oldNum) || !Number.isFinite(newNum)) {
    return 0;
  }
  if (newNum > oldNum) return 1;
  if (newNum < oldNum) return -1;
  return 0;
}

/**
 * Computes the next rail index in `[0, 29]` for a digit wheel rolling from `fromDigit` to `toDigit`
 * along `direction` (`+1` wraps upward `9 -> 0`, `-1` wraps downward `0 -> 9`, `0` rolls directly).
 */
export function computeNextWheelIndex(
  currentIndex: number,
  fromDigit: number,
  toDigit: number,
  direction: number,
): number {
  if (fromDigit === toDigit) return currentIndex;

  let delta: number;
  if (direction > 0) {
    delta = (toDigit - fromDigit + 10) % 10;
  } else if (direction < 0) {
    delta = -((fromDigit - toDigit + 10) % 10);
  } else {
    delta = toDigit - fromDigit;
  }

  const candidate = currentIndex + delta;
  if (candidate >= 0 && candidate < WHEEL_RAIL_LENGTH) {
    return candidate;
  }
  return WHEEL_HOME_OFFSET + toDigit;
}
