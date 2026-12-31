import type { Format } from "@number-flow/react";

export const DOLLARS_FORMAT: Format = { style: "currency", currency: "USD" };
const dollars = new Intl.NumberFormat("en-US", DOLLARS_FORMAT);
export const formatUsd = (usd: number) =>
  usd > 0 && usd < 0.01 ? "<$0.01" : dollars.format(usd);

const small = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const large = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
/** A token amount in full: four decimals, or two from a thousand up. */
export function formatAmount(amount: number) {
  if (amount > 0 && amount < 0.0001) return "<0.0001";
  return (amount < 1_000 ? small : large).format(amount);
}

export const formatShare = (share: number) => {
  if (share === 0) return "0%";
  return share < 0.001 ? "<0.1%" : `${(share * 100).toFixed(1)}%`;
};
