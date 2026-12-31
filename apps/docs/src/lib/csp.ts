import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { FRAME_SCRIPT } from "../../../web/src/lib/frame";

const require = createRequire(import.meta.url);

/**
 * The Astro components whose `<script is:inline>` tags render on docs pages.
 * Astro only hashes its own bundled scripts, so inline scripts must be hashed here.
 */
const INLINE_SCRIPT_COMPONENTS = [
  fileURLToPath(new URL("../components/theme-switch.astro", import.meta.url)),
  require.resolve("@astrojs/starlight/components/ThemeProvider.astro"),
  require.resolve("@astrojs/starlight/components/Search.astro"),
  require.resolve("@astrojs/starlight/components/SidebarPersister.astro"),
];

/** Extracts every non-empty `<script is:inline>` body from an Astro component's source. */
export function inlineScriptsIn(source: string): string[] {
  return [
    ...source.matchAll(
      /<script\b[^>]*\bis:inline\b[^>]*>([\s\S]*?)<\/script>/g,
    ),
  ]
    .map(([, body = ""]) => body)
    .filter((body) => body.trim().length > 0);
}

/** SHA-256 hash formatted for Astro's `security.csp.scriptDirective.hashes`. */
export function scriptHash(script: string): `sha256-${string}` {
  return `sha256-${createHash("sha256").update(script).digest("base64")}`;
}

/**
 * Hashes for every inline `<script>` emitted by `apps/docs`: the Safe-only frame guard
 * plus the `is:inline` scripts from `theme-switch.astro` and Starlight's layout components.
 */
export function docsScriptHashes(): `sha256-${string}`[] {
  const scripts = [
    FRAME_SCRIPT,
    ...INLINE_SCRIPT_COMPONENTS.flatMap((path) =>
      inlineScriptsIn(readFileSync(path, "utf8")),
    ),
  ];
  return [...new Set(scripts.map(scriptHash))];
}

/** Content Security Policy directives shared across every `/docs` page. */
export const DOCS_CSP_DIRECTIVES = [
  "default-src 'none'",
  // Pagefind reads its search index and WASM chunks from the same origin only.
  "connect-src 'self'",
  // Same-origin logos plus Starlight's inline SVG data URIs in the search UI.
  "img-src 'self' data:",
  "font-src 'self'",
  // Pagefind runs its search index in a same-origin Web Worker.
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
] as const;

export { FRAME_SCRIPT };
