import { useSyncExternalStore } from "react";
import { useAccount, useConfig, useEnsName } from "wagmi";
import { mainnet } from "wagmi/chains";
import { prewarmWalletConnect } from "../lib/walletconnect";
import { Address } from "./address";
import { useConnectModal } from "./connect-modal-provider";

const noSubscription = () => () => {};

export function ConnectButton() {
  const config = useConfig();
  const { open, setOpen, prewarm } = useConnectModal();
  const { address } = useAccount();
  const { data: ensName } = useEnsName({ chainId: mainnet.id, address });
  // The static page has no wallet, so the first client render must match that.
  const hydrated = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );

  const warmUp = () => {
    prewarm();
    prewarmWalletConnect(config);
  };

  const account = hydrated ? address : undefined;

  return (
    <button
      type="button"
      className="connect-button"
      aria-haspopup="dialog"
      data-connected={account ? "" : undefined}
      onMouseEnter={warmUp}
      onFocus={warmUp}
      onPointerDown={warmUp}
      onClick={() => setOpen(true)}
    >
      {account ? (
        <Address address={account} name={ensName ?? undefined} />
      ) : open ? (
        "Connecting…"
      ) : (
        "Connect wallet"
      )}
    </button>
  );
}
