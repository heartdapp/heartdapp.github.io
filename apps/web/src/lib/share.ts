import type { ImageMetadata } from "astro";

/** Astro includes the site's base path in the asset URL. Link previews also need its origin. */
export function shareImageTags(image: ImageMetadata, alt: string, site: URL) {
  const src = new URL(image.src, site).href;
  const type = image.format === "jpg" ? "jpeg" : image.format;
  return [
    { property: "og:image", content: src },
    { property: "og:image:type", content: `image/${type}` },
    { property: "og:image:width", content: String(image.width) },
    { property: "og:image:height", content: String(image.height) },
    { property: "og:image:alt", content: alt },
    { name: "twitter:image", content: src },
    { name: "twitter:image:alt", content: alt },
  ];
}
