import { describe, expect, expectTypeOf, it } from "vitest";
import {
  type ExtractPlaceholders,
  messages,
  type Translate,
  type TranslateArgs,
} from "../src/i18n";
import { en, type MessageKey } from "../src/i18n/en";
import { LANGUAGES } from "../src/i18n/languages";

function placeholdersOf(text: string): string[] {
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name))]
    .filter((name): name is string => name !== undefined)
    .sort();
}

describe("i18n placeholder parity (M50b-2)", () => {
  const enKeys = (Object.keys(en) as MessageKey[]).sort();

  it("includes every configured language", () => {
    expect(Object.keys(messages).sort()).toEqual([...LANGUAGES].sort());
    expect(LANGUAGES).toHaveLength(32);
  });

  it("matches English keys and {placeholder} sets across all 32 locales", () => {
    for (const [locale, dictionary] of Object.entries(messages)) {
      const localeKeys = (Object.keys(dictionary) as MessageKey[]).sort();
      expect(localeKeys, `${locale} keys`).toEqual(enKeys);

      for (const key of enKeys) {
        const value = dictionary[key];
        expect(
          value.trim().length,
          `${locale}.${key} non-empty`,
        ).toBeGreaterThan(0);
        expect(placeholdersOf(value), `${locale}.${key} placeholders`).toEqual(
          placeholdersOf(en[key]),
        );

        // Ensure no stray unclosed or malformed brace syntax sneaks into translations.
        const stripped = value.replace(/\{\w+\}/g, "");
        expect(stripped, `${locale}.${key} stray braces`).not.toMatch(/[{}]/);
      }
    }
  });

  it("enforces compile-time placeholder typing on Translate", () => {
    expectTypeOf<ExtractPlaceholders<typeof en.receiveNote>>().toEqualTypeOf<
      "symbol" | "networks"
    >();
    expectTypeOf<ExtractPlaceholders<typeof en.close>>().toEqualTypeOf<never>();
    expectTypeOf<TranslateArgs<"close">>().toEqualTypeOf<[]>();
    expectTypeOf<TranslateArgs<"receiveNote">>().toEqualTypeOf<
      [values: Record<"symbol" | "networks", string>]
    >();
    expectTypeOf<
      TranslateArgs<"loadFailed" | "loadFailedPartial">
    >().toEqualTypeOf<[values: Record<"networks", string>]>();

    // Type-check call signatures against valid and invalid usages.
    const checkCalls = (t: Translate) => {
      t("close");
      t("receiveNote", { symbol: "HEX", networks: "Ethereum" });
      // @ts-expect-error missing required placeholders
      t("receiveNote");
      // @ts-expect-error missing networks placeholder
      t("receiveNote", { symbol: "HEX" });
      // @ts-expect-error misspelled placeholder name
      t("receiveNote", { symbol: "HEX", network: "Ethereum" });
      // @ts-expect-error unexpected values for placeholder-free message
      t("close", { extra: "1" });
    };
    expect(typeof checkCalls).toBe("function");
  });
});
