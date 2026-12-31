import { type RefObject, useId } from "react";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { parseEnsName, useEnsLookup } from "../lib/ens";
import { parseAddress } from "../lib/saved-wallets";
import { CameraIcon, PasteIcon } from "./icons";

/** Cleans text pasted into an address field without dropping non-address text. */
export function cleanPastedAddress(text: string): string {
  return parseAddress(text) ?? text.replace(/[\r\n\t]/g, "").trim();
}

/** Finds the address in a field's text, which may be an ENS name. */
export function useAddressText(text: string) {
  const typed = parseAddress(text);
  const ensName = typed ? undefined : parseEnsName(text.trim());
  const lookup = useEnsLookup(ensName);
  return { address: typed ?? lookup.address, ensName, lookup };
}

/** Takes an address or an ENS name, typed, pasted or scanned. */
export function AddressField({
  label,
  field,
  text,
  onText,
  onScan,
  lookup,
  error,
  autoCorrect = true,
}: {
  label: string;
  field: RefObject<HTMLTextAreaElement | null>;
  text: string;
  onText: (text: string) => void;
  onScan: () => void;
  lookup: ReturnType<typeof useEnsLookup>;
  error?: MessageKey;
  autoCorrect?: boolean;
}) {
  const t = useTranslate();
  const id = useId();
  // The system's text replacements only work while these are on: Chrome needs autocorrect, and Safari
  // needs the spelling check. Once there is an address or a name, both would only get in the way.
  const typing = !parseAddress(text) && !parseEnsName(text.trim());

  const paste = () => {
    navigator.clipboard?.readText?.().then(
      (clipboard) => {
        if (!field.current) return;
        const pasted = cleanPastedAddress(clipboard);
        if (pasted) onText(pasted);
      },
      () => {}, // The browser refused, so leave the field as it is.
    );
  };

  return (
    <>
      <div className="field">
        <div className="field-header">
          <label className="field-label" htmlFor={id}>
            {label}
          </label>
          <div className="field-actions">
            <button
              type="button"
              className="field-action field-icon"
              aria-label={t("paste")}
              title={t("paste")}
              onClick={paste}
            >
              <PasteIcon />
            </button>
            <button
              type="button"
              className="field-action field-icon"
              aria-label={t("scanTitle")}
              title={t("scanTitle")}
              onClick={onScan}
            >
              <CameraIcon />
            </button>
          </div>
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
          autoCorrect={typing && autoCorrect ? "on" : "off"}
          spellCheck={typing && autoCorrect}
          enterKeyHint="next"
          aria-invalid={!!error}
          aria-describedby={error && `${id}-error`}
          onChange={({ target }) =>
            onText(
              // Spaces stay, because typing one is what accepts a text replacement.
              parseAddress(target.value) ??
                target.value.replace(/[\r\n\t]/g, ""),
            )
          }
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
        />
        {/* Shown first, so the address behind a name can be checked. */}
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
    </>
  );
}
