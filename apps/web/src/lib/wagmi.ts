import { createConfig, fallback, http } from "wagmi";
import { mainnet, pulsechain } from "wagmi/chains";
import {
  coinbaseWallet,
  injected,
  safe,
  walletConnect,
} from "wagmi/connectors";
import {
  metaMaskWallet,
  phantomWallet,
  rainbowWallet,
  robinhoodWallet,
} from "./branded-wallets";
import { resilientDisconnect } from "./walletconnect";

const APP_NAME = "Heartican";

// Public by design: it ships in the page. Without it, only installed wallets, Coinbase and Safe work.
const projectId = import.meta.env.PUBLIC_WALLETCONNECT_PROJECT_ID;

const browser = typeof window === "undefined" ? undefined : window;
const provider = browser?.ethereum as { isMetaMask?: boolean } | undefined;
const isMobile =
  !!browser && /iPhone|iPad|iPod|Android/i.test(browser.navigator.userAgent);
const isFramed = !!browser && browser.parent !== browser;
const hasGlobal = (name: string) => !!browser && name in browser;

function walletConnectors() {
  if (!projectId) {
    if (browser && import.meta.env.DEV) {
      console.warn(
        "Set PUBLIC_WALLETCONNECT_PROJECT_ID in apps/web/.env to show the WalletConnect wallets.",
      );
    }
    return { branded: [], generic: [] };
  }

  const url = browser
    ? new URL(import.meta.env.BASE_URL, browser.location.origin).href
    : "https://heartican.github.io/";
  const params = {
    projectId,
    showQrModal: false,
    metadata: {
      name: APP_NAME,
      description: APP_NAME,
      url,
      icons: [],
      // Lets the wallet app send people back here after they approve.
      redirect: { native: url, universal: url },
    },
  };

  return {
    // An installed extension already has its own row, so skip the branded one.
    branded: [
      robinhoodWallet(params),
      ...(hasGlobal("phantom") ? [] : [phantomWallet(params)]),
      ...(isMobile || hasGlobal("rainbow") ? [] : [rainbowWallet(params)]),
      ...(isMobile && !provider?.isMetaMask ? [metaMaskWallet(params)] : []),
    ],
    generic: [
      resilientDisconnect(
        walletConnect({
          ...params,
          telemetryEnabled: false,
          isNewChainsStale: false,
        }),
      ),
    ],
  };
}

const { branded, generic } = walletConnectors();

// The modal keeps this order, except that installed wallets move up to just below Robinhood.
// wagmi adds installed EIP-6963 wallets itself.
const connectors = [
  ...branded,
  ...(isFramed
    ? [safe({ allowedDomains: [/^https:\/\/app\.safe\.global$/] })]
    : []),
  // A phone browser has no extensions, so this row only works inside a wallet app.
  ...(!isMobile || provider ? [injected()] : []),
  ...(isMobile
    ? []
    : [
        coinbaseWallet({
          appName: APP_NAME,
          preference: { options: "all", telemetry: false },
        }),
      ]),
  ...generic,
];

export const config = createConfig({
  chains: [mainnet, pulsechain],
  // Endpoints covered by the audit in packages/smart-rpc.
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
  connectors,
  ssr: true,
});
