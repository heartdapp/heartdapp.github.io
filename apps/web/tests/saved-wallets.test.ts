import { expect, test } from "vitest";
import { cleanPastedAddress } from "../src/components/address-field";
import { parseEnsName } from "../src/lib/ens";
import { portfolioAccounts } from "../src/lib/portfolio-query";
import { parseAddress, parseSavedWallets } from "../src/lib/saved-wallets";

const ADDRESS = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";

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
