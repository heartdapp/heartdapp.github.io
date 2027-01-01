import { readFileSync } from "node:fs";
import { contracts } from "@heartdapp/contracts";
import { keccak256 } from "viem";
import { expect, it } from "vitest";
import { fullCodes, type SavedChain, word } from "../../src/mock/chain";

const CANONICAL_ADDRESS_RE = /^0x[0-9a-f]{40}$/;
const PROXY_IMPLEMENTATION_SLOTS = [
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc", // EIP-1967
  "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3", // OZ legacy (USDC)
  "0x8ba0ed1f62da1d3048614c2c1feb566f041c8467eb00fb8294776a9179dc1643", // EternalStorage
  "0x0000000000000000000000000000000000000000000000000000000000000008", // EternalStorageProxy slot 8
] as const;

/** `bun run verify:contracts` compares the same hashes with the real chains. */
it.each([1, 369])("Demo runs the real contracts of chain %i", (chainId) => {
  const copy: SavedChain = JSON.parse(
    readFileSync(
      new URL(`../../src/mock/state/${chainId}.json`, import.meta.url),
      "utf8",
    ),
  );
  const seenAccounts = new Set<string>();
  for (const [rawAddress, account] of Object.entries(copy.accounts)) {
    expect(rawAddress, `non-canonical address key ${rawAddress}`).toMatch(
      CANONICAL_ADDRESS_RE,
    );
    expect(
      seenAccounts.has(rawAddress),
      `duplicate account ${rawAddress}`,
    ).toBe(false);
    seenAccounts.add(rawAddress);
    if (account.storage) {
      const seenSlots = new Set<string>();
      for (const rawSlot of Object.keys(account.storage)) {
        const normalized = word(rawSlot as `0x${string}`);
        expect(
          seenSlots.has(normalized),
          `duplicate storage slot ${normalized} on ${rawAddress}`,
        ).toBe(false);
        seenSlots.add(normalized);
      }
    }
  }

  const codes = fullCodes(copy.codes);
  const saved = Object.fromEntries(
    Object.entries(copy.accounts).map(([address, { code }]) => [
      address,
      code === undefined ? undefined : keccak256(codes[code] ?? "0x"),
    ]),
  );
  const listed = contracts.filter((contract) => contract.chainId === chainId);
  expect(listed).not.toHaveLength(0);
  for (const contract of listed) {
    const { name, address, codeHash, implementation } = contract;
    expect(saved[address], name).toBe(codeHash);
    if (implementation) {
      expect(saved[implementation], `${name}'s implementation`).toBe(
        contract.implementationCodeHash,
      );
      const storage = copy.accounts[address]?.storage ?? {};
      const slotValues = PROXY_IMPLEMENTATION_SLOTS.map((slot) => storage[slot])
        .filter((value): value is `0x${string}` => value !== undefined)
        .map((value) => `0x${word(value).slice(26)}`);
      expect(
        slotValues,
        `${name} proxy implementation storage slot must match ${implementation}`,
      ).toEqual([implementation]);
    }
  }
});
