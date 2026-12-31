import { readFileSync } from "node:fs";
import { contracts } from "@heartdapp/contracts";
import { keccak256 } from "viem";
import { expect, it } from "vitest";
import { fullCodes, type SavedChain } from "../../src/mock/chain";

/** `bun run verify:contracts` compares the same hashes with the real chains. */
it.each([1, 369])("Demo runs the real contracts of chain %i", (chainId) => {
  const copy: SavedChain = JSON.parse(
    readFileSync(
      new URL(`../../src/mock/state/${chainId}.json`, import.meta.url),
      "utf8",
    ),
  );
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
    if (implementation)
      expect(saved[implementation], `${name}'s implementation`).toBe(
        contract.implementationCodeHash,
      );
  }
});
