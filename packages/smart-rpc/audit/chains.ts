import type { Hex } from "viem";

import { ETHEREUM_MAINNET_REGISTRY } from "../src/ethereum/registry.js";
import { PULSECHAIN_MAINNET_REGISTRY } from "../src/pulsechain/registry.js";

export interface AuditedEndpoint {
  readonly url: string;
  readonly unsupportedMethods?: readonly string[] | undefined;
}

export interface AuditedChain {
  readonly name: string;
  readonly chainId: number;
  readonly registry: readonly AuditedEndpoint[];
  /** A block after the two chains split, so its hash proves which chain an endpoint serves. */
  readonly checkpoint: { readonly number: number; readonly hash: Hex };
  /** An immutable WETH9 contract: `totalSupply()` always equals its own native balance. */
  readonly wrapped: { readonly address: Hex; readonly codeHash: Hex };
}

// Pinned 2026-12-30: every default endpoint of each chain returned the same values.
export const ETHEREUM: AuditedChain = {
  name: "Ethereum",
  chainId: 1,
  registry: ETHEREUM_MAINNET_REGISTRY,
  checkpoint: {
    number: 17_299_360,
    hash: "0xa26c85bdfa4ba83b6860032be966e13fd0ae5d7112530044dd99c1e059ce85b8",
  },
  wrapped: {
    address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
    codeHash:
      "0xd0a06b12ac47863b5c7be4185c2deaad1c61557033f56c7d4ea74429cbb25e23",
  },
};

export const PULSECHAIN: AuditedChain = {
  name: "PulseChain",
  chainId: 369,
  registry: PULSECHAIN_MAINNET_REGISTRY,
  checkpoint: {
    number: 17_299_360,
    hash: "0xe72b0816bcee4587ac1af8093e4901216bd78873b632839d4e0b22e882da1226",
  },
  wrapped: {
    address: "0xA1077a294dDE1B09bB078844df40758a5D0f9a27",
    codeHash:
      "0x20d9ee27769dc319fdba929c8e2d7d872915cd9b1a44413983b1dcec341ae72e",
  },
};
