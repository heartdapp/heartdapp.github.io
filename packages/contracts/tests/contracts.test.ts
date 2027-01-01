import { existsSync, globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Ajv } from "ajv";
import addFormats from "ajv-formats";
import { type Abi, toFunctionSelector } from "viem";
import { describe, expect, it } from "vitest";
import * as abis from "../src/abis/index.js";
import {
  type ChainId,
  chains,
  contracts,
  getContract,
  getLogoPath,
  getNativeLogoPath,
  getToken,
  tokenList,
  validateRegistry,
} from "../src/index.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const schema = createRequire(import.meta.url)(
  "@uniswap/token-lists/src/tokenlist.schema.json",
);
const logoBase =
  "https://raw.githubusercontent.com/heartdapp/heartdapp.github.io/main/packages/contracts/";
const LOWERCASE_ADDRESS = /^0x[0-9a-f]{40}$/;
const HEX = "0x2b591e99afE9f32eAA6214f7B7629768c40Eeb39";

describe("tokens.json", () => {
  it("matches the Uniswap token list schema", () => {
    const ajv = new Ajv({ allErrors: true, strict: false });
    addFormats.default(ajv);
    const validate = ajv.compile(schema);
    validate(tokenList);
    expect(validate.errors).toBeNull();
  });

  it("only uses tags it defines", () => {
    for (const tag of tokenList.tokens.flatMap((token) => token.tags)) {
      expect(tokenList.tags).toHaveProperty(tag);
    }
  });

  it("lists the same ERC-20s as contracts.json", () => {
    const summary = ({
      chainId,
      address,
      name,
    }: {
      chainId: number;
      address: string;
      name: string;
    }) => `${chainId} ${address} ${name}`;
    expect(tokenList.tokens.map(summary).sort()).toEqual(
      contracts
        .filter(({ type }) => type === "erc20")
        .map(summary)
        .sort(),
    );
  });

  it("points logoURI at the token's own PNG", () => {
    for (const { chainId, address, logoURI } of tokenList.tokens) {
      const path = getLogoPath(chainId, address);
      expect(logoURI).toBe(path && logoBase + path);
    }
  });

  it("has unique (chainId, symbol) and does not collide with native ETH or PLS", () => {
    const seen = new Set<string>();
    for (const { chainId, symbol } of tokenList.tokens) {
      const upper = symbol.toUpperCase();
      expect(upper, `${chainId}:${symbol}`).not.toBe(
        chains[chainId].nativeCurrency.symbol.toUpperCase(),
      );
      const symKey = `${chainId}_${upper}`;
      expect(seen.has(symKey), `duplicate ${symKey}`).toBe(false);
      seen.add(symKey);
    }
  });

  it("has a logo for all but WATER, which never had one", () => {
    const without = tokenList.tokens.filter(({ logoURI }) => !logoURI);
    expect(without.map(({ symbol }) => symbol)).toEqual([
      "WATER",
      "WATER",
      "eWATER",
    ]);
  });
});

describe("contracts.json", () => {
  it("has unique, lowercase addresses", () => {
    for (const { address, implementation, tokens = [] } of contracts) {
      for (const value of [address, implementation ?? address, ...tokens]) {
        expect(value).toMatch(LOWERCASE_ADDRESS);
      }
    }
    const keys = contracts.map((c) => `${c.chainId}_${c.address}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("only references ABIs and pool tokens that exist, with token0 < token1 on every pool", () => {
    const pools = contracts.filter(({ type }) => type === "pool");
    expect(pools.some(({ name }) => /9inch/i.test(name))).toBe(true);
    for (const { chainId, abi, type, name, tokens = [] } of contracts) {
      expect(abis).toHaveProperty(`${abi}Abi`);
      for (const token of tokens)
        expect(getToken(chainId, token)).toBeDefined();
      if (type === "pool") {
        expect(tokens, name).toHaveLength(2);
        const [token0 = "", token1 = ""] = tokens;
        expect(token0 < token1, `${name}: ${tokens.join(",")}`).toBe(true);
      }
    }
  });

  it("has a contract for every ABI, so `verify:contracts` checks them all", () => {
    const used = new Set(contracts.map(({ abi }) => `${abi}Abi`));
    // The standard itself. The next test compares every ERC-20 with it.
    const standard = "erc20Abi";
    expect(
      Object.keys(abis).filter((name) => name !== standard && !used.has(name)),
    ).toEqual([]);
  });

  it("gives every ERC-20 an ABI with the standard functions", () => {
    const selectors = (abi: Abi) =>
      abi
        .filter((x) => x.type === "function")
        .map((x) => toFunctionSelector(x));
    const all = abis as unknown as Record<string, Abi>;
    for (const { abi } of contracts.filter(({ type }) => type === "erc20")) {
      expect(selectors(all[`${abi}Abi`] ?? [])).toEqual(
        expect.arrayContaining(selectors(abis.erc20Abi)),
      );
    }
  });
});

describe("logos", () => {
  it("has exactly the files the index lists", () => {
    const listed = [
      ...contracts.flatMap(({ chainId, address, logos = [] }) =>
        logos.map((format) => getLogoPath(chainId, address, format)),
      ),
      ...Object.entries(chains).flatMap(([id, { nativeCurrency }]) =>
        nativeCurrency.logos.map((format) =>
          getNativeLogoPath(Number(id) as ChainId, format),
        ),
      ),
    ];
    const files = globSync("blockchains/**/logo.*", { cwd: root });
    expect(files.sort()).toEqual(listed.sort());
  });

  it("has square PNGs no larger than 256px", () => {
    for (const file of globSync("blockchains/**/*.png", { cwd: root })) {
      const png = readFileSync(root + file);
      const width = png.readUInt32BE(16);
      expect(png.readUInt32BE(20), file).toBe(width);
      expect(width, file).toBeLessThanOrEqual(256);
    }
  });
});

describe("lookups", () => {
  it("accept checksummed addresses", () => {
    expect(getToken(1, HEX)?.symbol).toBe("HEX");
    expect(getContract(369, HEX)?.abi).toBe("hex");
    const path = getLogoPath(369, HEX, "svg");
    expect(path).toBe(
      `blockchains/pulsechain/assets/${HEX.toLowerCase()}/logo.svg`,
    );
    expect(existsSync(root + path)).toBe(true);
  });

  it("keep chains apart", () => {
    const plsx = "0x95b303987a60c71504d99aa1b13b4da07b0790ab";
    expect(getToken(369, plsx)?.symbol).toBe("PLSX");
    expect(getToken(1, plsx)).toBeUndefined();
  });

  it("throw descriptive errors on unknown chainId in logo helpers", () => {
    expect(() => getLogoPath(999, HEX)).toThrow("Unknown chainId: 999");
    expect(() => getNativeLogoPath(999 as ChainId)).toThrow(
      "Unknown chainId: 999",
    );
  });
});

describe("validateRegistry", () => {
  const firstToken = tokenList.tokens[0];
  const firstContract = contracts[0];
  const firstPool = contracts.find(({ type }) => type === "pool");
  if (!firstToken || !firstContract || !firstPool?.tokens) {
    throw new Error("Missing test fixtures in contracts/tokens JSON");
  }
  const [poolToken0, poolToken1] = firstPool.tokens;

  it("rejects duplicate (chainId, address) in tokens and contracts", () => {
    expect(() =>
      validateRegistry(
        { ...tokenList, tokens: [...tokenList.tokens, firstToken] },
        contracts,
      ),
    ).toThrow(/Duplicate token \(chainId, address\)/);
    expect(() =>
      validateRegistry(tokenList, [...contracts, firstContract]),
    ).toThrow(/Duplicate contract \(chainId, address\)/);
  });

  it("rejects duplicate (chainId, symbol) and native ETH/PLS symbol collisions", () => {
    const fakeAddr = "0x000000000000000000000000000000000000beef" as const;
    expect(() =>
      validateRegistry(
        {
          ...tokenList,
          tokens: [
            ...tokenList.tokens,
            {
              ...firstToken,
              address: fakeAddr,
              symbol: firstToken.symbol.toLowerCase(),
            },
          ],
        },
        contracts,
      ),
    ).toThrow(/Duplicate token \(chainId, symbol\)/);
    expect(() =>
      validateRegistry(
        {
          ...tokenList,
          tokens: [
            ...tokenList.tokens,
            { ...firstToken, chainId: 1, address: fakeAddr, symbol: "ETH" },
          ],
        },
        contracts,
      ),
    ).toThrow(/collides with native currency/);
    expect(() =>
      validateRegistry(
        {
          ...tokenList,
          tokens: [
            ...tokenList.tokens,
            { ...firstToken, chainId: 369, address: fakeAddr, symbol: "PLS" },
          ],
        },
        contracts,
      ),
    ).toThrow(/collides with native currency/);
  });

  it("rejects non-lowercase addresses, unknown pool tokens, reversed pools, and unknown chains", () => {
    expect(() =>
      validateRegistry(
        {
          ...tokenList,
          tokens: [{ ...firstToken, address: HEX }],
        },
        contracts,
      ),
    ).toThrow(/lowercase 20-byte hex/);
    expect(() =>
      validateRegistry(tokenList, [
        ...contracts.filter((c) => c !== firstPool),
        {
          ...firstPool,
          tokens: [poolToken1, poolToken0],
        },
      ]),
    ).toThrow(/tokens out of order/);
    expect(() =>
      validateRegistry(tokenList, [
        ...contracts.filter((c) => c !== firstPool),
        {
          ...firstPool,
          tokens: ["0x0000000000000000000000000000000000000001", poolToken1],
        },
      ]),
    ).toThrow(/references unknown token/);
    expect(() =>
      validateRegistry(
        {
          ...tokenList,
          tokens: [{ ...firstToken, chainId: 999 as ChainId }],
        },
        contracts,
      ),
    ).toThrow("Unknown chainId: 999");
  });
});
