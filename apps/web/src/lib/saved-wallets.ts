import { useMemo } from "react";
import { type Address, getAddress, isAddress } from "viem";
import { setting } from "./settings";

/** An address someone added by hand. It is only watched; the site cannot act for it. */
export type SavedWallet = { address: Address; name: string };

export const MAX_NAME_LENGTH = 40;

/**
 * Finds the address in pasted or scanned text: a plain address, or the "ethereum:0x…@1" form many
 * wallets put in their QR codes. Links that call a contract are refused, because the address they
 * start with is the contract's.
 */
export function parseAddress(text: string): Address | undefined {
  const [, digits] =
    text
      .replace(/\s/g, "")
      .match(/^(?:ethereum:(?:pay-)?)?0x([0-9a-f]{40})(?:@\d+)?(?:\?.*)?$/i) ??
    [];
  if (!digits) return undefined;
  // Mixed capitals are a checksum, which catches typos. All capitals carry none.
  const address = `0x${digits === digits.toUpperCase() ? digits.toLowerCase() : digits}`;
  return isAddress(address) ? getAddress(address) : undefined;
}

/** Reads what was stored, leaving out anything that isn't a saved wallet. */
export function parseSavedWallets(stored: string): SavedWallet[] {
  let list: unknown;
  try {
    list = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const address =
      typeof item?.address === "string" && parseAddress(item.address);
    if (!address) return [];
    const name = typeof item.name === "string" ? item.name : "";
    return [{ address, name: name.slice(0, MAX_NAME_LENGTH) }];
  });
}

const stored = setting<string>(
  "wallets",
  "[]",
  (value): value is string => value !== "",
);
const read = () => parseSavedWallets(stored.get());

/** Adds a wallet, or renames the one with the same address. */
export function saveWallet(wallet: SavedWallet) {
  const wallets = read();
  const index = wallets.findIndex(({ address }) => address === wallet.address);
  if (index === -1) wallets.push(wallet);
  else wallets[index] = wallet;
  stored.set(JSON.stringify(wallets));
}

export function removeWallet(address: Address) {
  stored.set(
    JSON.stringify(read().filter((wallet) => wallet.address !== address)),
  );
}

export function useSavedWallets(): SavedWallet[] {
  const text = stored.use();
  return useMemo(() => parseSavedWallets(text), [text]);
}
