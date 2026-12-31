import china from "../assets/flags/cn.svg?url";
import spain from "../assets/flags/es.svg?url";
import france from "../assets/flags/fr.svg?url";
import korea from "../assets/flags/kr.svg?url";
import unitedStates from "../assets/flags/us.svg?url";
import { LANGUAGES, type Language } from "../i18n/languages";
import { language } from "../lib/settings";
import { CheckIcon } from "./icons";

/** Flags are from flag-icons (https://flagicons.lipis.dev, MIT license), apart from Spain's. */
export const LANGUAGE_INFO: Record<
  Language,
  { name: string; englishName: string; flag: string }
> = {
  en: { name: "English", englishName: "English", flag: unitedStates },
  es: { name: "Español", englishName: "Spanish", flag: spain },
  zh: { name: "中文", englishName: "Chinese", flag: china },
  ko: { name: "한국어", englishName: "Korean", flag: korea },
  fr: { name: "Français", englishName: "French", flag: france },
};

export function LanguagePanel({ onDone }: { onDone: () => void }) {
  const chosen = language.use();

  return (
    <ul className="wallet-list">
      {LANGUAGES.map((code) => {
        const { name, englishName, flag } = LANGUAGE_INFO[code];
        return (
          <li key={code}>
            <button
              type="button"
              className="wallet-row"
              aria-pressed={code === chosen}
              onClick={() => {
                language.set(code);
                onDone();
              }}
            >
              <span className="wallet-icon">
                <img src={flag} alt="" />
              </span>
              <span className="row-label" lang={code}>
                {name}
                <small lang="en">{englishName}</small>
              </span>
              {code === chosen && <CheckIcon />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
