import { useEffect, useRef, useState } from "react";
import {
  type Amount,
  amountText,
  amountValue,
  NO_AMOUNT,
  pressAmount,
  typeAmount,
  type Units,
} from "./amount";
import { denomination } from "./settings";

/**
 * A large amount that is typed in dollars or in tokens. Typing goes to it without choosing it first.
 * Pass `resetKey` (e.g. `"${chainId}:${symbol}"`) to reset `{ text, exact }` automatically on token switches.
 */
export function useAmount(
  isLocked: boolean,
  onChange: () => void,
  resetKey?: string,
) {
  const field = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<{
    key: string | undefined;
    amount: Amount;
  }>({ key: resetKey, amount: NO_AMOUNT });
  const setting = denomination.use();
  const [chosen, setChosen] = useState(setting);

  // Immediately mask stale state during render when resetKey changes, and clear stored state in an effect
  // so switching back to a previous token never resurrects an older amount.
  const amount = state.key === resetKey ? state.amount : NO_AMOUNT;
  useEffect(() => {
    setState((prev) =>
      prev.key === resetKey ? prev : { key: resetKey, amount: NO_AMOUNT },
    );
  }, [resetKey]);

  useEffect(() => {
    const onKeyDown = ({ key, metaKey, ctrlKey, altKey }: KeyboardEvent) => {
      const { activeElement } = document;
      const input = field.current;
      if (
        !input ||
        input.closest("[inert]") ||
        activeElement?.matches("input, textarea") ||
        metaKey ||
        ctrlKey ||
        altKey ||
        !/^([\d.,]|Backspace)$/.test(key)
      )
        return;
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const change = (next: Amount) => {
    if (isLocked) return;
    setState({ key: resetKey, amount: next });
    onChange();
  };

  return {
    field,
    clear: () => change(NO_AMOUNT),
    /** Takes an amount to the last digit. */
    setExact: (exact: bigint) => change({ text: "0", exact }),
    /** What the amount is of a token with this price, if it has one. */
    of({ decimals, price }: Units) {
      const inDollars = chosen === "usd" && price !== undefined;
      const units = { decimals, price: inDollars ? price : undefined };
      const value = amountValue(amount, units);
      // What an exact amount is worth moves with the price.
      const text =
        amount.exact === undefined
          ? amount.text
          : amountText(amount.exact, units);
      return {
        inDollars,
        value,
        text,
        onText: (typed: string) => {
          const next = typeAmount(text, typed, units);
          if (next !== text) change({ text: next });
        },
        onKey: (key: string) => {
          const next = pressAmount(text, key, units);
          if (next !== text) change({ text: next });
          else if (key === "delete" && amount.exact !== undefined)
            change(NO_AMOUNT);
        },
        onFlip() {
          if (price === undefined) return;
          // The amount stays the same, to the last digit.
          setState({
            key: resetKey,
            amount: value === 0n ? NO_AMOUNT : { text, exact: value },
          });
          setChosen(inDollars ? "units" : "usd");
        },
      };
    },
  };
}
