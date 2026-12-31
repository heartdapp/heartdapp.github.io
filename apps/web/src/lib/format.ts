import type { Format } from "@number-flow/react";

export const DOLLARS_FORMAT: Format = { style: "currency", currency: "USD" };
const dollars = new Intl.NumberFormat("en-US", DOLLARS_FORMAT);
export const formatUsd = (usd: number) =>
  usd > 0 && usd < 0.01 ? "<$0.01" : dollars.format(usd);

const SMALL_FORMAT: Format = { maximumFractionDigits: 4 };
const LARGE_FORMAT: Format = { maximumFractionDigits: 2 };
const small = new Intl.NumberFormat("en-US", SMALL_FORMAT);
const large = new Intl.NumberFormat("en-US", LARGE_FORMAT);
/** A token amount in full: four decimals, or two from a thousand up. */
export function formatAmount(amount: number) {
  if (amount > 0 && amount < 0.0001) return "<0.0001";
  return (amount < 1_000 ? small : large).format(amount);
}

export const COMPACT_FORMAT: Format = {
  notation: "compact",
  maximumFractionDigits: 3,
};
const compact = new Intl.NumberFormat("en-US", COMPACT_FORMAT);
/** A token amount in short, such as 1.482M. */
export const formatCompact = (amount: number) => compact.format(amount);

const NO_SHARE_FORMAT: Format = { style: "percent" };
const SHARE_FORMAT: Format = {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
};
const percent = new Intl.NumberFormat("en-US", SHARE_FORMAT);
export const formatShare = (share: number) => {
  if (share === 0) return "0%";
  return share < 0.001 ? "<0.1%" : percent.format(share);
};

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
  const isLess = value > 0 && value < LEAST[as];
  return {
    value: isLess ? LEAST[as] : value,
    prefix: isLess ? "<" : "",
    format: rollingFormat(value, as),
  };
}

/** Contracts count days in UTC. */
export const dayFormat = (language: string) =>
  new Intl.DateTimeFormat(language, { dateStyle: "medium", timeZone: "UTC" });

/** A day's numbers, each with the text up to the next one. The first also has what comes before it. */
export function dayNumbers(language: string, day: number) {
  const numbers: { value: number; before: string; after: string }[] = [];
  let before = "";
  for (const { value } of dayFormat(language).formatToParts(day)) {
    const last = numbers.at(-1);
    if (/^\d+$/.test(value))
      numbers.push({
        value: Number(value),
        before: last ? "" : before,
        after: "",
      });
    else if (last) last.after += value;
    else before += value;
  }
  return numbers;
}
