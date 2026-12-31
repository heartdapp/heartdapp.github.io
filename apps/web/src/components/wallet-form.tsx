import { useRef, useState } from "react";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { isDemo } from "../lib/demo";
import {
  MAX_NAME_LENGTH,
  removeWallet,
  renameWallet,
  type SavedWallet,
  saveWallet,
  useSavedWallets,
} from "../lib/saved-wallets";
import { AddressAvatar } from "./address-avatar";
import { AddressField, useAddressText } from "./address-field";
import { ReceiveAddress } from "./receive-address";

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

/** Adds a wallet by its address or ENS name. The text is kept above, because the scanner fills it in too. */
export function AddWalletPanel({
  text,
  onText,
  onScan,
  onDone,
}: {
  text: string;
  onText: (text: string) => void;
  onScan: () => void;
  onDone: () => void;
}) {
  const t = useTranslate();
  const wallets = useSavedWallets();
  const field = useRef<HTMLTextAreaElement>(null);
  // Unset until it is edited. Clearing it counts.
  const [ownName, setOwnName] = useState<string>();
  // The text that was refused, so the message goes away once it changes.
  const [refused, setRefused] = useState<{ text: string; why: MessageKey }>();
  const { address, ensName, lookup } = useAddressText(text);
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
        if (lookup.problem) {
          field.current?.focus();
          return;
        }
        const why: MessageKey | false = !address
          ? "addressInvalid"
          : isDemo(address)
            ? "receiveDemo"
            : wallets.some(
                (wallet) =>
                  wallet.address.toLowerCase() === address.toLowerCase(),
              ) && "addressSaved";
        if (!address || why) {
          setRefused({ text, why: why || "addressInvalid" });
          field.current?.focus();
          return;
        }
        if (!saveWallet({ address, name: name.trim() })) {
          setRefused({ text, why: "addressInvalid" });
          field.current?.focus();
          return;
        }
        onDone();
      }}
    >
      <AddressField
        label={t("address")}
        field={field}
        text={text}
        onText={onText}
        onScan={onScan}
        lookup={lookup}
        error={error}
      />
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
        renameWallet(address, name.trim());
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
