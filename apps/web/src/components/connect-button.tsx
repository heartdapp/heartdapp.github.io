import { useSyncExternalStore } from "react";
import { useConnection, useEnsName } from "wagmi";
import { mainnet } from "wagmi/chains";
import { Address } from "./address";

const noSubscription = () => () => {};

export function ConnectButton({ onClick }: { onClick: () => void }) {
  const { address } = useConnection();
  const { data: ensName } = useEnsName({ chainId: mainnet.id, address });
  // The static page has no wallet, so the first client render must match that.
  const hydrated = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  const account = hydrated ? address : undefined;

  return (
    <button
      type="button"
      className="connect-button"
      aria-haspopup="dialog"
      data-connected={account ? "" : undefined}
      onClick={onClick}
    >
      {account ? (
        <Address address={account} name={ensName ?? undefined} />
      ) : (
        "Connect wallet"
      )}
    </button>
  );
}
