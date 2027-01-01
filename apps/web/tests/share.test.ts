import { expect, it } from "vitest";
import { shareImageTags } from "../src/lib/share";

it("keeps the project path and uses the same absolute image and alt text for both previews", () => {
  const image = {
    src: "/project/docs/_astro/share.hash.jpg",
    format: "jpg" as const,
    width: 1200,
    height: 630,
  };
  const site = new URL("https://example.org/project/");
  const alt = "Heartdapp Documentation";
  const tags = shareImageTags(image, alt, site);
  const src = "https://example.org/project/docs/_astro/share.hash.jpg";
  expect(tags).toContainEqual({ property: "og:image", content: src });
  expect(tags).toContainEqual({ name: "twitter:image", content: src });
  expect(tags).toContainEqual({ property: "og:image:alt", content: alt });
  expect(tags).toContainEqual({ name: "twitter:image:alt", content: alt });
  expect(tags).toContainEqual({
    property: "og:image:type",
    content: "image/jpeg",
  });
});
