import { tokenList } from "@heartican/contracts";

const BLOCKCHAINS = "../../../../packages/contracts/blockchains";

// Part of the site, so no other server learns what someone holds. Only the ones shown are loaded.
const logos = import.meta.glob<string>(
  "../../../../packages/contracts/blockchains/*/{info,assets/*}/logo.{svg,png}",
  { eager: true, query: "?url&no-inline", import: "default" },
);
const logoIn = (folder: string) =>
  logos[`${BLOCKCHAINS}/${folder}/logo.svg`] ??
  logos[`${BLOCKCHAINS}/${folder}/logo.png`];

export interface TokenInfo {
  name: string;
  logo?: string;
  isStablecoin: boolean;
}

// By symbol, like the portfolio's holdings. The list has Ethereum first, so its names are used.
const tokens = new Map<string, TokenInfo>([
  [
    "ETH",
    { name: "Ethereum", logo: logoIn("ethereum/info"), isStablecoin: false },
  ],
  [
    "PLS",
    {
      name: "PulseChain",
      logo: logoIn("pulsechain/info"),
      isStablecoin: false,
    },
  ],
]);
for (const { chainId, address, symbol, name, tags } of tokenList.tokens) {
  if (tokens.has(symbol)) continue;
  const chain = chainId === 1 ? "ethereum" : "pulsechain";
  tokens.set(symbol, {
    name,
    logo: logoIn(`${chain}/assets/${address}`),
    isStablecoin: tags.includes("stablecoin"),
  });
}

export const tokenInfo = (symbol: string): TokenInfo =>
  tokens.get(symbol) ?? { name: symbol, isStablecoin: false };
