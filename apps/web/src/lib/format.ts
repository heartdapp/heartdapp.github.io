import type { Format } from "@heartdapp/number-flow";
import { language } from "./settings";

export const DOLLARS_FORMAT: Format = {
  style: "currency",
  currency: "USD",
  currencyDisplay: "narrowSymbol",
};
const SMALL_FORMAT: Format = { maximumFractionDigits: 4 };
const LARGE_FORMAT: Format = { maximumFractionDigits: 2 };
export const COMPACT_FORMAT: Format = {
  notation: "compact",
  maximumFractionDigits: 3,
};
const NO_SHARE_FORMAT: Format = { style: "percent" };
const SHARE_FORMAT: Format = {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
};
const INTEGER_FORMAT: Format = { maximumFractionDigits: 0 };
const SLIPPAGE_FORMAT: Format = {
  style: "percent",
  maximumFractionDigits: 4,
};
const PENALTY_FORMAT: Format = {
  style: "percent",
  maximumFractionDigits: 2,
};

export interface Affixes {
  before: string;
  after: string;
  decimal: string;
}

interface LocaleFormatters {
  locale: string;
  dollars: Intl.NumberFormat;
  small: Intl.NumberFormat;
  large: Intl.NumberFormat;
  compact: Intl.NumberFormat;
  noShare: Intl.NumberFormat;
  percent: Intl.NumberFormat;
  integer: Intl.NumberFormat;
  slippage: Intl.NumberFormat;
  penalty: Intl.NumberFormat;
  date: Intl.DateTimeFormat;
  decimal: string;
  currencyAffixes: Affixes;
  percentAffixes: Affixes;
}

/**
 * The locale tag used for numbers and dates. Always requests Latin digits so NumberFlow's digit
 * wheels work consistently across every browser and OS.
 */
export function numberLocale(lang = "en"): string {
  if (lang === "en") return "en-US";
  return lang.includes("-u-") ? lang : `${lang}-u-nu-latn`;
}

function splitAffixes(formatter: Intl.NumberFormat, decimal: string): Affixes {
  let before = "";
  let after = "";
  let seen = false;
  for (const part of formatter.formatToParts(0)) {
    if (
      part.type === "integer" ||
      part.type === "decimal" ||
      part.type === "fraction"
    ) {
      seen = true;
      continue;
    }
    if (seen) after += part.value;
    else before += part.value;
  }
  return { before, after, decimal };
}

const cache = new Map<string, LocaleFormatters>();

function formattersFor(lang = "en"): LocaleFormatters {
  const locale = numberLocale(lang);
  const existing = cache.get(locale);
  if (existing) return existing;

  const dollars = new Intl.NumberFormat(locale, DOLLARS_FORMAT);
  const small = new Intl.NumberFormat(locale, SMALL_FORMAT);
  const large = new Intl.NumberFormat(locale, LARGE_FORMAT);
  const compact = new Intl.NumberFormat(locale, COMPACT_FORMAT);
  const noShare = new Intl.NumberFormat(locale, NO_SHARE_FORMAT);
  const percent = new Intl.NumberFormat(locale, SHARE_FORMAT);
  const integer = new Intl.NumberFormat(locale, INTEGER_FORMAT);
  const slippage = new Intl.NumberFormat(locale, SLIPPAGE_FORMAT);
  const penalty = new Intl.NumberFormat(locale, PENALTY_FORMAT);
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: "UTC",
  });
  const decimal =
    small.formatToParts(1.1).find((part) => part.type === "decimal")?.value ??
    ".";

  const created: LocaleFormatters = {
    locale,
    dollars,
    small,
    large,
    compact,
    noShare,
    percent,
    integer,
    slippage,
    penalty,
    date,
    decimal,
    currencyAffixes: splitAffixes(dollars, decimal),
    percentAffixes: splitAffixes(noShare, decimal),
  };
  cache.set(locale, created);
  return created;
}

/** Isolates `<` dust strings as LTR so UAX #9 never mirrors `<` to `>` in RTL locales (ar/he). */
const ltrDust = (formatted: string) => `\u2066<${formatted}\u2069`;

const zeroIfNegZero = (value: number) => (value === 0 ? 0 : value);

export const formatUsd = (usd: number, lang = "en") => {
  const { dollars } = formattersFor(lang);
  const safe = zeroIfNegZero(usd);
  return safe > 0 && safe < 0.01
    ? ltrDust(dollars.format(0.01))
    : dollars.format(safe);
};

/** A token amount in full: four decimals, or two from a thousand up. */
export function formatAmount(amount: number, lang = "en") {
  const { small, large } = formattersFor(lang);
  const safe = zeroIfNegZero(amount);
  if (safe > 0 && safe < 0.0001) return ltrDust(small.format(0.0001));
  return (safe < 1_000 ? small : large).format(safe);
}

/** A token amount in short, such as 1.482M. */
export const formatCompact = (amount: number, lang = "en") =>
  formattersFor(lang).compact.format(zeroIfNegZero(amount));

export const formatShare = (share: number, lang = "en") => {
  const { noShare, percent } = formattersFor(lang);
  if (!Number.isFinite(share) || share <= 0) return noShare.format(0);
  return share < 0.001 ? ltrDust(percent.format(0.001)) : percent.format(share);
};

/** A whole number such as a day count, block count or wallet count. */
export const formatInteger = (value: number, lang = "en") =>
  formattersFor(lang).integer.format(value);

/** A slippage percentage such as "0.5", shown with the locale's decimal and percent sign. */
export const formatSlippage = (percentText: string, lang = "en") =>
  formattersFor(lang).slippage.format(Number(percentText) / 100);

/** A percentage fraction (e.g. 0.2 for 20%, 0.0369 for 3.69%). */
export const formatPercent = (fraction: number, lang = "en") =>
  formattersFor(lang).penalty.format(fraction);

export const decimalSeparator = (lang = "en") => formattersFor(lang).decimal;

export const currencyAffixes = (lang = "en") =>
  formattersFor(lang).currencyAffixes;

export const percentAffixes = (lang = "en") =>
  formattersFor(lang).percentAffixes;

const LEAST = { amount: 0.0001, usd: 0.01, share: 0.001, compact: 0 };
export type RollingKind = keyof typeof LEAST;

function rollingFormat(value: number, as: RollingKind) {
  switch (as) {
    case "amount":
      return value < 1_000 ? SMALL_FORMAT : LARGE_FORMAT;
    case "usd":
      return DOLLARS_FORMAT;
    case "share":
      return value === 0 ? NO_SHARE_FORMAT : SHARE_FORMAT;
    case "compact":
      return COMPACT_FORMAT;
  }
}

/** What formatAmount, formatUsd, formatShare or formatCompact writes, in the parts that NumberFlow takes. */
export function rollingParts(value: number, as: RollingKind) {
  const safe =
    as === "share" && (!Number.isFinite(value) || value <= 0)
      ? 0
      : zeroIfNegZero(value);
  const isLess = safe > 0 && safe < LEAST[as];
  return {
    value: isLess ? LEAST[as] : safe,
    prefix: isLess ? "\u2066<" : "",
    suffix: isLess ? "\u2069" : "",
    format: rollingFormat(safe, as),
  };
}

const MAX_DATE_MS = 8.64e15;
const isValidDay = (day: number) =>
  Number.isFinite(day) && Math.abs(day) <= MAX_DATE_MS;

export interface SafeDayFormat {
  format: (day?: Date | number) => string;
  formatToParts: (day?: Date | number) => Intl.DateTimeFormatPart[];
}

const safeDayCache = new Map<string, SafeDayFormat>();

/** Contracts count days in UTC. Out-of-range values fall back to "—" instead of throwing RangeError. */
export function dayFormat(lang = "en"): SafeDayFormat {
  const locale = numberLocale(lang);
  const cached = safeDayCache.get(locale);
  if (cached) return cached;
  const { date } = formattersFor(lang);
  const toMs = (day?: Date | number) =>
    day instanceof Date ? day.getTime() : day;
  const wrapped: SafeDayFormat = {
    format(day) {
      const ms = toMs(day);
      if (ms !== undefined && !isValidDay(ms)) return "—";
      return date.format(day);
    },
    formatToParts(day) {
      const ms = toMs(day);
      if (ms !== undefined && !isValidDay(ms))
        return [{ type: "literal", value: "—" }];
      return date.formatToParts(day);
    },
  };
  safeDayCache.set(locale, wrapped);
  return wrapped;
}

/** A day's numbers, each with its minimum width and the text up to the next one. The first also has what comes before it. */
export function dayNumbers(lang: string, day: number) {
  if (!isValidDay(day)) return [];
  const numbers: {
    value: number;
    digits: number;
    before: string;
    after: string;
  }[] = [];
  let before = "";
  for (const { value } of dayFormat(lang).formatToParts(day)) {
    const last = numbers.at(-1);
    if (/^\d+$/.test(value))
      numbers.push({
        value: Number(value),
        digits: value.length,
        before: last ? "" : before,
        after: "",
      });
    else if (last) last.after += value;
    else before += value;
  }
  return numbers;
}

/** Reactive number and date formatters for the chosen language. */
export function useFormat() {
  const chosen = language.use();
  return {
    language: chosen,
    locale: numberLocale(chosen),
    usd: (value: number) => formatUsd(value, chosen),
    amount: (value: number) => formatAmount(value, chosen),
    compact: (value: number) => formatCompact(value, chosen),
    share: (value: number) => formatShare(value, chosen),
    integer: (value: number) => formatInteger(value, chosen),
    percent: (value: number) => formatPercent(value, chosen),
    slippage: (value: string) => formatSlippage(value, chosen),
    date: (day: number) => dayFormat(chosen).format(day),
    decimal: decimalSeparator(chosen),
  };
}
