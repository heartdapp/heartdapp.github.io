/**
 * Each token's color, by its name in palette.css. Every asset with a price has its own, so it looks the
 * same in every wallet. The common ones were chosen to stay distinct when color blind.
 */
export const TOKEN_COLORS: Record<string, string> = {
  ETH: "blue",
  USDC: "cyan",
  HEX: "rose",
  PLS: "violet",
  DAI: "gold",
  WETH: "orange",
  PLSX: "mint",
  INC: "green",
  HDRN: "orchid",
  ICSA: "magenta",
  WPLS: "periwinkle",
  TEAM: "red",
  MAXI: "indigo",
  DECI: "coral",
  LUCKY: "emerald",
  TRIO: "teal",
  BASE: "copper",
  COM: "pink",
};

/**
 * Distinct colors for unpriced tokens that do not yet have palette.css variables,
 * so they never silently collide with DECI ("coral").
 */
export const EXTRA_TOKEN_COLORS: Record<string, string> = {
  POLY: "var(--lime, #94d82d)",
  WATER: "var(--sky, #38bdf8)",
};

export const tokenColor = (symbol: string) =>
  Object.hasOwn(TOKEN_COLORS, symbol)
    ? `var(--${TOKEN_COLORS[symbol]})`
    : Object.hasOwn(EXTRA_TOKEN_COLORS, symbol)
      ? EXTRA_TOKEN_COLORS[symbol]
      : "var(--coral)";
