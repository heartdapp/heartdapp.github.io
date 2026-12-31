import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TOKEN_COLORS } from "../../web/src/lib/token-colors";
import { groupColors, readPalette, textOn } from "../src/lib/brand";

const css = readFileSync(
  new URL("../../web/src/palette.css", import.meta.url),
  "utf8",
);
const page = readFileSync(
  new URL("../src/content/docs/brand.mdx", import.meta.url),
  "utf8",
);
const { colors, gradients } = readPalette(css);
const named = (name: string) => colors.find((color) => color.name === name);

describe("the brand page", () => {
  it("lists every color in palette.css once", () => {
    const written = [...css.matchAll(/^ {2}--([\w-]+): #/gm)].map(
      ([, name]) => name,
    );
    const listed = groupColors(colors).flatMap((group) => group.colors);
    expect(written.length).toBeGreaterThan(20);
    expect(listed.map(({ name }) => name).sort()).toEqual(written.sort());
  });

  it("shows every group", () => {
    const shown = [...page.matchAll(/<BrandColors group="(\w+)" \/>/g)];
    expect(shown.map(([, title]) => title)).toEqual(
      groupColors(colors).map(({ title }) => title),
    );
  });

  it("has a P3 version for each one that palette.css has", () => {
    const written = css.match(/color\(display-p3 [\d. ]+\);/g) ?? [];
    expect(colors.filter(({ p3 }) => p3)).toHaveLength(written.length);
    expect(named("rose")).toEqual({
      name: "rose",
      hex: "#ff0f6f",
      p3: "color(display-p3 0.9628 0 0.422)",
      source: "HEX gradient, stop 4",
    });
  });

  it("has every token's color", () => {
    for (const name of Object.values(TOKEN_COLORS))
      expect(named(name), name).toBeDefined();
  });

  it("writes gradients that work without the variables", () => {
    expect(gradients.map(({ name }) => name)).toEqual([
      "hex",
      "pulsechain",
      "pulsex",
    ]);
    expect(gradients[0]?.css).toBe(
      "linear-gradient(30deg, #ffdb01, #ff851f 30%, #ff3d3d 52%, #ff0f6f 70%, #ff00ff)",
    );
  });

  it("keeps a color from anywhere else", () => {
    const extra = { name: "lime", hex: "#aaff00", source: "" };
    const groups = groupColors([...colors, extra]);
    expect(groups.find(({ title }) => title === "Tokens")?.colors).toContain(
      extra,
    );
  });

  it("picks the text that is easier to read", () => {
    expect(textOn("#ffffff")).toEqual({ color: "black", contrast: 21 });
    expect(textOn("#000000").color).toBe("white");
    expect(textOn("#8000ff").color).toBe("white");
    expect(textOn("#ff0f6f").color).toBe("black");
  });
});
