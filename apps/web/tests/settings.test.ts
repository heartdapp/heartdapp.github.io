import { describe, expect, it } from "vitest";
import { messages } from "../src/i18n";
import { en, type MessageKey } from "../src/i18n/en";
import { filterLanguages, LANGUAGES } from "../src/i18n/languages";
import { isSlippage, pressKey } from "../src/lib/slippage";

describe("messages", () => {
  it("covers every configured language", () => {
    expect(Object.keys(messages).sort()).toEqual([...LANGUAGES].sort());
  });

  it("keep the same placeholders in every language", () => {
    const placeholders = (text: string) =>
      [...(text.match(/\{\w+\}/g) ?? [])].sort() ?? [];
    for (const translated of Object.values(messages)) {
      for (const key of Object.keys(en) as MessageKey[]) {
        expect(translated[key]).not.toBe("");
        expect(placeholders(translated[key])).toEqual(placeholders(en[key]));
      }
    }
  });
});

describe("filterLanguages", () => {
  it("returns every language when the query is blank", () => {
    expect(filterLanguages("")).toEqual(LANGUAGES);
    expect(filterLanguages("   ")).toEqual(LANGUAGES);
  });

  it("matches native names, English names, diacritic-folded text, codes and active-locale names", () => {
    expect(filterLanguages("日本語")).toEqual(["ja"]);
    expect(filterLanguages("espanol")).toEqual(["es"]);
    expect(filterLanguages("cestina")).toEqual(["cs"]);
    expect(filterLanguages("bokmal")).toEqual(["nb"]);
    expect(filterLanguages("pt-br")).toEqual(["pt-BR"]);
    expect(filterLanguages("chinese")).toEqual(["zh", "zh-Hant"]);
    expect(filterLanguages("aleman", "es")).toEqual(["de"]);
    expect(filterLanguages("franzosisch", "de")).toEqual(["fr"]);
    expect(filterLanguages("zzzzzz")).toEqual([]);
  });
});

describe("pressKey", () => {
  const type = (keys: string[], start = "0") => keys.reduce(pressKey, start);

  it("builds a percentage", () => {
    expect(type(["1", ".", "2", "5"])).toBe("1.25");
    expect(type([".", "5"])).toBe("0.5");
    expect(type([".", "."])).toBe("0.");
    expect(type(["delete", "delete", "delete"], "0.5")).toBe("0");
  });

  it("stops at 50% and four decimals", () => {
    expect(type(["9", "9"])).toBe("50");
    expect(type(["1", "2", "3", "4", "5"], "0.")).toBe("0.1234");
  });

  it("always leaves a value that can be saved", () => {
    for (const typed of ["0", "1.", "1.0", "0.0001", "50"]) {
      expect(isSlippage(String(Number(typed)))).toBe(true);
    }
    expect(isSlippage("51")).toBe(false);
    expect(isSlippage("abc")).toBe(false);
  });
});
