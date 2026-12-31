import { type RefObject, useEffect, useId, useState } from "react";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { parseEnsName, useEnsLookup } from "../lib/ens";
import { parseAddress } from "../lib/saved-wallets";
import { ScanIcon } from "./icons";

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
  const hasCamera = useHasCamera();
  // The system's text replacements only work while these are on: Chrome needs autocorrect, and Safari
  // needs the spelling check. Once there is an address or a name, both would only get in the way.
  const typing = !parseAddress(text) && !parseEnsName(text.trim());

  return (
    <>
      <div className="field">
        <div className="field-header">
          <label className="field-label" htmlFor={id}>
            {label}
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
