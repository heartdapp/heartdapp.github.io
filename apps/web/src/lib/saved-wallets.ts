import { useMemo } from "react";
import { type Address, getAddress, isAddress } from "viem";
import { clearSentForAccount } from "./bridge-query";
import { isDemo } from "./demo";
import { clearWalletHistory } from "./history-cache";
import { setting } from "./settings";

/** An address someone added by hand. It is only watched; the site cannot act for it. */
export type SavedWallet = { address: Address; name: string };

/** A parsed payment destination, preserving any explicit EIP-681 chain ID. */
export type PaymentTarget = { address: Address; chainId?: 1 | 369 };

export const MAX_NAME_LENGTH = 40;
export const MAX_WALLETS = 50;

const SUPPORTED_CHAINS = new Set<number>([1, 369]);
const ALLOWED_PAYMENT_PARAMS = new Set([
  "value",
  "gas",
  "gasLimit",
  "gasPrice",
]);
const NUMERIC_PARAM_VALUE = /^\d+(?:\.\d+)?(?:e\d+)?$/i;

function normalizeHexDigits(digits: string): Address | undefined {
  // Mixed capitals are a checksum, which catches typos. All capitals carry none.
  const address = `0x${digits === digits.toUpperCase() ? digits.toLowerCase() : digits}`;
  return isAddress(address) ? getAddress(address) : undefined;
}

/**
 * Parses a plain EVM address or an EIP-681 payment URI on a supported chain (`1 | 369`).
 * Requires the `ethereum:` prefix whenever `@chainId` or `?query` is present, refuses unsupported
 * chain IDs, refuses contract calls (`/function(...)`), and refuses calldata/unknown query params.
 */
export function parsePaymentTarget(text: string): PaymentTarget | undefined {
  const compact = text.replace(/\s/g, "");
  const plain = compact.match(/^0x([0-9a-f]{40})$/i);
  if (plain?.[1]) {
    const address = normalizeHexDigits(plain[1]);
    return address ? { address } : undefined;
  }

  const uri = compact.match(
    /^ethereum:(?:pay-)?0x([0-9a-f]{40})(?:@(\d+))?(?:\?([^#]*))?$/i,
  );
  if (!uri?.[1]) return undefined;

  const [, digits, chainText, queryText] = uri;
  let chainId: 1 | 369 | undefined;
  if (chainText !== undefined) {
    const parsed = Number(chainText);
    if (!Number.isSafeInteger(parsed) || !SUPPORTED_CHAINS.has(parsed)) {
      return undefined;
    }
    chainId = parsed as 1 | 369;
  }

  if (queryText !== undefined) {
    if (queryText === "") return undefined;
    for (const part of queryText.split("&")) {
      const eq = part.indexOf("=");
      if (eq <= 0) return undefined;
      const key = part.slice(0, eq);
      const val = part.slice(eq + 1);
      if (!ALLOWED_PAYMENT_PARAMS.has(key) || !NUMERIC_PARAM_VALUE.test(val)) {
        return undefined;
      }
    }
  }

  const address = normalizeHexDigits(digits);
  if (!address) return undefined;
  return chainId !== undefined ? { address, chainId } : { address };
}

/**
 * Finds the address in pasted or scanned text: a plain address, or the "ethereum:0x…@1" form many
 * wallets put in their QR codes. Links that call a contract, target unsupported chains, or carry
 * non-payment parameters are refused.
 */
export function parseAddress(text: string): Address | undefined {
  return parsePaymentTarget(text)?.address;
}

/** Reads what was stored, deduplicating normalized addresses and leaving out damaged/demo ones. */
export function parseSavedWallets(stored: string): SavedWallet[] {
  let list: unknown;
  try {
    list = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const unique = new Map<Address, SavedWallet>();
  for (const item of list) {
    if (unique.size >= MAX_WALLETS) break;
    const rawAddress =
      item && typeof item === "object"
        ? (item as { address?: unknown }).address
        : undefined;
    const address =
      typeof rawAddress === "string" ? parseAddress(rawAddress) : undefined;
    if (!address || isDemo(address) || unique.has(address)) continue;
    const rawName = (item as { name?: unknown }).name;
    const name = typeof rawName === "string" ? rawName : "";
    unique.set(address, { address, name: name.slice(0, MAX_NAME_LENGTH) });
  }
  return [...unique.values()];
}

const stored = setting<string>(
  "wallets",
  "[]",
  (value): value is string => value !== "",
);
const read = () => parseSavedWallets(stored.get());

function normalizeAddress(address: Address): Address | undefined {
  return isAddress(address) ? getAddress(address) : undefined;
}

/** Adds a wallet, or renames the one with the same address. Refuses the keyless demo address. */
export function saveWallet(wallet: SavedWallet): boolean {
  const address = normalizeAddress(wallet.address);
  if (!address || isDemo(address)) return false;
  const entry: SavedWallet = {
    address,
    name: wallet.name.slice(0, MAX_NAME_LENGTH),
  };
  const wallets = read();
  const index = wallets.findIndex((one) => one.address === address);
  if (index === -1) {
    if (wallets.length >= MAX_WALLETS) return false;
    wallets.push(entry);
  } else {
    wallets[index] = entry;
  }
  stored.set(JSON.stringify(wallets));
  return true;
}

/** Renames an existing saved wallet without resurrecting one removed in another tab. */
export function renameWallet(address: Address, name: string): boolean {
  const normalized = normalizeAddress(address);
  if (!normalized || isDemo(normalized)) return false;
  const wallets = read();
  const index = wallets.findIndex((one) => one.address === normalized);
  if (index === -1) return false;
  wallets[index] = {
    address: normalized,
    name: name.slice(0, MAX_NAME_LENGTH),
  };
  stored.set(JSON.stringify(wallets));
  return true;
}

export function removeWallet(address: Address): void {
  const normalized = normalizeAddress(address);
  if (!normalized) return;
  stored.set(
    JSON.stringify(read().filter((wallet) => wallet.address !== normalized)),
  );
  clearWalletHistory(normalized);
  clearSentForAccount(normalized);
}

export function useSavedWallets(): SavedWallet[] {
  const text = stored.use();
  return useMemo(() => parseSavedWallets(text), [text]);
}
