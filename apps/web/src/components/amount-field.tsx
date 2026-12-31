import type { RefObject } from "react";
import { formatUnits } from "viem";
import { useTranslate } from "../i18n";
import { tidyAmount, toWhole } from "../lib/transfer";
import { RollingNumber, RollingText } from "./rolling-text";

/** A token amount, with what it is worth and how much there is. */
export function AmountField({
  id,
  field,
  symbol,
  decimals,
  balance,
  max,
  text,
  value,
  price,
  invalid,
  onText,
}: {
  id: string;
  field: RefObject<HTMLInputElement | null>;
  symbol: string;
  decimals: number;
  balance: bigint;
  /** The most that can be entered. Missing while that isn't known. */
  max: bigint | undefined;
  text: string;
  value: bigint | undefined;
  price: number | undefined;
  /** Its message has the ID `${id}-error`. */
  invalid: boolean;
  onText: (text: string) => void;
}) {
  const t = useTranslate();
  // An empty field is worth nothing, so the first amount rolls up from there.
  const worth = value ?? (Number(text) === 0 ? 0n : undefined);

  return (
    <div className="field">
      <div className="field-header">
        <label className="field-label" htmlFor={id}>
          {t("amount")}
        </label>
        <button
          type="button"
          className="field-action"
          disabled={!max || max <= 0n}
          onClick={() => max && onText(formatUnits(max, decimals))}
        >
          {t("max")}
        </button>
      </div>
      <input
        ref={field}
        id={id}
        data-vaul-no-drag
        className="send-amount"
        inputMode="decimal"
        autoComplete="off"
        enterKeyHint="done"
        placeholder="0"
        value={text}
        aria-invalid={invalid}
        aria-describedby={`${id}-available${invalid ? ` ${id}-error` : ""}`}
        onChange={({ target }) => onText(tidyAmount(target.value))}
      />
      <span id={`${id}-available`} className="send-available">
        <span>
          {!!price && worth !== undefined && (
            <RollingNumber value={toWhole(worth, decimals) * price} as="usd" />
          )}
        </span>
        <span>
          <RollingText
            message="available"
            name="amount"
            value={toWhole(balance, decimals)}
            unit={symbol}
            wraps
          />
        </span>
      </span>
    </div>
  );
}
