import { useEffect, useRef } from "react";
import { useConnection } from "wagmi";
import { AccountPanel } from "./account-panel";
import { ConnectPanel } from "./connect-panel";

/** The wallet window: a list of wallets, or the connected account. */
export function WalletDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { address } = useConnection();

  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape already closes a modal dialog.
    <dialog
      ref={dialog}
      className="wallet-dialog"
      aria-labelledby="wallet-dialog-title"
      onClose={onClose}
      onClick={(event) => {
        // The content fills the dialog, so only the backdrop reports the dialog itself.
        if (event.target === dialog.current) onClose();
      }}
    >
      {open && (
        <div className="wallet-dialog-content">
          <div className="wallet-dialog-header">
            <h2 id="wallet-dialog-title">
              {address ? "Connected" : "Connect wallet"}
            </h2>
            <button
              type="button"
              className="wallet-dialog-close"
              aria-label="Close"
              onClick={onClose}
            >
              ✕
            </button>
          </div>
          {address ? (
            <AccountPanel address={address} onDisconnect={onClose} />
          ) : (
            <ConnectPanel onDone={onClose} />
          )}
        </div>
      )}
    </dialog>
  );
}
