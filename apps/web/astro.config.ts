import { createHash } from "node:crypto";
import react from "@astrojs/react";
import { defineConfig } from "astro/config";
import { FRAME_SCRIPT } from "./src/lib/frame";
import { THEME_SCRIPT } from "./src/lib/theme";

// Servers the page may contact. Reown's tracking server, pulse.walletconnect.org, is left out on
// purpose: its code reports wallet addresses there, and has no setting to stop it.
const connectSources = [
  "'self'",
  // Ethereum and PulseChain, matching src/lib/wagmi.ts.
  "https://ethereum-rpc.publicnode.com",
  "https://eth.drpc.org",
  "https://rpc.pulsechain.com",
  "https://pulsechain-rpc.publicnode.com",
  // PulseChain's list of what each wallet sent over its bridge.
  "https://graph.ethereum.pulsechain.com",
  "https://graph.pulsechain.com",
  // WalletConnect's relay.
  "wss://relay.walletconnect.org",
  // Coinbase Wallet's phone app.
  "wss://www.walletlink.org",
  "https://www.walletlink.org",
];

/** Its port is set in apps/docs/astro.config.ts. */
const DOCS_SERVER = "http://localhost:5557";

// The scripts written into the page's head.
const scriptHashes = [FRAME_SCRIPT, THEME_SCRIPT].map(
  (script) =>
    `sha256-${createHash("sha256").update(script).digest("base64")}` as const,
);

// The deploy workflow sets both from the repository's GitHub Pages settings, so
// project sites (/repo), user sites (/) and custom domains all work.
export default defineConfig({
  site: process.env.SITE_URL || undefined,
  base: process.env.BASE_PATH || "/",
  output: "static",
  integrations: [react()],
  server: { port: 5555 },
  // On the site, apps/docs is in /docs. While developing, this sends you to its own server. Passing its pages on
  // from here doesn't work, because Astro leaves /docs out of the addresses of their scripts and styles.
  vite: {
    server: {
      proxy: {
        "/docs": {
          target: DOCS_SERVER,
          bypass: ({ url }, response) => {
            const path = url === "/docs" ? "/docs/" : url;
            response?.writeHead(302, { location: DOCS_SERVER + path }).end();
          },
        },
      },
    },
  },
  // It sits over the wallet drawer and takes its clicks.
  devToolbar: { enabled: false },
  // Inlining the CSS saves a render-blocking request.
  build: { inlineStylesheets: "always" },
  // GitHub Pages cannot set headers, so this becomes a <meta> tag. Astro adds its own scripts' hashes.
  // Browsers ignore frame-ancestors there, so src/lib/frame.ts does its job.
  security: {
    csp: {
      directives: [
        "default-src 'none'",
        `connect-src ${connectSources.join(" ")}`,
        "img-src 'self' data: blob:",
        "font-src 'self'",
        // Demo's mock chains run in one.
        "worker-src 'self'",
        "frame-src https://verify.walletconnect.org",
        "base-uri 'none'",
        "form-action 'none'",
      ],
      scriptDirective: { hashes: scriptHashes },
      // Vaul adds its styles while running, so they cannot be hashed.
      styleDirective: {
        resources: [
          { resource: "'unsafe-inline'", kind: "element" },
          { resource: "'unsafe-inline'", kind: "attribute" },
        ],
      },
    },
  },
});
