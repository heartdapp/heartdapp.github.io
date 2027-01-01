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

const nativeInfo: Record<string, { chainId: number; info: TokenInfo }> = {
  ETH: {
    chainId: 1,
    info: {
      name: "Ethereum",
      logo: logoIn("ethereum/info"),
      isStablecoin: false,
    },
  },
  PLS: {
    chainId: 369,
    info: {
      name: "PulseChain",
      logo: logoIn("pulsechain/info"),
      isStablecoin: false,
    },
  },
};

// By symbol, like the portfolio's holdings. A token's own chain names it, not the bridge's copy of it.
const tokens = new Map<string, TokenInfo>(
  Object.entries(nativeInfo).map(([symbol, { info }]) => [symbol, info]),
);
// By chain and symbol, so chain-specific surfaces can show "… from PulseChain" / "… from Ethereum".
const tokensByChain = new Map<string, TokenInfo>(
  Object.entries(nativeInfo).map(([symbol, { chainId, info }]) => [
    `${chainId}_${symbol}`,
    info,
  ]),
);

const isCopy = ({ tags }: { tags: string[] }) =>
  Number(tags.includes("bridged"));
for (const {
  chainId,
  address,
  symbol,
  name,
  tags,
} of tokenList.tokens.toSorted((a, b) => isCopy(a) - isCopy(b))) {
  const chain = chainId === 1 ? "ethereum" : "pulsechain";
  const info: TokenInfo = {
    name,
    logo: logoIn(`${chain}/assets/${address.toLowerCase()}`),
    isStablecoin: tags.includes("stablecoin"),
  };
  if (!tokens.has(symbol)) tokens.set(symbol, info);
  tokensByChain.set(`${chainId}_${symbol}`, info);
}

/** Token display metadata. Pass `chainId` to get chain-specific names for unprefixed bridged tokens. */
export const tokenInfo = (symbol: string, chainId?: number): TokenInfo =>
  (chainId !== undefined
    ? tokensByChain.get(`${chainId}_${symbol}`)
    : undefined) ??
  tokens.get(symbol) ?? { name: symbol, isStablecoin: false };
