import { useRef, useState } from "react";
import ar from "../assets/flags/ar.svg?url";
import ca from "../assets/flags/ca.svg?url";
import cs from "../assets/flags/cs.svg?url";
import da from "../assets/flags/da.svg?url";
import de from "../assets/flags/de.svg?url";
import el from "../assets/flags/el.svg?url";
import en from "../assets/flags/en.svg?url";
import es from "../assets/flags/es.svg?url";
import fi from "../assets/flags/fi.svg?url";
import fr from "../assets/flags/fr.svg?url";
import he from "../assets/flags/he.svg?url";
import hi from "../assets/flags/hi.svg?url";
import hr from "../assets/flags/hr.svg?url";
import hu from "../assets/flags/hu.svg?url";
import it from "../assets/flags/it.svg?url";
import ja from "../assets/flags/ja.svg?url";
import ko from "../assets/flags/ko.svg?url";
import ms from "../assets/flags/ms.svg?url";
import nb from "../assets/flags/nb.svg?url";
import nl from "../assets/flags/nl.svg?url";
import pl from "../assets/flags/pl.svg?url";
import ptBR from "../assets/flags/pt-br.svg?url";
import ro from "../assets/flags/ro.svg?url";
import ru from "../assets/flags/ru.svg?url";
import sk from "../assets/flags/sk.svg?url";
import sv from "../assets/flags/sv.svg?url";
import th from "../assets/flags/th.svg?url";
import tr from "../assets/flags/tr.svg?url";
import uk from "../assets/flags/uk.svg?url";
import vi from "../assets/flags/vi.svg?url";
import zh from "../assets/flags/zh.svg?url";
import zhHant from "../assets/flags/zh-hant.svg?url";
import { useTranslate } from "../i18n";
import {
  filterLanguages,
  htmlLang,
  LANGUAGE_NAMES,
  type Language,
} from "../i18n/languages";
import { language } from "../lib/settings";
import { CheckIcon, CloseIcon, SearchIcon } from "./icons";

/** Language flags are from Circle Flags (https://hatscripts.github.io/circle-flags, MIT license). */
const FLAGS: Record<Language, string> = {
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

export const LANGUAGE_INFO: Record<
  Language,
  { name: string; englishName: string; flag: string }
> = Object.fromEntries(
  (Object.keys(FLAGS) as Language[]).map((code) => [
    code,
    { ...LANGUAGE_NAMES[code], flag: FLAGS[code] },
  ]),
) as Record<Language, { name: string; englishName: string; flag: string }>;

export function LanguagePanel({ onDone }: { onDone: () => void }) {
  const t = useTranslate();
  const chosen = language.use();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const matches = filterLanguages(query, chosen);

  const select = (code: Language) => {
    language.set(code);
    onDone();
  };

  return (
    <>
      <div className="language-search">
        <div className="search-field">
          <SearchIcon />
          <input
            ref={inputRef}
            type="search"
            data-vaul-no-drag
            value={query}
            placeholder={t("searchLanguages")}
            aria-label={t("searchLanguages")}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            onChange={({ target }) => {
              setQuery(target.value);
              target.closest(".drawer-body")?.scrollTo({ top: 0 });
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              } else if (
                event.key === "Enter" &&
                !event.nativeEvent.isComposing &&
                matches.length === 1 &&
                matches[0]
              ) {
                event.preventDefault();
                select(matches[0]);
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="search-clear"
              aria-label={t("clearSearch")}
              onClick={() => {
                setQuery("");
                inputRef.current?.focus({ preventScroll: true });
              }}
            >
              <CloseIcon />
            </button>
          )}
        </div>
      </div>
      {matches.length > 0 ? (
        <ul className="wallet-list">
          {matches.map((code) => {
            const { name, englishName, flag } = LANGUAGE_INFO[code];
            return (
              <li key={code}>
                <button
                  type="button"
                  className="wallet-row"
                  aria-pressed={code === chosen}
                  onClick={() => select(code)}
                >
                  <span className="wallet-icon">
                    <img src={flag} alt="" />
                  </span>
                  <span className="row-label" lang={htmlLang(code)}>
                    {name}
                    <small lang="en">{englishName}</small>
                  </span>
                  {code === chosen && <CheckIcon />}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="drawer-note">{t("noLanguages")}</p>
      )}
    </>
  );
}
