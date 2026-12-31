export interface BrandColor {
  /** Its variable's name, without the dashes. */
  name: string;
  hex: string;
  /** What P3 screens show. Missing when it is the same there. */
  p3?: string;
  /** Where it comes from. */
  source: string;
}

export interface BrandGradient {
  name: string;
  /** With its colors in place of their variables, so it works anywhere. */
  css: string;
  colors: string[];
}

/** Reads palette.css, so the brand page always shows what the site uses. */
export function readPalette(css: string) {
  const p3 = new Map(
    [...css.matchAll(/--([\w-]+):\s*(color\(display-p3 [^)]+\))/g)].map(
      ([, name = "", value = ""]) => [name, value],
    ),
  );
  const colors = [
    ...css.matchAll(/--([\w-]+):\s*(#[\da-f]{6});(?: *\/\* (.+?) \*\/)?/gi),
  ].map(
    ([, name = "", hex = "", source = ""]): BrandColor => ({
      name,
      hex,
      p3: p3.get(name),
      source,
    }),
  );
  const hexOf = new Map(colors.map(({ name, hex }) => [name, hex]));
  const gradients = [
    ...css.matchAll(/--gradient-([\w-]+):\s*(linear-gradient\([^;]+\));/g),
  ].map(([, name = "", value = ""]): BrandGradient => {
    const names = [...value.matchAll(/var\(--([\w-]+)\)/g)].map(
      ([, color = ""]) => color,
    );
    return {
      name,
      css: value
        .replace(
          /var\(--([\w-]+)\)/g,
          (used, color) => hexOf.get(color) ?? used,
        )
        .replace(/\s+/g, " ")
        .replace(/\( | \)/g, (space) => space.trim()),
      colors: names,
    };
  });
  return { colors, gradients };
}

const BRANDS: [title: string, source: RegExp][] = [
  ["HEX", /^HEX/],
  ["PulseChain", /^pulsechain/i],
  ["PulseX", /^PulseX/],
];
const NEUTRAL = /^(both sites|hex\.com)/i;

/** Colors by the brand they come from. One from anywhere else is still listed, with the tokens'. */
export function groupColors(colors: BrandColor[]) {
  const titleOf = ({ source }: BrandColor) =>
    BRANDS.find(([, from]) => from.test(source))?.[0] ??
    (NEUTRAL.test(source) ? "Neutrals" : "Tokens");
  return [...BRANDS.map(([title]) => title), "Tokens", "Neutrals"]
    .map((title) => ({
      title,
      colors: colors.filter((color) => titleOf(color) === title),
    }))
    .filter((group) => group.colors.length > 0);
}

/** WCAG's relative luminance. */
function luminance(hex: string) {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((start) => {
    const part = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** Whether black or white text is easier to read on a color, and its contrast. */
export function textOn(hex: string) {
  const light = luminance(hex);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  return black >= white
    ? { color: "black" as const, contrast: black }
    : { color: "white" as const, contrast: white };
}
