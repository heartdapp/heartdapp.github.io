import { type RefObject, useId } from "react";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { parseEnsName, useEnsLookup } from "../lib/ens";
import { parsePaymentTarget } from "../lib/saved-wallets";
import { CameraIcon, PasteIcon } from "./icons";

/** Cleans text pasted into an address field without dropping non-address or unsupported-chain text. */
export function cleanPastedAddress(text: string): string {
  return (
    parsePaymentTarget(text)?.address ?? text.replace(/[\r\n\t]/g, "").trim()
  );
}

/** Finds the address (and any explicit supported EIP-681 chainId) in a field's text, or an ENS name. */
export function useAddressText(text: string) {
  const target = parsePaymentTarget(text);
  const typed = target?.address;
  const ensName = typed ? undefined : parseEnsName(text.trim());
  const lookup = useEnsLookup(ensName);
  return {
    address: typed ?? lookup.address,
    chainId: target?.chainId,
    ensName,
    lookup,
  };
}

/** Takes an address or an ENS name, typed, pasted or scanned. */
export function AddressField({
  label,
  field,
  text,
  note,
  onText,
  onChainId,
  onScan,
  lookup,
  error,
  autoCorrect = true,
}: {
  label: string;
  field: RefObject<HTMLTextAreaElement | null>;
  text: string;
  /** Optional label shown under a typed or picked address (e.g. a saved wallet name). */
  note?: string;
  onText: (text: string, chainId?: 1 | 369) => void;
  /** Called when an EIP-681 payment URI specifies a supported `@chainId`. */
  onChainId?: (chainId: 1 | 369) => void;
  onScan: () => void;
  lookup: ReturnType<typeof useEnsLookup>;
  error?: MessageKey;
  autoCorrect?: boolean;
}) {
  const t = useTranslate();
  const id = useId();
  // The system's text replacements only work while these are on: Chrome needs autocorrect, and Safari
  // needs the spelling check. Once there is an address or a name, both would only get in the way.
  const typing = !parsePaymentTarget(text) && !parseEnsName(text.trim());

  const paste = () => {
    navigator.clipboard?.readText?.().then(
      (clipboard) => {
        if (!field.current) return;
        const target = parsePaymentTarget(clipboard);
        const pasted = cleanPastedAddress(clipboard);
        if (pasted) {
          onText(pasted, target?.chainId);
          if (target?.chainId) onChainId?.(target.chainId);
        }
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
          onChange={({ target }) => {
            const parsed = parsePaymentTarget(target.value);
            onText(
              // Spaces stay, because typing one is what accepts a text replacement.
              parsed?.address ?? target.value.replace(/[\r\n\t]/g, ""),
              parsed?.chainId,
            );
            if (parsed?.chainId) onChainId?.(parsed.chainId);
          }}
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
          {!lookup.pending && !lookup.address && note && (
            <span className="field-label">{note}</span>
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
