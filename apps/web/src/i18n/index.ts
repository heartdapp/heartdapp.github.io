import { useCallback } from "react";
import { language } from "../lib/settings";
import { en, type MessageKey, type Messages } from "./en";
import { es } from "./es";
import { fr } from "./fr";
import { ko } from "./ko";
import type { Language } from "./languages";
import { zh } from "./zh";

export const messages: Record<Language, Messages> = { en, es, zh, ko, fr };

/** Returns a function that looks up text in the chosen language and fills in its {placeholders}. */
export function useTranslate() {
  const chosen = language.use();
  return useCallback(
    (key: MessageKey, values: Record<string, string> = {}) =>
      messages[chosen][key].replace(
        /\{(\w+)\}/g,
        (placeholder, name) => values[name] ?? placeholder,
      ),
    [chosen],
  );
}
