import { useCallback, useEffect, useRef, useState } from "react";
import { Drawer } from "vaul";
import { useConfig, useConnection } from "wagmi";
import { findWalletConnect, startWalletConnect } from "../lib/walletconnect";
import { AccountPanel } from "./account-panel";
import { ConnectButton } from "./connect-button";
import { ConnectPanel } from "./connect-panel";
import { WalletScreen } from "./wallet-screen";
import { WalletConnectPanel } from "./walletconnect-panel";

/**
 * The header button and the drawer it opens: a list of wallets with a WalletConnect
 * screen behind it, or the connected account.
 */
export function WalletDrawer() {
  const config = useConfig();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  return (
    <Drawer.Root
      autoFocus
      open={open}
      onOpenChange={(next) => {
        if (next && config.state.status !== "connected") {
          startWalletConnect(config);
        }
        setOpen(next);
      }}
    >
      <Drawer.Trigger asChild>
        <ConnectButton />
      </Drawer.Trigger>
      <Drawer.Portal>
        <Drawer.Overlay className="wallet-overlay" />
        <Drawer.Content className="wallet-drawer" aria-describedby={undefined}>
          <DrawerBody onClose={close} />
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

function DrawerBody({ onClose }: { onClose: () => void }) {
  const config = useConfig();
  const { address } = useConnection();
  // Keep the opening view while the drawer slides away after connecting or disconnecting.
  const [initialAddress] = useState(address);
  const [height, setHeight] = useState<number>();
  const [pairing, setPairing] = useState(false);
  // Outlasts `pairing`, so the screen is still there while it slides away.
  const [pairingMounted, setPairingMounted] = useState(false);
  const pairingRow = useRef<HTMLElement>(null);

  const changed = !address !== !initialAddress;
  useEffect(() => {
    if (changed) onClose();
  }, [changed, onClose]);

  useEffect(() => {
    if (!pairing) pairingRow.current?.focus({ preventScroll: true });
  }, [pairing]);

  const walletConnect = findWalletConnect(config);

  return (
    <>
      <Drawer.Handle />
      <div className="wallet-screens" style={{ height }}>
        {initialAddress ? (
          <WalletScreen title="Connected" onHeight={setHeight}>
            <AccountPanel
              address={address ?? initialAddress}
              onDisconnect={onClose}
            />
          </WalletScreen>
        ) : (
          <WalletScreen
            title="Connect wallet"
            active={!pairing}
            onHeight={setHeight}
          >
            <ConnectPanel
              onWalletConnect={(row) => {
                pairingRow.current = row;
                setPairing(true);
                setPairingMounted(true);
              }}
            />
          </WalletScreen>
        )}
        {pairingMounted && walletConnect && (
          <WalletScreen
            title="WalletConnect"
            side="right"
            active={pairing}
            onBack={() => setPairing(false)}
            onHidden={() => setPairingMounted(false)}
            onHeight={setHeight}
          >
            <WalletConnectPanel connector={walletConnect} />
          </WalletScreen>
        )}
      </div>
      <Drawer.Close
        className="wallet-drawer-button wallet-drawer-close"
        aria-label="Close"
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="m4 4 8 8M12 4l-8 8" />
        </svg>
      </Drawer.Close>
    </>
  );
}
