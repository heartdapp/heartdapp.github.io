import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import {
  DOCS_CSP_DIRECTIVES,
  docsScriptHashes,
  FRAME_SCRIPT,
} from "./src/lib/csp";

const REPOSITORY = "https://github.com/heartdapp/heartdapp.github.io";
/** The site's own dev server, on 5555, sends /docs here. */
const PORT = 5557;

// The deploy workflow puts this into the site's folder, as /docs. Both variables are the site's own.
export default defineConfig({
  // Static link previews need a public origin even when building outside GitHub Actions.
  site:
    process.env.SITE_URL ||
    (process.env.NODE_ENV === "production"
      ? "https://heartdapp.github.io"
      : undefined),
  base: `${process.env.BASE_PATH || ""}/docs`,
  server: { port: PORT },
  devToolbar: { enabled: false },
  vite: { server: { strictPort: true } },
  // /docs shares the wallet origin on GitHub Pages, so every page needs the same CSP and
  // frame guard as apps/web (apps/web/astro.config.ts, apps/web/src/lib/frame.ts).
  security: {
    csp: {
      directives: [...DOCS_CSP_DIRECTIVES],
      scriptDirective: {
        // Pagefind's search engine runs WebAssembly on the same origin.
        resources: ["'self'", "'wasm-unsafe-eval'"],
        hashes: docsScriptHashes(),
      },
      // Expressive Code and the brand swatches use inline style attributes, while <style>
      // elements stay hashed and stylesheets stay same-origin.
      styleDirective: {
        resources: [{ resource: "'unsafe-inline'", kind: "attribute" }],
      },
    },
  },
  integrations: [
    starlight({
      title: "Heartdapp",
      description: "How Heartdapp works, and how to work on it.",
      logo: { src: "../web/src/assets/heart.svg" },
      head: [{ tag: "script", content: FRAME_SCRIPT }],
      social: [{ icon: "github", label: "GitHub", href: REPOSITORY }],
      editLink: { baseUrl: `${REPOSITORY}/edit/main/apps/docs/` },
      customCss: ["./src/styles/theme.css"],
      components: { ThemeSelect: "./src/components/theme-switch.astro" },
      routeMiddleware: "./src/route-data.ts",
      expressiveCode: {
        defaultProps: { frame: "none" },
        styleOverrides: {
          borderRadius: "1.25rem",
          borderWidth: "0px",
          codePaddingBlock: "1rem",
          codePaddingInline: "1.25rem",
        },
      },
      // GitHub Pages only shows the one of the site itself.
      disable404Route: true,
      sidebar: [
        {
          label: "Start",
          items: ["index", "develop", "deploy", "security"],
        },
        {
          label: "The app",
          items: [
            "app/wallets",
            "app/stakes",
            "app/swap",
            "app/send",
            "app/demo",
          ],
        },
        { label: "Design", items: ["brand"] },
        {
          label: "Contracts",
          items: ["contracts", "contracts/verify", "contracts/package"],
        },
        {
          label: "Packages",
          items: ["packages/clear-signing", "packages/smart-rpc"],
        },
      ],
    }),
  ],
});
