import { useSyncExternalStore } from "react";
import { useAccount, useConfig, useEnsName } from "wagmi";
import { mainnet } from "wagmi/chains";
import { prewarmWalletConnect } from "../lib/walletconnect";
import { useConnectModal } from "./connect-modal-provider";

const noSubscription = () => () => {};

const shortAddress = (address: string) =>
  `${address.slice(0, 6)}…${address.slice(-4)}`;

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

  let label = "Connect wallet";
  if (hydrated && address) label = ensName ?? shortAddress(address);
  else if (open) label = "Connecting…";

  return (
    <button
      type="button"
      className="connect-button"
      aria-haspopup="dialog"
      title={hydrated ? address : undefined}
      onMouseEnter={warmUp}
      onFocus={warmUp}
      onPointerDown={warmUp}
      onClick={() => setOpen(true)}
    >
      {label}
    </button>
  );
}
