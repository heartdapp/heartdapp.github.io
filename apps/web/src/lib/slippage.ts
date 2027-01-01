export const SLIPPAGE_PRESETS = ["0.1", "0.5", "1"];
const MAX_PERCENT = 50;
const MAX_DECIMALS = 4;

export const isSlippage = (value: string): value is string =>
  /^\d+(\.\d{1,4})?$/.test(value) && Number(value) <= MAX_PERCENT;

export const decimalsIn = (typed: string) => typed.split(".")[1]?.length ?? 0;

/** What a percentage reads after pressing a key: a digit, "." or "delete". */
export function pressKey(typed: string, key: string): string {
  if (key === "delete") return typed.slice(0, -1) || "0";
  if (key === ".") return typed.includes(".") ? typed : `${typed}.`;
  if (!/^\d$/.test(key)) return typed;
  const next = typed === "0" ? key : typed + key;
  if (decimalsIn(next) > MAX_DECIMALS) return typed;
  return Number(next) > MAX_PERCENT ? String(MAX_PERCENT) : next;
}
