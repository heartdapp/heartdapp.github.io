import { createConfig, fallback, http } from "wagmi";
import { mainnet, pulsechain } from "wagmi/chains";
import { coinbaseWallet } from "wagmi/connectors/coinbaseWallet";
import { injected } from "wagmi/connectors/injected";
import { safe } from "wagmi/connectors/safe";
import { walletConnect } from "wagmi/connectors/walletConnect";
import { onDemandWalletConnect } from "./walletconnect";

const APP_NAME = "Heartican";

// Public by design: it ships in the page. Without it, only installed wallets, Coinbase and Safe work.
const projectId = import.meta.env.PUBLIC_WALLETCONNECT_PROJECT_ID;

// Reown's IDs for the wallets listed first in its window, from https://walletguide.walletconnect.com.
const FEATURED_WALLETS = [
  "8837dd9413b1d9b585ee937d27a816590248386d9dbf59f5cd3422dbbb65683e", // Robinhood
  "1ae92b26df02f0abca6304df07debccd18262fdf5fe82daa81593582dac9a369", // Rainbow
  "c57ca95b47569778a828d19178114f4db188b89b763c899ba0be274e97267d96", // MetaMask
];

const browser = typeof window === "undefined" ? undefined : window;

function walletConnectors() {
  if (!projectId) {
    if (browser && import.meta.env.DEV) {
      console.warn(
        "Set PUBLIC_WALLETCONNECT_PROJECT_ID in apps/web/.env to show WalletConnect.",
      );
    }
    return [];
  }

  const url = browser
    ? new URL(import.meta.env.BASE_URL, browser.location.origin).href
    : "https://heartican.github.io/";

  return [
    onDemandWalletConnect(
      walletConnect({
        projectId,
        // Opens Reown's window, in the build without email login, swaps or card purchases.
        showQrModal: true,
        qrModalOptions: {
          explorerRecommendedWalletIds: FEATURED_WALLETS,
          themeMode: browser?.matchMedia("(prefers-color-scheme: dark)").matches
            ? "dark"
            : "light",
          // Setting a font also stops Reown's own from loading.
          themeVariables: { "--wcm-font-family": "system-ui, sans-serif" },
        },
        metadata: {
          name: APP_NAME,
          description: APP_NAME,
          url,
          icons: [],
          // Lets the wallet app send people back here after they approve.
          redirect: { native: url, universal: url },
        },
        telemetryEnabled: false,
        isNewChainsStale: false,
      }),
    ),
  ];
}

export const config = createConfig({
  chains: [mainnet, pulsechain],
  // Endpoints covered by the audit in packages/smart-rpc. New ones must also go in the content
  // security policy in astro.config.ts, or the browser blocks them.
  transports: {
    [mainnet.id]: fallback([
      http("https://ethereum-rpc.publicnode.com"),
      http("https://eth.drpc.org"),
    ]),
    [pulsechain.id]: fallback([
      http("https://rpc.pulsechain.com"),
      http("https://pulsechain-rpc.publicnode.com"),
    ]),
  },
  // wagmi adds installed EIP-6963 wallets itself.
  connectors: [
    ...(browser && browser.parent !== browser
      ? [safe({ allowedDomains: [/^https:\/\/app\.safe\.global$/] })]
      : []),
    injected(),
    coinbaseWallet({
      appName: APP_NAME,
      preference: { options: "all", telemetry: false },
    }),
    ...walletConnectors(),
  ],
  ssr: true,
});
