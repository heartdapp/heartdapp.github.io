/**
 * Token list and contract index. ABIs are in `@heartdapp/contracts/abis`, so apps bundle only the ones they import.
 */
import type * as abis from "./abis/index.js";
import contractsJson from "./contracts.json" with { type: "json" };
import tokensJson from "./tokens.json" with { type: "json" };

export type Address = `0x${string}`;
export type Hash = `0x${string}`;
export type ChainId = 1 | 369;
export type LogoFormat = "png" | "svg";

type AbiExport = keyof typeof abis;
/** `"hex"` means the `hexAbi` export of `@heartdapp/contracts/abis`. */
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

const LOWERCASE_ADDRESS = /^0x[0-9a-f]{40}$/;

const key = (chainId: number, address: string) =>
  `${chainId}_${address.toLowerCase()}`;

function getChain(chainId: number): Chain {
  if (!Object.hasOwn(chains, chainId)) {
    throw new Error(`Unknown chainId: ${chainId}`);
  }
  return chains[chainId as ChainId];
}

function assertLowercaseAddress(address: string, context: string): void {
  if (!LOWERCASE_ADDRESS.test(address)) {
    throw new Error(
      `Address must be lowercase 20-byte hex (${context}): ${address}`,
    );
  }
}

/** Validates registry invariants and builds lookup maps, throwing on duplicates or malformed entries. */
export function validateRegistry(
  list: TokenList,
  listContracts: readonly Contract[],
): {
  tokensByKey: Map<string, Token>;
  contractsByKey: Map<string, Contract>;
} {
  const tokensByKey = new Map<string, Token>();
  const symbolsByChain = new Map<number, Set<string>>();

  for (const token of list.tokens) {
    const chain = getChain(token.chainId);
    assertLowercaseAddress(
      token.address,
      `token ${token.chainId}:${token.symbol}`,
    );
    const tokenKey = key(token.chainId, token.address);
    if (tokensByKey.has(tokenKey)) {
      throw new Error(
        `Duplicate token (chainId, address): ${token.chainId}:${token.address}`,
      );
    }
    tokensByKey.set(tokenKey, token);

    const upperSymbol = token.symbol.toUpperCase();
    if (upperSymbol === chain.nativeCurrency.symbol.toUpperCase()) {
      throw new Error(
        `Token symbol collides with native currency: ${token.chainId}:${token.symbol}`,
      );
    }
    let seenSymbols = symbolsByChain.get(token.chainId);
    if (!seenSymbols) {
      seenSymbols = new Set();
      symbolsByChain.set(token.chainId, seenSymbols);
    }
    if (seenSymbols.has(upperSymbol)) {
      throw new Error(
        `Duplicate token (chainId, symbol): ${token.chainId}:${token.symbol}`,
      );
    }
    seenSymbols.add(upperSymbol);
  }

  const contractsByKey = new Map<string, Contract>();
  for (const contract of listContracts) {
    getChain(contract.chainId);
    assertLowercaseAddress(
      contract.address,
      `contract ${contract.chainId}:${contract.name}`,
    );
    if (contract.implementation !== undefined) {
      assertLowercaseAddress(
        contract.implementation,
        `contract implementation ${contract.chainId}:${contract.name}`,
      );
    }
    const contractKey = key(contract.chainId, contract.address);
    if (contractsByKey.has(contractKey)) {
      throw new Error(
        `Duplicate contract (chainId, address): ${contract.chainId}:${contract.address}`,
      );
    }
    contractsByKey.set(contractKey, contract);

    if (contract.tokens !== undefined) {
      if (contract.tokens.length !== 2) {
        throw new Error(
          `Pool must list exactly 2 tokens: ${contract.chainId}:${contract.address}`,
        );
      }
      for (const tokenAddress of contract.tokens) {
        assertLowercaseAddress(
          tokenAddress,
          `pool token ${contract.chainId}:${contract.address}`,
        );
        if (!tokensByKey.has(key(contract.chainId, tokenAddress))) {
          throw new Error(
            `Pool ${contract.chainId}:${contract.address} references unknown token ${tokenAddress}`,
          );
        }
      }
      if (!(contract.tokens[0] < contract.tokens[1])) {
        throw new Error(
          `Pool ${contract.chainId}:${contract.address} tokens out of order: [${contract.tokens[0]}, ${contract.tokens[1]}]`,
        );
      }
    }
  }

  return { tokensByKey, contractsByKey };
}

export const tokenList = tokensJson as TokenList;
export const contracts = contractsJson as Contract[];

const { tokensByKey, contractsByKey } = validateRegistry(tokenList, contracts);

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
  const chain = getChain(chainId);
  const contract = getContract(chainId, address);
  if (!contract?.logos?.includes(format)) return undefined;
  return `blockchains/${chain.slug}/assets/${contract.address}/logo.${format}`;
}

/** Path inside this package of the ETH or PLS logo. */
export function getNativeLogoPath(
  chainId: ChainId,
  format: LogoFormat = "png",
): string | undefined {
  const { slug, nativeCurrency } = getChain(chainId);
  if (!nativeCurrency.logos.includes(format)) return undefined;
  return `blockchains/${slug}/info/logo.${format}`;
}
