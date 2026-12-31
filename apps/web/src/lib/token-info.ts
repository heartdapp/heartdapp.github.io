import { tokenList } from "@heartdapp/contracts";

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

// By symbol, like the portfolio's holdings. A token's own chain names it, not the bridge's copy of it.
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
const isCopy = ({ tags }: { tags: string[] }) =>
  Number(tags.includes("bridged"));
for (const {
  chainId,
  address,
  symbol,
  name,
  tags,
} of tokenList.tokens.toSorted((a, b) => isCopy(a) - isCopy(b))) {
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
