import type { CreateConnectorFn } from "wagmi";
import { type WalletConnectParameters, walletConnect } from "wagmi/connectors";
import robinhoodIcon from "../assets/robinhood-wallet.svg?url";

type Branding = { id: string; name: string; icon?: string };

/**
 * A named row in the wallet modal that connects over WalletConnect. The modal runs the session on
 * the real `walletConnect` connector, so a connected account never reports one of these IDs.
 */
function brandedWallet(branding: Branding) {
  return (params: WalletConnectParameters): CreateConnectorFn =>
    (config) => ({
      ...walletConnect(params)(config),
      ...branding,
      // Without these, each row would open its own relay socket and claim the shared session.
      setup: undefined,
      getProvider: async () => undefined as never,
      isAuthorized: async () => false,
    });
}

// The modal looks up icons and app links by ID, in src/vendor/connectkit/index.js.
export const robinhoodWallet = brandedWallet({
  id: "robinhoodWallet",
  name: "Robinhood Wallet",
  icon: robinhoodIcon,
});
export const phantomWallet = brandedWallet({
  id: "phantomWallet",
  name: "Phantom",
});
export const rainbowWallet = brandedWallet({
  id: "rainbowWallet",
  name: "Rainbow",
});
export const metaMaskWallet = brandedWallet({
  id: "metaMaskWallet",
  name: "MetaMask",
});
