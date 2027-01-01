import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanPastedAddress } from "../src/components/address-field";
import { DEMO_ACCOUNT, isDemo } from "../src/lib/demo";
import { parseEnsName } from "../src/lib/ens";
import { portfolioAccounts } from "../src/lib/portfolio-query";
import {
  MAX_NAME_LENGTH,
  MAX_WALLETS,
  parseAddress,
  parsePaymentTarget,
  parseSavedWallets,
  removeWallet,
  renameWallet,
  saveWallet,
} from "../src/lib/saved-wallets";

const ADDRESS = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const OTHER = "0x00000000219ab540356cBB839Cbe05303d7705Fa";

function createFakeStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", createFakeStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("finds the address in the forms wallets share", () => {
  for (const text of [
    ADDRESS,
    ADDRESS.toLowerCase(),
    `0x${ADDRESS.slice(2).toUpperCase()}`,
    ` ${ADDRESS.slice(0, 21)}\n${ADDRESS.slice(21)} `,
    `ethereum:${ADDRESS}`,
    `ethereum:${ADDRESS}@369`,
    `ethereum:pay-${ADDRESS}@1?value=1e18`,
  ]) {
    expect(parseAddress(text), text).toBe(ADDRESS);
  }
});

test("refuses anything that is not one wallet address", () => {
  for (const text of [
    "",
    "0x",
    ADDRESS.slice(0, -1),
    `${ADDRESS}0`,
    // One capital changed, so the checksum no longer matches.
    ADDRESS.replace("dA6B", "da6B"),
    // The address in front is the token's contract, not a wallet.
    `ethereum:${ADDRESS}@1/transfer?address=${ADDRESS}&uint256=1`,
    `wc:${ADDRESS}`,
    `https://example.com/${ADDRESS}`,
  ]) {
    expect(parseAddress(text), text).toBeUndefined();
  }
});

test("reads saved wallets and leaves out damaged ones", () => {
  const saved = [{ address: ADDRESS, name: "Savings" }];
  expect(parseSavedWallets(JSON.stringify(saved))).toEqual(saved);
  expect(
    parseSavedWallets(
      JSON.stringify([null, 1, {}, { address: "0x1" }, { address: ADDRESS }]),
    ),
  ).toEqual([{ address: ADDRESS, name: "" }]);
  expect(parseSavedWallets("{")).toEqual([]);
  expect(parseSavedWallets("{}")).toEqual([]);
});

test("counts a wallet once when it is both connected and saved", () => {
  const other = "0x00000000219ab540356cBB839Cbe05303d7705Fa";
  const saved = [
    { address: other, name: "" },
    { address: ADDRESS, name: "Savings" },
  ] as const;
  const connected = ADDRESS.toLowerCase() as `0x${string}`;
  expect(portfolioAccounts(connected, [...saved])).toEqual([ADDRESS, other]);
  expect(portfolioAccounts(undefined, [...saved])).toEqual([other, ADDRESS]);
  expect(portfolioAccounts(undefined, [])).toEqual([]);
});

test("recognizes ENS names", () => {
  expect(parseEnsName("Vitalik.eth")).toBe("vitalik.eth");
  expect(parseEnsName("pay.vitalik.eth")).toBe("pay.vitalik.eth");
  for (const text of [
    "",
    "vitalik",
    "vitalik.",
    "vitalik.e",
    ".eth",
    "a..eth",
    "https://vitalik.eth",
    ADDRESS,
  ]) {
    expect(parseEnsName(text), text).toBeUndefined();
  }
});

test("cleans pasted text while keeping arbitrary clipboard contents", () => {
  expect(cleanPastedAddress(`ethereum:${ADDRESS.toLowerCase()}@1`)).toBe(
    ADDRESS,
  );
  expect(cleanPastedAddress("  vitalik.eth\n")).toBe("vitalik.eth");
  expect(cleanPastedAddress("  hello\tworld\r\n")).toBe("helloworld");
  expect(cleanPastedAddress("some clipboard text")).toBe("some clipboard text");
  expect(cleanPastedAddress(" \n\t ")).toBe("");
});

test("parsePaymentTarget preserves supported chainId and rejects unsupported chains/calldata/non-URI suffixes (M61)", () => {
  expect(parsePaymentTarget(ADDRESS)).toEqual({ address: ADDRESS });
  expect(parsePaymentTarget(`ethereum:${ADDRESS}@1`)).toEqual({
    address: ADDRESS,
    chainId: 1,
  });
  expect(
    parsePaymentTarget(`ethereum:pay-${ADDRESS}@369?value=1e18&gas=21000`),
  ).toEqual({
    address: ADDRESS,
    chainId: 369,
  });
  expect(
    parsePaymentTarget(
      `ethereum:${ADDRESS}@1?gasLimit=21000&gasPrice=1000000000`,
    ),
  ).toEqual({ address: ADDRESS, chainId: 1 });

  for (const rejected of [
    // Unsupported chain IDs (Base, Polygon, Arbitrum, Sepolia, zero)
    `ethereum:${ADDRESS}@8453`,
    `ethereum:${ADDRESS}@137`,
    `ethereum:${ADDRESS}@42161`,
    `ethereum:${ADDRESS}@11155111`,
    `ethereum:${ADDRESS}@0`,
    // Missing ethereum: prefix when @chainId or ?query is present
    `${ADDRESS}@1`,
    `${ADDRESS}@369`,
    `${ADDRESS}?value=1e18`,
    // Disallowed calldata or arbitrary query parameters
    `ethereum:${ADDRESS}@1?data=0xa9059cbb00`,
    `ethereum:${ADDRESS}@1?value=1&foo=bar`,
    `ethereum:${ADDRESS}@1?`,
    `ethereum:${ADDRESS}@1?value=abc`,
    `ethereum:${ADDRESS}@1#frag`,
  ]) {
    expect(parsePaymentTarget(rejected), rejected).toBeUndefined();
    expect(parseAddress(rejected), rejected).toBeUndefined();
  }
});

test("isDemo is case-insensitive and refuses saving or reading DEMO_ACCOUNT (M62)", () => {
  expect(isDemo(DEMO_ACCOUNT)).toBe(true);
  expect(isDemo(DEMO_ACCOUNT.toLowerCase() as `0x${string}`)).toBe(true);
  expect(
    isDemo(`0x${DEMO_ACCOUNT.slice(2).toUpperCase()}` as `0x${string}`),
  ).toBe(true);
  expect(isDemo(ADDRESS)).toBe(false);
  expect(isDemo(undefined)).toBe(false);

  expect(saveWallet({ address: DEMO_ACCOUNT, name: "Burn" })).toBe(false);
  expect(
    saveWallet({
      address: DEMO_ACCOUNT.toLowerCase() as `0x${string}`,
      name: "Burn",
    }),
  ).toBe(false);
  expect(
    parseSavedWallets(
      JSON.stringify([
        { address: DEMO_ACCOUNT.toLowerCase(), name: "Demo" },
        { address: ADDRESS, name: "Real" },
      ]),
    ),
  ).toEqual([{ address: ADDRESS, name: "Real" }]);
});

test("deduplicates, caps, normalizes, clamps, and prevents resurrection on rename (M68, M64)", () => {
  // Deduplicates mixed-case addresses.
  expect(
    parseSavedWallets(
      JSON.stringify([
        { address: ADDRESS.toLowerCase(), name: "First" },
        { address: ADDRESS, name: "Second" },
      ]),
    ),
  ).toEqual([{ address: ADDRESS, name: "First" }]);

  // Caps list length at MAX_WALLETS.
  const oversized = Array.from({ length: MAX_WALLETS + 10 }, (_, index) => ({
    address: `0x${(index + 1).toString(16).padStart(40, "0")}`,
    name: `W${index}`,
  }));
  expect(parseSavedWallets(JSON.stringify(oversized))).toHaveLength(
    MAX_WALLETS,
  );

  // saveWallet normalizes address casing and clamps name length.
  const longName = "A".repeat(MAX_NAME_LENGTH + 15);
  expect(
    saveWallet({
      address: ADDRESS.toLowerCase() as `0x${string}`,
      name: longName,
    }),
  ).toBe(true);
  expect(
    parseSavedWallets(localStorage.getItem("heartdapp.wallets") ?? ""),
  ).toEqual([{ address: ADDRESS, name: "A".repeat(MAX_NAME_LENGTH) }]);

  // renameWallet updates existing entries and refuses to resurrect deleted ones.
  expect(renameWallet(ADDRESS.toLowerCase() as `0x${string}`, "Renamed")).toBe(
    true,
  );
  expect(
    parseSavedWallets(localStorage.getItem("heartdapp.wallets") ?? ""),
  ).toEqual([{ address: ADDRESS, name: "Renamed" }]);

  removeWallet(ADDRESS.toLowerCase() as `0x${string}`);
  expect(
    parseSavedWallets(localStorage.getItem("heartdapp.wallets") ?? ""),
  ).toEqual([]);
  expect(renameWallet(ADDRESS, "Resurrected")).toBe(false);
  expect(renameWallet(OTHER, "NeverExisted")).toBe(false);
  expect(
    parseSavedWallets(localStorage.getItem("heartdapp.wallets") ?? ""),
  ).toEqual([]);
});
