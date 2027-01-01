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

const HEX_COLOR = /^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i;
const OKLCH_COLOR = /^oklch\(\s*[^)]+\)$/i;
const P3_COLOR = /^color\(\s*display-p3\s+[^)]+\)$/i;
const GRADIENT_VALUE = /^linear-gradient\([\s\S]+\)$/i;

/** Reads palette.css, so the brand page always shows what the site uses. */
export function readPalette(css: string) {
  const byName = new Map<string, BrandColor>();
  const p3Entries = new Map<string, { value: string; source: string }>();
  const rawGradients: { name: string; value: string }[] = [];

  for (const match of css.matchAll(
    /--([\w-]+)\s*:\s*([^;]+?);(?:[ \t]*\/\*[ \t]*(.+?)[ \t]*\*\/)?/g,
  )) {
    const [, name = "", rawValue = "", source = ""] = match;
    const value = rawValue.trim();

    if (name.startsWith("gradient-") && GRADIENT_VALUE.test(value)) {
      rawGradients.push({ name: name.slice("gradient-".length), value });
      continue;
    }

    if (P3_COLOR.test(value)) {
      const existing = byName.get(name);
      if (existing) {
        existing.p3 = value;
      } else {
        p3Entries.set(name, { value, source });
      }
      continue;
    }

    if (HEX_COLOR.test(value) || OKLCH_COLOR.test(value)) {
      const p3 = p3Entries.get(name)?.value;
      byName.set(name, { name, hex: value, p3, source });
      p3Entries.delete(name);
    }
  }

  for (const [name, { value, source }] of p3Entries) {
    byName.set(name, { name, hex: value, p3: value, source });
  }

  const colors = [...byName.values()];
  const colorOf = new Map(colors.map(({ name, hex }) => [name, hex]));
  const gradients = rawGradients.map(({ name, value }): BrandGradient => {
    const names = [...value.matchAll(/var\(--([\w-]+)\)/g)].map(
      ([, color = ""]) => color,
    );
    return {
      name,
      css: value
        .replace(
          /var\(--([\w-]+)\)/g,
          (used, color) => colorOf.get(color) ?? used,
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

function linearizeChannel(channel: number) {
  const clamped = Math.min(1, Math.max(0, channel));
  return clamped <= 0.04045
    ? clamped / 12.92
    : ((clamped + 0.055) / 1.055) ** 2.4;
}

/** WCAG's relative luminance for 3/6/8-digit hex, oklch(...), or color(display-p3 ...). */
function luminance(color: string) {
  const trimmed = color.trim();
  if (/^#[\da-f]{3}$/i.test(trimmed)) {
    const [red = 0, green = 0, blue = 0] = [1, 2, 3].map((index) => {
      const digit = trimmed[index] ?? "0";
      return linearizeChannel(Number.parseInt(digit + digit, 16) / 255);
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  }
  if (/^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(trimmed)) {
    const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((start) =>
      linearizeChannel(
        Number.parseInt(trimmed.slice(start, start + 2), 16) / 255,
      ),
    );
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  }
  const p3 = trimmed.match(
    /^color\(\s*display-p3\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i,
  );
  if (p3) {
    const r = linearizeChannel(Number(p3[1]));
    const g = linearizeChannel(Number(p3[2]));
    const b = linearizeChannel(Number(p3[3]));
    return 0.2289746 * r + 0.6917385 * g + 0.0792869 * b;
  }
  const oklch = trimmed.match(
    /^oklch\(\s*([\d.]+%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?/i,
  );
  if (oklch) {
    const rawL = oklch[1] ?? "0";
    const L = rawL.endsWith("%")
      ? Number(rawL.slice(0, -1)) / 100
      : Number(rawL);
    const C = Number(oklch[2]);
    const H = (Number(oklch[3]) * Math.PI) / 180;
    const a = C * Math.cos(H);
    const b = C * Math.sin(H);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const r = Math.min(
      1,
      Math.max(0, 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    );
    const g = Math.min(
      1,
      Math.max(0, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    );
    const bl = Math.min(
      1,
      Math.max(0, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    );
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  }
  return 0;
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
