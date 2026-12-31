import { useEffect, useRef, useState } from "react";
import {
  amountText,
  amountValue,
  NO_AMOUNT,
  pressAmount,
  typeAmount,
  type Units,
} from "./amount";
import { denomination } from "./settings";

/** A large amount that is typed in dollars or in tokens. Typing goes to it without choosing it first. */
export function useAmount(isLocked: boolean, onChange: () => void) {
  const field = useRef<HTMLInputElement>(null);
  const [amount, setAmount] = useState(NO_AMOUNT);
  const setting = denomination.use();
  const [chosen, setChosen] = useState(setting);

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

  const change = (next: typeof amount) => {
    if (isLocked) return;
    setAmount(next);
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
        onText: (next: string) =>
          change({ text: typeAmount(text, next, units) }),
        onKey: (key: string) => change({ text: pressAmount(text, key, units) }),
        onFlip() {
          // The amount stays the same, to the last digit.
          setAmount(value === 0n ? NO_AMOUNT : { text, exact: value });
          setChosen(inDollars ? "units" : "usd");
        },
      };
    },
  };
}
