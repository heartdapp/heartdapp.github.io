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

/** Cuts extra decimals off without rounding up, so all of a balance is never more than it. */
function cut(text: string, decimals: number): string {
  const [whole = "0", fraction = ""] = text.split(".");
  const kept = fraction.slice(0, decimals).replace(/0+$/, "");
  return kept ? `${whole}.${kept}` : whole;
}

/** What an exact amount reads as. */
export function amountText(value: bigint, units: Units): string {
  const tokens = formatUnits(value, units.decimals);
  if (units.price === undefined) return cut(tokens, TOKEN_DECIMALS);
  // Dollars that were typed came out as slightly fewer tokens, and still read the same.
  const cents = Math.floor(Number(tokens) * units.price * 100 + 0.01);
  return cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100);
}

/** Reads an amount in the token's smallest unit. */
export function amountValue({ text, exact }: Amount, units: Units): bigint {
  if (exact !== undefined) return exact;
  const { decimals, price } = units;
  if (price === undefined) return parseUnits(text, decimals);
  const tokens = price > 0 ? Number(text) / price : 0;
  return parseUnits(
    tokens.toFixed(Math.min(TOKEN_DECIMALS, decimals)),
    decimals,
  );
}

/** Tidies typed text into an amount, or returns nothing when it isn't one the token can represent. */
function tidy(text: string, units: Units): string | undefined {
  if (!/^\d*\.?\d*$/.test(text) || text.length > MAX_LENGTH) return undefined;
  if (decimalsIn(text) > decimalsFor(units)) return undefined;
  const tidied = text.replace(/^0+(?=\d)/, "");
  return tidied.startsWith(".") ? `0${tidied}` : tidied || "0";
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
  return tidy(plain, units) ?? before;
}

/**
 * Enough to see that it arrives: about a dollar's worth, and never more than a hundredth of the balance. The
 * bridge can ask for more than that.
 */
export function testAmount(
  balance: bigint,
  { decimals, price }: Units,
  least = 0n,
): bigint {
  const share = balance / 100n;
  const dollar = price && amountValue({ text: "1" }, { decimals, price });
  const test = dollar && dollar < share ? dollar : share;
  return test > least ? test : least;
}
