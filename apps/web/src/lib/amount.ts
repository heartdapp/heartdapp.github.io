import { formatUnits, parseUnits } from "viem";
import { decimalsIn } from "./slippage";

/** An amount as typed, in dollars or in tokens. */
export interface Amount {
  text: string;
  /** What Max, Test or a switch of units stands for, which the text may round. Missing once it is typed over. */
  exact?: bigint;
}

export const NO_AMOUNT: Amount = { text: "0" };

const MAX_LENGTH = 24;
/** Fits IEEE-754 float64 losslessly so Number(text) in BigNumber matches parseUnits(text, decimals). */
const MAX_SIGNIFICANT = 15;
/** As many as fit the screen. An exact amount keeps the rest. */
const TOKEN_DECIMALS = 8;
const DOLLAR_DECIMALS = 2;

/** What an amount is typed in: dollars at this price, or without one, tokens. */
export interface Units {
  decimals: number;
  price: number | undefined;
}

const decimalsFor = ({ decimals, price }: Units) =>
  price === undefined ? Math.min(TOKEN_DECIMALS, decimals) : DOLLAR_DECIMALS;

function significantDigits(text: string): number {
  return text.replace(".", "").replace(/^0+/, "").length;
}

/** Cuts extra decimals off without rounding up, so all of a balance is never more than it. */
function cut(text: string, decimals: number): string {
  const [whole = "0", fraction = ""] = text.split(".");
  const kept = fraction.slice(0, decimals).replace(/0+$/, "");
  return kept ? `${whole}.${kept}` : whole || "0";
}

/** Formats a positive finite number into a plain decimal string without scientific notation. */
function plainDecimal(value: number, decimals: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value < 1e21) return value.toFixed(decimals);
  const [mantissa = "0", exponent = "0"] = value.toExponential().split("e");
  const [whole = "0", fraction = ""] = mantissa.split(".");
  const shift = Number(exponent);
  if (!Number.isFinite(shift) || shift < 0) return "0";
  const digits = whole + fraction;
  if (shift <= fraction.length) {
    const point = whole.length + shift;
    const frac = digits.slice(point, point + decimals);
    return frac ? `${digits.slice(0, point)}.${frac}` : digits.slice(0, point);
  }
  return digits + "0".repeat(shift - fraction.length);
}

/** What an exact amount reads as. */
export function amountText(value: bigint, units: Units): string {
  const tokens = formatUnits(value, units.decimals);
  if (units.price === undefined) return cut(tokens, TOKEN_DECIMALS);
  if (!Number.isFinite(units.price) || units.price <= 0) return "0";
  const dollars = Number(tokens) * units.price;
  if (!Number.isFinite(dollars) || dollars <= 0) return "0";
  // Dollars that were typed came out as slightly fewer tokens, and still read the same.
  const cents = Math.floor(dollars * 100 + 0.01);
  if (!Number.isFinite(cents) || cents <= 0) return "0";
  const wholeDollars = cents / 100;
  if (wholeDollars >= 1e21) return plainDecimal(Math.floor(wholeDollars), 0);
  return cents % 100 ? wholeDollars.toFixed(2) : String(wholeDollars);
}

/** Reads an amount in the token's smallest unit. */
export function amountValue({ text, exact }: Amount, units: Units): bigint {
  if (exact !== undefined) return exact;
  const { decimals, price } = units;
  if (!/^\d*\.?\d*$/.test(text) || !/\d/.test(text)) return 0n;
  if (price === undefined) {
    // Truncate extra fraction digits instead of letting parseUnits round half-up.
    return parseUnits(cut(text, decimals), decimals);
  }
  if (!Number.isFinite(price) || price <= 0) return 0n;
  const tokens = Number(text) / price;
  if (!Number.isFinite(tokens) || tokens <= 0) return 0n;
  return parseUnits(
    plainDecimal(tokens, Math.min(TOKEN_DECIMALS, decimals)),
    decimals,
  );
}

/** Tidies typed text into an amount, or returns nothing when it isn't one the token can represent. */
function tidy(
  text: string,
  units: Units,
  allowOversized = false,
): string | undefined {
  if (!/^\d*\.?\d*$/.test(text)) return undefined;
  if (!allowOversized) {
    if (text.length > MAX_LENGTH) return undefined;
    if (decimalsIn(text) > decimalsFor(units)) return undefined;
  }
  const tidied = text.replace(/^0+(?=\d)/, "");
  const normalized = tidied.startsWith(".") ? `0${tidied}` : tidied || "0";
  if (!allowOversized && significantDigits(normalized) > MAX_SIGNIFICANT) {
    return undefined;
  }
  return normalized;
}

/** What an amount reads after pressing a key: a digit, "." or "delete". */
export function pressAmount(text: string, key: string, units: Units): string {
  if (key === "delete") return text.slice(0, -1) || "0";
  return tidy(text + key, units) ?? text;
}

/**
 * Reads what a keyboard left in the field. Some have a comma for the decimal point, and what is pasted may
 * group its digits. "1,000" could be either, so when it is pasted it is refused.
 */
export function typeAmount(before: string, text: string, units: Units): string {
  const compact = text.replace(/[\s\u200e\u200f]|US\$|\$/g, "");
  const plain =
    /^\d{1,3}(,\d{3})+\.\d*$/.test(compact) ||
    /^\d{1,3}(,\d{3}){2,}$/.test(compact) ||
    /^\d{1,2}(,\d{2})*,\d{3}\.\d*$/.test(compact) ||
    /^\d{1,2}(,\d{2})+,\d{3}$/.test(compact)
      ? compact.replaceAll(",", "")
      : /^\d{1,3}(\.\d{3})+,\d*$/.test(compact)
        ? compact.replaceAll(".", "").replace(",", ".")
        : /^\d{1,3}(\.\d{3}){2,}$/.test(compact)
          ? compact.replaceAll(".", "")
          : /^\d*,\d*$/.test(compact) && !/^\d{1,3},\d{3}$/.test(compact)
            ? compact.replace(",", ".")
            : compact;
  // Deleting characters from a Max/flipped value (e.g. >15 significant digits) must never be blocked.
  const isDeleting = plain.length < before.length;
  return tidy(plain, units, isDeleting) ?? before;
}

/**
 * Enough to see that it arrives: about a dollar's worth, and never more than a hundredth of the balance. The
 * bridge can ask for more than that. Returns `0n` when no valid amount fits within `[least, balance]`.
 */
export function testAmount(
  balance: bigint,
  { decimals, price }: Units,
  least = 0n,
): bigint {
  if (balance <= 0n || least > balance) return 0n;
  const share = balance / 100n || 1n;
  let dollar: bigint | undefined;
  if (price !== undefined && Number.isFinite(price) && price > 0) {
    const oneDollar = amountValue({ text: "1" }, { decimals, price });
    dollar = oneDollar > 0n ? oneDollar : 1n;
  }
  const test = dollar !== undefined && dollar < share ? dollar : share;
  const chosen = test > least ? test : least;
  return chosen <= balance ? chosen : balance;
}
