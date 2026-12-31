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

export const tokenColor = (symbol: string) =>
  `var(--${TOKEN_COLORS[symbol] ?? "coral"})`;
