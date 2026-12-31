import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const file = (name: string) =>
  readFileSync(new URL(`../public/${name}`, import.meta.url));
const { icons } = JSON.parse(file("manifest.webmanifest").toString()) as {
  icons: { src: string; sizes: string; purpose?: string }[];
};

// Browsers only offer to install the site with both of these sizes.
it("has the icons that installing needs", () => {
  expect(icons.filter(({ purpose }) => !purpose).map((i) => i.sizes)).toEqual([
    "192x192",
    "512x512",
  ]);
});

it.each(icons)("$src is as large as the manifest says", ({ src, sizes }) => {
  const png = file(src);
  // A PNG starts with its size.
  expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(sizes);
});
