import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { chains, contracts } from "../src/index.js";

const readme = readFileSync(
  new URL("../../../README.md", import.meta.url),
  "utf8",
);

/** The addresses in a chain's part of the README, each with its mark. */
function marksOf(name: string) {
  const [, rest = ""] = readme.split(`<summary>${name}: `);
  const [part = ""] = rest.split("</details>");
  return Object.fromEntries(
    [...part.matchAll(/(✅|❌)[^|]*\| `(0x[0-9a-f]{40})`/g)].map(
      ([, mark, address]) => [address, mark],
    ),
  );
}

describe("the README's list of contracts", () => {
  it.each([
    ["Ethereum", 1],
    ["PulseChain", 369],
  ] as const)(
    "has every token on %s, and says what isn't verified",
    (name, chainId) => {
      expect(chains[chainId].slug).toBe(name.toLowerCase());
      const listed = contracts.filter(
        ({ chainId: id, type, logos, unverified }) =>
          id === chainId &&
          (type === "erc20" || (type === "erc721" && logos) || unverified),
      );
      expect(marksOf(name)).toEqual(
        Object.fromEntries(
          listed.map(({ address, unverified }) => [
            address,
            unverified ? "❌" : "✅",
          ]),
        ),
      );
    },
  );
});
