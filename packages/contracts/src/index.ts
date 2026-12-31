/**
 * Token list and contract index. ABIs are in `@heartican/contracts/abis`, so apps bundle only the ones they import.
 */
import type * as abis from "./abis/index.js";
import contractsJson from "./contracts.json" with { type: "json" };
import tokensJson from "./tokens.json" with { type: "json" };

export type Address = `0x${string}`;
export type Hash = `0x${string}`;
export type ChainId = 1 | 369;
export type LogoFormat = "png" | "svg";

type AbiExport = keyof typeof abis;
/** `"hex"` means the `hexAbi` export of `@heartican/contracts/abis`. */
export type AbiName = AbiExport extends `${infer Name}Abi` ? Name : never;

/** A token in the Uniswap token list format, with a lowercase address. */
export interface Token {
  chainId: ChainId;
  address: Address;
  name: string;
  symbol: string;
  decimals: number;
  /** Missing when the project never made a logo. */
  logoURI?: string;
  tags: string[];
  extensions?: { protocol: string; website: string; color: string };
}

export interface TokenList {
  name: string;
  timestamp: string;
  version: { major: number; minor: number; patch: number };
  keywords: string[];
  tags: Record<string, { name: string; description: string }>;
  tokens: Token[];
}

export interface Contract {
  chainId: ChainId;
  address: Address;
  name: string;
  /** Its symbol on the chain, when the token list gives it another so it isn't taken for the original. */
  symbol?: string;
  /** Name in the Solidity source. */
  contractName: string;
  type: "erc20" | "erc721" | "pool" | "contract";
  abi: AbiName;
  /** Set for proxies. `abi` describes this contract, but calls go to `address`. */
  implementation?: Address;
  /** keccak256 of the deployed bytecode. `bun run verify:contracts` checks it. */
  codeHash: Hash;
  implementationCodeHash?: Hash;
  /** The explorer has no verified source, so the ABI is unconfirmed. */
  unverified?: true;
  /** The project's own page that gives this address, when no token list has it. `verify:contracts` reads it. */
  listedOn?: string;
  logos?: LogoFormat[];
  /** token0 and token1 of a pool. */
  tokens?: [Address, Address];
  /** Uniswap V3 fee in hundredths of a basis point. */
  fee?: number;
  /** A pool the site swaps through, but takes no prices from. */
  swapOnly?: true;
}

export interface Chain {
  /** Directory under `blockchains/`. */
  slug: "ethereum" | "pulsechain";
  nativeCurrency: {
    name: string;
    symbol: string;
    decimals: number;
    logos: LogoFormat[];
  };
}

export const chains: Record<ChainId, Chain> = {
  1: {
    slug: "ethereum",
    nativeCurrency: {
      name: "Ether",
      symbol: "ETH",
      decimals: 18,
      logos: ["png"],
    },
  },
  369: {
    slug: "pulsechain",
    nativeCurrency: {
      name: "Pulse",
      symbol: "PLS",
      decimals: 18,
      logos: ["png", "svg"],
    },
  },
};

export const tokenList = tokensJson as TokenList;
export const contracts = contractsJson as Contract[];

const key = (chainId: number, address: string) =>
  `${chainId}_${address.toLowerCase()}`;

const tokensByKey = new Map(
  tokenList.tokens.map((token) => [key(token.chainId, token.address), token]),
);
const contractsByKey = new Map(
  contracts.map((contract) => [
    key(contract.chainId, contract.address),
    contract,
  ]),
);

/** Accepts an address in any case. The chain matters: one address can hold different contracts on each. */
export function getToken(chainId: number, address: string): Token | undefined {
  return tokensByKey.get(key(chainId, address));
}

/** Accepts an address in any case. Includes tokens. */
export function getContract(
  chainId: number,
  address: string,
): Contract | undefined {
  return contractsByKey.get(key(chainId, address));
}

/** Path inside this package, or undefined if there is no logo in that format. */
export function getLogoPath(
  chainId: number,
  address: string,
  format: LogoFormat = "png",
): string | undefined {
  const contract = getContract(chainId, address);
  if (!contract?.logos?.includes(format)) return undefined;
  return `blockchains/${chains[contract.chainId].slug}/assets/${contract.address}/logo.${format}`;
}

/** Path inside this package of the ETH or PLS logo. */
export function getNativeLogoPath(
  chainId: ChainId,
  format: LogoFormat = "png",
): string | undefined {
  const { slug, nativeCurrency } = chains[chainId];
  if (!nativeCurrency.logos.includes(format)) return undefined;
  return `blockchains/${slug}/info/logo.${format}`;
}
