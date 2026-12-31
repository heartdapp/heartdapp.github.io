import { useSyncExternalStore } from "react";
import { LANGUAGES, type Language } from "../i18n/languages";
import { isSlippage } from "./slippage";

/**
 * A choice kept in localStorage. Every part of the page that uses it updates together, although the
 * header and the portfolio are separate React trees.
 */
export function setting<T extends string>(
  name: string,
  initial: T,
  isValid: (value: string) => value is T,
) {
  const key = `heartican.${name}`;
  const listeners = new Set<() => void>();
  // Set when storage is blocked, so the choice still lasts until the page closes.
  let unsaved: T | undefined;

  const get = (): T => {
    if (unsaved !== undefined) return unsaved;
    try {
      const saved = localStorage.getItem(key);
      return saved !== null && isValid(saved) ? saved : initial;
    } catch {
      return initial;
    }
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    window.addEventListener("storage", listener); // Another tab changed it.
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", listener);
    };
  };

  return {
    get,
    set(value: T) {
      try {
        localStorage.setItem(key, value);
      } catch {
        unsaved = value;
      }
      for (const listener of listeners) listener();
    },
    // The static page is built with the initial value, so the first client render must match that.
    use: () => useSyncExternalStore(subscribe, get, () => initial),
  };
}

const oneOf =
  <T extends string>(...options: readonly T[]) =>
  (value: string): value is T =>
    (options as readonly string[]).includes(value);

export type Denomination = "usd" | "units";

export const language = setting<Language>(
  "language",
  "en",
  oneOf(...LANGUAGES),
);
export const denomination = setting<Denomination>(
  "denomination",
  "usd",
  oneOf("usd", "units"),
);
/** Demo mode shows a made-up wallet instead of the real ones. */
export const mode = setting<"demo" | "live">(
  "mode",
  "live",
  oneOf("demo", "live"),
);
/** A percentage, such as "0.5". Nothing on the site swaps yet, so nothing reads it but the menu. */
export const slippage = setting<string>("slippage", "0.5", isSlippage);
