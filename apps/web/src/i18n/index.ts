import { useCallback } from "react";
import { language } from "../lib/settings";
import { ar } from "./ar";
import { ca } from "./ca";
import { cs } from "./cs";
import { da } from "./da";
import { de } from "./de";
import { el } from "./el";
import {
  type ExtractPlaceholders,
  en,
  type MessageKey,
  type MessagePlaceholders,
  type Messages,
  type TranslateArgs,
} from "./en";
import { es } from "./es";
import { fi } from "./fi";
import { fr } from "./fr";
import { he } from "./he";
import { hi } from "./hi";
import { hr } from "./hr";
import { hu } from "./hu";
import { it } from "./it";
import { ja } from "./ja";
import { ko } from "./ko";
import type { Language } from "./languages";
import { ms } from "./ms";
import { nb } from "./nb";
import { nl } from "./nl";
import { pl } from "./pl";
import { ptBR } from "./pt-br";
import { ro } from "./ro";
import { ru } from "./ru";
import { sk } from "./sk";
import { sv } from "./sv";
import { th } from "./th";
import { tr } from "./tr";
import { uk } from "./uk";
import { vi } from "./vi";
import { zh } from "./zh";
import { zhHant } from "./zh-hant";

export const messages: Record<Language, Messages> = {
  en,
  zh,
  ja,
  ko,
  ar,
  es,
  fr,
  ru,
  it,
  de,
  pl,
  nl,
  sv,
  el,
  hi,
  "pt-BR": ptBR,
  vi,
  tr,
  th,
  "zh-Hant": zhHant,
  uk,
  ms,
  ro,
  hu,
  cs,
  he,
  da,
  fi,
  nb,
  sk,
  hr,
  ca,
};

export type { ExtractPlaceholders, MessagePlaceholders, TranslateArgs };

export type Translate = <K extends MessageKey>(
  key: K,
  ...args: TranslateArgs<K>
) => string;

/** Returns a function that looks up text in the chosen language and fills in its {placeholders}. */
export function useTranslate(): Translate {
  const chosen = language.use();
  return useCallback(
    <K extends MessageKey>(key: K, ...args: TranslateArgs<K>) => {
      const values = args[0] as Record<string, string> | undefined;
      return messages[chosen][key].replace(
        /\{(\w+)\}/g,
        (placeholder, name) => values?.[name] ?? placeholder,
      );
    },
    [chosen],
  );
}
