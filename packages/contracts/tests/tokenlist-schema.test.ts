import { describe, expect, it } from "vitest";
import { tokenList } from "../src/index.js";
import { validateTokenList } from "./tokenlist-schema.js";

function makeValidToken(overrides: Record<string, unknown> = {}) {
  return {
    chainId: 1,
    address: "0x2b591e99afE9f32eAA6214f7B7629768c40Eeb39",
    decimals: 8,
    name: "HEX",
    symbol: "HEX",
    ...overrides,
  };
}

function makeValidList(overrides: Record<string, unknown> = {}) {
  return {
    name: "Valid List",
    timestamp: "2026-12-31T00:00:00.000Z",
    version: { major: 1, minor: 0, patch: 0 },
    tokens: [makeValidToken()],
    ...overrides,
  };
}

describe("validateTokenList", () => {
  describe("valid token lists", () => {
    it("accepts the repository tokens.json", () => {
      expect(validateTokenList(tokenList)).toEqual({ valid: true, errors: [] });
    });

    it("accepts a minimal valid token list", () => {
      expect(validateTokenList(makeValidList())).toEqual({
        valid: true,
        errors: [],
      });
    });

    it("accepts all optional root and token fields at valid boundaries", () => {
      const list = makeValidList({
        name: "A".repeat(30),
        timestamp: "2024-02-29T23:59:59+02:30",
        logoURI: "ipfs://QmXfzKRvjZz3u5JRgC4v5mGVbm9ahrUiB4DgzHBsnWbTMM",
        keywords: ["hex", "pulsechain", "token list"],
        tags: {
          stablecoin: {
            name: "Stablecoin",
            description: "Pegged 1:1, e.g. USD.",
          },
        },
        tokens: [
          makeValidToken({
            decimals: 0,
            logoURI: "https://example.com/logo.png?v=1#icon",
            tags: ["stablecoin"],
            extensions: {
              color: "#ff0099",
              verified: true,
              rank: 42,
              deprecated: null,
              bridgeInfo: {
                1: {
                  tokenAddress: "0x4200000000000000000000000000000000000010",
                },
              },
            },
          }),
          makeValidToken({
            chainId: 369,
            address: "0xa1077a294dde1b09bb078844df40758a5d0f9a27",
            decimals: 255,
            name: "Wrapped Pulse",
            symbol: "WPLS",
            logoURI: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
          }),
        ],
        tokenMap: {
          "1_0x2b591e99afe9f32eaa6214f7b7629768c40eeb39": makeValidToken(),
        },
      });
      expect(validateTokenList(list)).toEqual({ valid: true, errors: [] });
    });

    it("accepts valid RFC 3339 leap-second timestamps at 23:59 UTC", () => {
      expect(
        validateTokenList(makeValidList({ timestamp: "2016-12-31T23:59:60Z" }))
          .valid,
      ).toBe(true);
      expect(
        validateTokenList(
          makeValidList({ timestamp: "2016-12-31T18:59:60-05:00" }),
        ).valid,
      ).toBe(true);
    });
  });

  describe("root constraints and unknown extra properties", () => {
    it("rejects non-object roots", () => {
      for (const bad of [null, undefined, "list", 42, [], new Date()]) {
        const result = validateTokenList(bad);
        expect(result.valid).toBe(false);
        expect(result.errors[0]).toMatch(/root: must be a plain object/);
      }
    });

    it("rejects unknown extra properties at root, version, token, and tag levels", () => {
      const rootResult = validateTokenList(
        makeValidList({ unknownRootField: true }),
      );
      expect(rootResult.valid).toBe(false);
      expect(rootResult.errors).toContain(
        'root: unknown property "unknownRootField"',
      );

      const versionResult = validateTokenList(
        makeValidList({
          version: { major: 1, minor: 0, patch: 0, prerelease: "beta" },
        }),
      );
      expect(versionResult.valid).toBe(false);
      expect(versionResult.errors).toContain(
        'version: unknown property "prerelease"',
      );

      const tokenResult = validateTokenList(
        makeValidList({
          tokens: [makeValidToken({ extraField: "nope" })],
        }),
      );
      expect(tokenResult.valid).toBe(false);
      expect(tokenResult.errors).toContain(
        'tokens[0]: unknown property "extraField"',
      );

      const tagResult = validateTokenList(
        makeValidList({
          tags: {
            defi: { name: "DeFi", description: "Finance", extra: 1 },
          },
        }),
      );
      expect(tagResult.valid).toBe(false);
      expect(tagResult.errors).toContain('tags.defi: unknown property "extra"');
    });

    it("rejects missing required root fields and reports all errors", () => {
      const result = validateTokenList({});
      expect(result.valid).toBe(false);
      expect(result.errors).toEqual(
        expect.arrayContaining([
          "name: is required",
          "timestamp: is required",
          "version: is required",
          "tokens: is required",
        ]),
      );
    });

    it("rejects invalid root name", () => {
      for (const name of ["", "A".repeat(31), "Heart-dapp!", 123]) {
        const result = validateTokenList(makeValidList({ name }));
        expect(result.valid, `expected name=${String(name)} to fail`).toBe(
          false,
        );
      }
    });
  });

  describe("timestamp validation", () => {
    it("rejects malformed or impossible ISO-8601 timestamps", () => {
      const invalidTimestamps: unknown[] = [
        1234567890,
        "",
        "not-a-timestamp",
        "2026-12-31",
        "2026-12-31T00:00:00",
        "2026-12-31 00:00:00Z",
        "2026-02-29T00:00:00Z", // 2026 is not a leap year
        "2026-04-31T00:00:00Z",
        "2026-13-01T00:00:00Z",
        "2026-00-01T00:00:00Z",
        "2026-01-00T00:00:00Z",
        "2026-12-31T24:00:00Z",
        "2026-12-31T12:60:00Z",
        "2026-12-31T12:00:60Z", // leap second not at 23:59 UTC
        "2026-12-31T00:00:00+25:00",
        "2026-12-31T00:00:00+00:60",
      ];

      for (const timestamp of invalidTimestamps) {
        const result = validateTokenList(makeValidList({ timestamp }));
        expect(
          result.valid,
          `expected timestamp=${String(timestamp)} to fail`,
        ).toBe(false);
        expect(result.errors.some((e) => e.startsWith("timestamp:"))).toBe(
          true,
        );
      }
    });
  });

  describe("version validation", () => {
    it("rejects invalid version objects and non-integer or negative components", () => {
      const invalidVersions: unknown[] = [
        null,
        "1.0.0",
        [],
        { major: 1, minor: 0 },
        { major: -1, minor: 0, patch: 0 },
        { major: 1, minor: 1.5, patch: 0 },
        { major: 1, minor: 0, patch: Number.NaN },
        { major: 1, minor: 0, patch: Number.POSITIVE_INFINITY },
        { major: "1", minor: 0, patch: 0 },
      ];

      for (const version of invalidVersions) {
        const result = validateTokenList(makeValidList({ version }));
        expect(result.valid).toBe(false);
        expect(result.errors.some((e) => e.startsWith("version"))).toBe(true);
      }
    });
  });

  describe("tokens and TokenInfo validation", () => {
    it("rejects empty, non-array, or oversized tokens arrays", () => {
      expect(validateTokenList(makeValidList({ tokens: [] })).valid).toBe(
        false,
      );
      expect(validateTokenList(makeValidList({ tokens: {} })).valid).toBe(
        false,
      );

      const tooMany = Array.from({ length: 10_001 }, () => makeValidToken());
      const oversizedResult = validateTokenList(
        makeValidList({ tokens: tooMany }),
      );
      expect(oversizedResult.valid).toBe(false);
      expect(oversizedResult.errors).toContain(
        "tokens: must have at most 10000 items (got 10001)",
      );
    });

    it("rejects bad addresses", () => {
      const badAddresses: unknown[] = [
        "",
        "not-an-address",
        "0x1234",
        "2b591e99afe9f32eaa6214f7b7629768c40eeb39", // missing 0x
        "0x2b591e99afe9f32eaa6214f7b7629768c40eeb3", // 39 hex chars
        "0x2b591e99afe9f32eaa6214f7b7629768c40eeb390", // 41 hex chars
        "0x2b591e99afe9f32eaa6214f7b7629768c40eeb3g", // non-hex
        "So11111111111111111111111111111111111111112", // non-EVM
        12345,
      ];

      for (const address of badAddresses) {
        const result = validateTokenList(
          makeValidList({ tokens: [makeValidToken({ address })] }),
        );
        expect(
          result.valid,
          `expected address=${String(address)} to fail`,
        ).toBe(false);
        expect(
          result.errors.some((e) => e.startsWith("tokens[0].address:")),
        ).toBe(true);
      }
    });

    it("rejects out-of-range or non-integer decimals and invalid chainId", () => {
      for (const decimals of [-1, 256, 18.5, Number.NaN, "18"]) {
        const result = validateTokenList(
          makeValidList({ tokens: [makeValidToken({ decimals })] }),
        );
        expect(
          result.valid,
          `expected decimals=${String(decimals)} to fail`,
        ).toBe(false);
        expect(
          result.errors.some((e) => e.startsWith("tokens[0].decimals:")),
        ).toBe(true);
      }

      for (const chainId of [0, -1, 1.5, Number.NaN, "1"]) {
        const result = validateTokenList(
          makeValidList({ tokens: [makeValidToken({ chainId })] }),
        );
        expect(
          result.valid,
          `expected chainId=${String(chainId)} to fail`,
        ).toBe(false);
        expect(
          result.errors.some((e) => e.startsWith("tokens[0].chainId:")),
        ).toBe(true);
      }
    });

    it("rejects invalid token name, symbol, and tags", () => {
      for (const name of ["", "N".repeat(61), "Bad\nName", "Bad\tName", 42]) {
        const result = validateTokenList(
          makeValidList({ tokens: [makeValidToken({ name })] }),
        );
        expect(result.valid).toBe(false);
        expect(result.errors.some((e) => e.startsWith("tokens[0].name:"))).toBe(
          true,
        );
      }

      for (const symbol of ["", "S".repeat(21), "BAD SYM", "BAD\tSYM", 42]) {
        const result = validateTokenList(
          makeValidList({ tokens: [makeValidToken({ symbol })] }),
        );
        expect(result.valid).toBe(false);
        expect(
          result.errors.some((e) => e.startsWith("tokens[0].symbol:")),
        ).toBe(true);
      }

      const tooManyTags = Array.from({ length: 11 }, (_, i) => `tag${i}`);
      expect(
        validateTokenList(
          makeValidList({ tokens: [makeValidToken({ tags: tooManyTags })] }),
        ).valid,
      ).toBe(false);

      expect(
        validateTokenList(
          makeValidList({ tokens: [makeValidToken({ tags: ["bad-tag"] })] }),
        ).valid,
      ).toBe(false);

      expect(
        validateTokenList(
          makeValidList({
            tokens: [makeValidToken({ tags: ["toolongtag1"] })],
          }),
        ).valid,
      ).toBe(false);
    });

    it("validates tokenMap entries and property count limits", () => {
      expect(validateTokenList(makeValidList({ tokenMap: {} })).valid).toBe(
        false,
      );
      expect(
        validateTokenList(
          makeValidList({
            tokenMap: {
              "1_bad": makeValidToken({ address: "0xbad" }),
            },
          }),
        ).valid,
      ).toBe(false);
    });
  });

  describe("logoURI validation", () => {
    it("rejects malformed logoURI on both root and token", () => {
      const malformedUris: unknown[] = [
        "",
        "not-a-uri",
        "/relative/logo.png",
        "//example.com/logo.png",
        "1http://example.com/logo.png",
        "https:",
        "https://",
        "https:///logo.png",
        "ipfs://",
        "https://example.com/has space.png",
        "https://example.com/bad%ZZ.png",
        "https://example.com/a\\b.png",
        "https://example.com:99999/logo.png",
        "https://[::1::2]/logo.png",
        123,
      ];

      for (const logoURI of malformedUris) {
        const rootResult = validateTokenList(makeValidList({ logoURI }));
        expect(
          rootResult.valid,
          `expected root logoURI=${String(logoURI)} to fail`,
        ).toBe(false);
        expect(rootResult.errors.some((e) => e.startsWith("logoURI:"))).toBe(
          true,
        );

        const tokenResult = validateTokenList(
          makeValidList({ tokens: [makeValidToken({ logoURI })] }),
        );
        expect(
          tokenResult.valid,
          `expected token logoURI=${String(logoURI)} to fail`,
        ).toBe(false);
        expect(
          tokenResult.errors.some((e) => e.startsWith("tokens[0].logoURI:")),
        ).toBe(true);
      }
    });
  });

  describe("extensions validation", () => {
    it("rejects non-object extensions and invalid primitive values", () => {
      const badExtensions: unknown[] = [
        null,
        [],
        "not-an-object",
        { emptyStr: "" },
        { tooLong: "x".repeat(43) },
        { badArray: ["a", "b"] },
        { badNan: Number.NaN },
        { badInf: Number.POSITIVE_INFINITY },
        { badUndef: undefined },
      ];

      for (const extensions of badExtensions) {
        const result = validateTokenList(
          makeValidList({ tokens: [makeValidToken({ extensions })] }),
        );
        expect(result.valid).toBe(false);
        expect(
          result.errors.some((e) => e.startsWith("tokens[0].extensions")),
        ).toBe(true);
      }
    });

    it("rejects invalid extension keys and more than 10 properties", () => {
      const badKeyResult = validateTokenList(
        makeValidList({
          tokens: [makeValidToken({ extensions: { "bad-key": "ok" } })],
        }),
      );
      expect(badKeyResult.valid).toBe(false);

      const longKeyResult = validateTokenList(
        makeValidList({
          tokens: [makeValidToken({ extensions: { ["k".repeat(41)]: "ok" } })],
        }),
      );
      expect(longKeyResult.valid).toBe(false);

      const elevenProps = Object.fromEntries(
        Array.from({ length: 11 }, (_, i) => [`k${i}`, "v"]),
      );
      const tooManyPropsResult = validateTokenList(
        makeValidList({
          tokens: [makeValidToken({ extensions: elevenProps })],
        }),
      );
      expect(tooManyPropsResult.valid).toBe(false);
      expect(tooManyPropsResult.errors).toContain(
        "tokens[0].extensions: must have at most 10 properties (got 11)",
      );

      const nestedTooManyPropsResult = validateTokenList(
        makeValidList({
          tokens: [makeValidToken({ extensions: { nested: elevenProps } })],
        }),
      );
      expect(nestedTooManyPropsResult.valid).toBe(false);
      expect(nestedTooManyPropsResult.errors).toContain(
        "tokens[0].extensions.nested: must have at most 10 properties (got 11)",
      );

      const nestedBadKeyResult = validateTokenList(
        makeValidList({
          tokens: [
            makeValidToken({
              extensions: { nested: { "bad-key": "ok" } },
            }),
          ],
        }),
      );
      expect(nestedBadKeyResult.valid).toBe(false);
    });

    it("rejects extension objects nested deeper than the schema allows", () => {
      const tooDeep = {
        level1: {
          level2: {
            level3: {
              tooDeep: "nope",
            },
          },
        },
      };
      const result = validateTokenList(
        makeValidList({ tokens: [makeValidToken({ extensions: tooDeep })] }),
      );
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        "tokens[0].extensions.level1.level2.level3: exceeds maximum extension nesting depth (primitives only at this level)",
      );
    });
  });

  describe("keywords and root tags validation", () => {
    it("rejects duplicate, oversized, or invalid keywords", () => {
      expect(
        validateTokenList(makeValidList({ keywords: ["hex", "hex"] })).valid,
      ).toBe(false);
      expect(
        validateTokenList(makeValidList({ keywords: ["bad-keyword!"] })).valid,
      ).toBe(false);
      expect(
        validateTokenList(makeValidList({ keywords: ["k".repeat(21)] })).valid,
      ).toBe(false);
      expect(
        validateTokenList(
          makeValidList({
            keywords: Array.from({ length: 21 }, (_, i) => `kw${i}`),
          }),
        ).valid,
      ).toBe(false);
    });

    it("rejects invalid root tags map keys, definitions, and limits", () => {
      expect(validateTokenList(makeValidList({ tags: [] })).valid).toBe(false);

      expect(
        validateTokenList(
          makeValidList({
            tags: {
              defi: { name: "DeFi" },
            },
          }),
        ).valid,
      ).toBe(false);

      expect(
        validateTokenList(
          makeValidList({
            tags: {
              "bad-key": { name: "Bad", description: "Invalid key" },
            },
          }),
        ).valid,
      ).toBe(false);

      expect(
        validateTokenList(
          makeValidList({
            tags: {
              defi: { name: "DeFi!", description: "Invalid name char" },
            },
          }),
        ).valid,
      ).toBe(false);

      expect(
        validateTokenList(
          makeValidList({
            tags: {
              defi: { name: "DeFi", description: "Disallowed char!" },
            },
          }),
        ).valid,
      ).toBe(false);

      const twentyOneTags = Object.fromEntries(
        Array.from({ length: 21 }, (_, i) => [
          `tag${i}`,
          { name: `Tag ${i}`, description: "Valid description" },
        ]),
      );
      expect(
        validateTokenList(makeValidList({ tags: twentyOneTags })).valid,
      ).toBe(false);
    });
  });
});
