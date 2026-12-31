import react from "@astrojs/react";
import { defineConfig } from "astro/config";

// Servers the page may contact. Reown's tracking server, pulse.walletconnect.org, is left out on
// purpose: its code reports wallet addresses there, and has no setting to stop it.
const connectSources = [
  "'self'",
  // Ethereum and PulseChain, matching src/lib/wagmi.ts.
  "https://ethereum-rpc.publicnode.com",
  "https://eth.drpc.org",
  "https://rpc.pulsechain.com",
  "https://pulsechain-rpc.publicnode.com",
  // WalletConnect's relay.
  "wss://relay.walletconnect.org",
  // Coinbase Wallet's phone app.
  "wss://www.walletlink.org",
  "https://www.walletlink.org",
];

// The deploy workflow sets both from the repository's GitHub Pages settings, so
// project sites (/repo), user sites (/) and custom domains all work.
export default defineConfig({
  site: process.env.SITE_URL || undefined,
  base: process.env.BASE_PATH || "/",
  output: "static",
  integrations: [react()],
  server: { port: 5555 },
  // It sits over the wallet drawer and takes its clicks.
  devToolbar: { enabled: false },
  // Inlining the CSS saves a render-blocking request.
  build: { inlineStylesheets: "always" },
  // GitHub Pages cannot set headers, so this becomes a <meta> tag. Astro adds the script hashes.
  security: {
    csp: {
      directives: [
        "default-src 'none'",
        `connect-src ${connectSources.join(" ")}`,
        "img-src 'self' data: blob:",
        "font-src 'self'",
        "frame-src https://verify.walletconnect.org",
        "base-uri 'none'",
        "form-action 'none'",
      ],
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
