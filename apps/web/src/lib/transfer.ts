import { contracts, tokenList } from "@heartican/contracts";
import {
  getConnection,
  sendTransaction,
  simulateContract,
  switchChain,
  waitForTransactionReceipt,
  writeContract,
} from "@wagmi/core";
import {
  type Address,
  erc20Abi,
  type Hash,
  parseUnits,
  zeroAddress,
} from "viem";
import type { Config } from "wagmi";
import type { MessageKey } from "../i18n/en";
import { portfolioChains } from "./snapshot";
import { type ChainSnapshot, tokensOn } from "./valuation";

type ChainId = (typeof portfolioChains)[number]["id"];

/** What one wallet holds of a token on one chain, exactly. */
export interface TokenBalance {
  chainId: ChainId;
  /** Missing for ETH and PLS. */
  token?: Address;
  decimals: number;
  balance: bigint;
}

/** The chains a token is on. */
export const chainsOf = (symbol: string) =>
  portfolioChains.filter(
    (chain) =>
      chain.symbol === symbol ||
      tokensOn(chain.id).some((token) => token.symbol === symbol),
  );

/** Where one wallet holds a token. Takes that wallet's snapshots only. */
export function balancesOf(
  snapshots: ChainSnapshot[],
  symbol: string,
): TokenBalance[] {
  return chainsOf(symbol).flatMap(({ id: chainId, symbol: native }) => {
    const snapshot = snapshots.find((one) => one.chainId === chainId);
    if (!snapshot) return [];
    if (native === symbol) {
      const { balance } = snapshot.native;
      return balance > 0n ? [{ chainId, decimals: 18, balance }] : [];
    }
    return tokensOn(chainId)
      .filter((token) => token.symbol === symbol)
      .map(({ address, decimals }) => ({
        chainId,
        token: address,
        decimals,
        balance: snapshot.balances.get(address) ?? 0n,
      }))
      .filter(({ balance }) => balance > 0n);
  });
}

/**
 * Tidies a typed amount. Some phones' number pads have a comma for the decimal point. In "1,000" it
 * could mean either, so that stays as it is and is refused.
 */
export function tidyAmount(text: string): string {
  const compact = text.replace(/\s/g, "");
  return /^\d*,\d*$/.test(compact) && !/^\d{1,3},\d{3}$/.test(compact)
    ? compact.replace(",", ".")
    : compact;
}

/** Reads an amount in the token's smallest unit, or nothing if it isn't one the token can represent. */
export function parseAmount(
  text: string,
  decimals: number,
): bigint | undefined {
  if (!/^(?=.*\d)\d*(?:\.\d*)?$/.test(text)) return undefined;
  const [, fraction = ""] = text.split(".");
  // parseUnits would round the extra digits.
  if (fraction.length > decimals) return undefined;
  const value = parseUnits(text, decimals);
  return value > 0n ? value : undefined;
}

// Lowercase, on any chain, because most of these have the same address on both.
const knownContracts = new Set<string>([
  zeroAddress,
  ...contracts.map(({ address }) => address),
  ...tokenList.tokens.map(({ address }) => address),
]);

/** Why tokens should not go to an address, if there is a reason. */
export function recipientProblem(
  to: Address,
  from: Address,
): MessageKey | undefined {
  if (knownContracts.has(to.toLowerCase())) return "recipientContract";
  return to.toLowerCase() === from.toLowerCase() ? "recipientSelf" : undefined;
}

export interface Transfer {
  from: Address;
  to: Address;
  value: bigint;
  held: TokenBalance;
}

/** Asks the connected wallet to send, and returns once it has. */
export async function sendToken(
  config: Config,
  { from: account, to, value, held: { chainId, token } }: Transfer,
): Promise<Hash> {
  // Run without sending first, so a transfer that would fail never reaches the wallet.
  const simulated =
    token &&
    (await simulateContract(config, {
      account,
      chainId,
      address: token,
      abi: erc20Abi,
      functionName: "transfer",
      args: [to, value],
    }));
  if (simulated && !simulated.result) throw new Error("Transfer refused");
  if (getConnection(config).chainId !== chainId) {
    await switchChain(config, { chainId });
  }
  return simulated
    ? writeContract(config, simulated.request)
    : sendTransaction(config, { account, chainId, to, value });
}

/** Waits until a transaction is in a block. Throws if it failed there, or something else took its place. */
export async function confirmTransaction(
  config: Config,
  { chainId, hash }: { chainId: ChainId; hash: Hash },
  onHash: (hash: Hash) => void,
) {
  let replaced = false;
  await waitForTransactionReceipt(config, {
    chainId,
    hash,
    onReplaced({ reason, transaction }) {
      onHash(transaction.hash);
      // Raising the fee sends the same transfer again under a new hash.
      replaced = reason !== "repriced";
    },
  });
  if (replaced) throw new Error("Transaction replaced");
}
