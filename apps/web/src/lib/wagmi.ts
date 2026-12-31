import { createConfig, fallback, http } from "wagmi";
import { mainnet, pulsechain } from "wagmi/chains";
import { coinbaseWallet } from "wagmi/connectors/coinbaseWallet";
import { injected } from "wagmi/connectors/injected";
import { safe } from "wagmi/connectors/safe";
import { walletConnect } from "wagmi/connectors/walletConnect";
import { onDemandWalletConnect } from "./walletconnect";

const APP_NAME = "Heartdapp";

// Public by design: it ships in the page. Without it, only installed wallets, Coinbase and Safe work.
const projectId = import.meta.env.PUBLIC_WALLETCONNECT_PROJECT_ID;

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
    : "https://heartdapp.github.io/";

  return [
    onDemandWalletConnect(
      walletConnect({
        projectId,
        // The drawer draws the QR code, so Reown's own window never loads.
        showQrModal: false,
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
  // Reads made at the same time go out as one request. The default limit splits long lists into many.
  batch: { multicall: { batchSize: 16_384 } },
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
