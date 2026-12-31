import { useEffect, useId, useRef, useState } from "react";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { parseEnsName, useEnsLookup } from "../lib/ens";
import {
  MAX_NAME_LENGTH,
  parseAddress,
  removeWallet,
  type SavedWallet,
  saveWallet,
  useSavedWallets,
} from "../lib/saved-wallets";
import { AddressAvatar } from "./address-avatar";
import { ScanIcon } from "./icons";
import { ReceiveAddress } from "./receive-address";

/** Whether there is a camera. Asking doesn't turn it on or need permission. */
function useHasCamera() {
  const [hasCamera, setHasCamera] = useState(false);
  useEffect(() => {
    let disposed = false;
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((devices) => {
        if (disposed) return;
        setHasCamera(devices.some(({ kind }) => kind === "videoinput"));
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);
  return hasCamera;
}

function NameField({
  value,
  onChange,
}: {
  value: string;
  onChange: (name: string) => void;
}) {
  const t = useTranslate();
  return (
    <label className="field">
      <span className="field-label">{t("nameOptional")}</span>
      <input
        data-vaul-no-drag
        value={value}
        maxLength={MAX_NAME_LENGTH}
        placeholder={t("nameExample")}
        autoComplete="off"
        enterKeyHint="done"
        onChange={({ target }) => onChange(target.value)}
      />
    </label>
  );
}

/** Adds a wallet by its address or ENS name. The address is kept above, because the scanner fills it in too. */
export function AddWalletPanel({
  address: text,
  onAddress,
  onScan,
  onDone,
}: {
  address: string;
  onAddress: (address: string) => void;
  onScan: () => void;
  onDone: () => void;
}) {
  const t = useTranslate();
  const id = useId();
  const hasCamera = useHasCamera();
  const wallets = useSavedWallets();
  const field = useRef<HTMLTextAreaElement>(null);
  // Unset until it is edited. Clearing it counts.
  const [ownName, setOwnName] = useState<string>();
  // The text that was refused, so the message goes away once it changes.
  const [refused, setRefused] = useState<{ text: string; why: MessageKey }>();
  const typed = parseAddress(text);
  const ensName = typed ? undefined : parseEnsName(text);
  const lookup = useEnsLookup(ensName);
  const suggested = lookup.address && ensName?.slice(0, MAX_NAME_LENGTH);
  const name = ownName ?? suggested ?? "";
  const error =
    lookup.problem ?? (refused?.text === text ? refused.why : undefined);

  return (
    <form
      className="wallet-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (lookup.pending) return;
        const address = typed ?? lookup.address;
        const why = !address
          ? "addressInvalid"
          : wallets.some((wallet) => wallet.address === address) &&
            "addressSaved";
        if (!address || why) {
          setRefused({ text, why: why || "addressInvalid" });
          field.current?.focus();
          return;
        }
        saveWallet({ address, name: name.trim() });
        onDone();
      }}
    >
      <div className="field">
        <div className="field-header">
          <label className="field-label" htmlFor={id}>
            {t("address")}
          </label>
          {hasCamera && (
            <button type="button" className="field-action" onClick={onScan}>
              <ScanIcon />
              {t("scan")}
            </button>
          )}
        </div>
        <textarea
          ref={field}
          id={id}
          data-vaul-no-drag
          className="address-rows"
          rows={2}
          value={text}
          placeholder={t("addressExample")}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="next"
          aria-invalid={!!error}
          aria-describedby={error && `${id}-error`}
          onChange={({ target }) =>
            onAddress(
              parseAddress(target.value) ?? target.value.replace(/\s/g, ""),
            )
          }
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
        />
        {/* Shown before saving, so the address behind a name can be checked. */}
        <div aria-live="polite">
          {lookup.pending && (
            <span className="field-label">{t("ensLooking")}</span>
          )}
          {lookup.address && (
            <span className="address-rows ens-address">{lookup.address}</span>
          )}
        </div>
      </div>
      {error && (
        <p id={`${id}-error`} className="wallet-error" role="alert">
          {t(error)}
        </p>
      )}
      <NameField value={name} onChange={setOwnName} />
      <button type="submit" className="wallet-action" disabled={lookup.pending}>
        {t("save")}
      </button>
    </form>
  );
}

export function SavedWalletPanel({
  wallet: { address, name: savedName },
  onDone,
}: {
  wallet: SavedWallet;
  onDone: () => void;
}) {
  const t = useTranslate();
  const [name, setName] = useState(savedName);

  return (
    <form
      className="wallet-form"
      onSubmit={(event) => {
        event.preventDefault();
        saveWallet({ address, name: name.trim() });
        onDone();
      }}
    >
      <span className="account-avatar">
        <AddressAvatar address={address} />
      </span>
      <ReceiveAddress address={address} />
      <NameField value={name} onChange={setName} />
      <button type="submit" className="wallet-action">
        {t("save")}
      </button>
      <button
        type="button"
        className="wallet-action wallet-disconnect"
        onClick={() => {
          removeWallet(address);
          onDone();
        }}
      >
        {t("removeWallet")}
      </button>
    </form>
  );
}
