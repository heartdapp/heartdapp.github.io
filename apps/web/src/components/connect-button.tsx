import { type ComponentProps, useSyncExternalStore } from "react";
import { useConnection } from "wagmi";

const noSubscription = () => () => {};

export function ConnectButton(props: ComponentProps<"button">) {
  const { address } = useConnection();
  // The static page has no wallet, so the first client render must match that.
  const hydrated = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );

  return (
    <button {...props} type="button" className="connect-button">
      {hydrated && address ? (
        <span className="profile-label">Profile</span>
      ) : (
        "Connect wallet"
      )}
    </button>
  );
}
