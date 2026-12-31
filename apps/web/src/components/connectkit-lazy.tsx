import { useEffect, useRef } from "react";
import {
  ConnectKitProvider,
  setDefaultAppMeta,
  type Types,
  useModal,
} from "../vendor/connectkit/index.js";
import { AddressAvatar } from "./address-avatar";
import { useConnectModal } from "./connect-modal-provider";

setDefaultAppMeta({ appName: "Heartican" });

const customTheme = { "--ck-font-family": "system-ui, sans-serif" };
const options = {
  walletConnectName: "WalletConnect",
  customAvatar: ({ address, size }: Types.CustomAvatarProps) =>
    address && <AddressAvatar address={address} size={size} />,
};

/** Keeps the app's open flag and ConnectKit's own one in step. */
function ModalBridge() {
  const app = useConnectModal();
  const kit = useModal();
  const latest = useRef({ app: app.open, kit: kit.open });
  const previous = useRef<{ app: boolean; kit: boolean } | null>(null);

  useEffect(() => {
    const current = { app: app.open, kit: kit.open };
    latest.current = current;
    const last = previous.current;

    // ConnectKit closes itself while mounting, so apply the first open after that.
    if (!last && current.app !== current.kit) {
      const timer = setTimeout(() => {
        previous.current = latest.current;
        if (latest.current.app !== latest.current.kit) {
          kit.setOpen(latest.current.app);
        }
      });
      return () => clearTimeout(timer);
    }

    previous.current = current;
    if (current.app === current.kit) return;
    // Only one side writes per render. If both did, they would undo each other.
    if (!last || current.app !== last.app) kit.setOpen(current.app);
    else if (current.kit !== last.kit) app.setOpen(current.kit);
  }, [app.open, app.setOpen, kit.open, kit.setOpen]);

  return null;
}

export default function ConnectKitLazy() {
  return (
    <ConnectKitProvider
      theme="auto"
      mode="auto"
      customTheme={customTheme}
      options={options}
    >
      <ModalBridge />
    </ConnectKitProvider>
  );
}
