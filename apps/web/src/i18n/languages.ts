export const LANGUAGES = [
  "en",
  "zh",
  "ja",
  "ko",
  "ar",
  "es",
  "fr",
  "ru",
  "it",
  "de",
  "pl",
  "nl",
  "sv",
  "el",
  "hi",
  "pt-BR",
  "vi",
  "tr",
  "th",
  "zh-Hant",
  "uk",
  "ms",
  "ro",
  "hu",
  "cs",
  "he",
  "da",
  "fi",
  "nb",
  "sk",
  "hr",
  "ca",
] as const;

export type Language = (typeof LANGUAGES)[number];

export const LANGUAGE_NAMES: Record<
  Language,
  { name: string; englishName: string }
> = {
  en: { name: "English", englishName: "English" },
  zh: { name: "简体中文", englishName: "Chinese (Simplified)" },
  ja: { name: "日本語", englishName: "Japanese" },
  ko: { name: "한국어", englishName: "Korean" },
  ar: { name: "العربية", englishName: "Arabic" },
  es: { name: "Español", englishName: "Spanish" },
  fr: { name: "Français", englishName: "French" },
  ru: { name: "Русский", englishName: "Russian" },
  it: { name: "Italiano", englishName: "Italian" },
  de: { name: "Deutsch", englishName: "German" },
  pl: { name: "Polski", englishName: "Polish" },
  nl: { name: "Nederlands", englishName: "Dutch" },
  sv: { name: "Svenska", englishName: "Swedish" },
  el: { name: "Ελληνικά", englishName: "Greek" },
  hi: { name: "हिन्दी", englishName: "Hindi" },
  "pt-BR": { name: "Português (Brasil)", englishName: "Portuguese (Brazil)" },
  vi: { name: "Tiếng Việt", englishName: "Vietnamese" },
  tr: { name: "Türkçe", englishName: "Turkish" },
  th: { name: "ไทย", englishName: "Thai" },
  "zh-Hant": { name: "繁體中文", englishName: "Chinese (Traditional)" },
  uk: { name: "Українська", englishName: "Ukrainian" },
  ms: { name: "Bahasa Melayu", englishName: "Malay" },
  ro: { name: "Română", englishName: "Romanian" },
  hu: { name: "Magyar", englishName: "Hungarian" },
  cs: { name: "Čeština", englishName: "Czech" },
  he: { name: "עברית", englishName: "Hebrew" },
  da: { name: "Dansk", englishName: "Danish" },
  fi: { name: "Suomi", englishName: "Finnish" },
  nb: { name: "Norsk bokmål", englishName: "Norwegian Bokmål" },
  sk: { name: "Slovenčina", englishName: "Slovak" },
  hr: { name: "Hrvatski", englishName: "Croatian" },
  ca: { name: "Català", englishName: "Catalan" },
};

const RTL_LANGUAGES: ReadonlySet<Language> = new Set(["ar", "he"]);

/** Whether a language is read from right to left. */
export const isRtl = (language: Language) => RTL_LANGUAGES.has(language);

/** The BCP 47 tag for HTML's `lang` attribute. */
export const htmlLang = (language: Language) =>
  language === "zh" ? "zh-Hans" : language;

const fold = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/ł/g, "l")
    .replace(/Ł/g, "l")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase();

const displayNamesCache = new Map<Language, Intl.DisplayNames | null>();

function displayNamesFor(language: Language) {
  if (displayNamesCache.has(language)) return displayNamesCache.get(language);
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([htmlLang(language)], { type: "language" });
  } catch {
    names = null;
  }
  displayNamesCache.set(language, names);
  return names;
}

/** Filters languages by native name, English name, localized name in the active language, or BCP 47 code. */
export function filterLanguages(
  query: string,
  current: Language = "en",
): readonly Language[] {
  const terms = fold(query).trim().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return LANGUAGES;
  const localized = displayNamesFor(current);
  return LANGUAGES.filter((code) => {
    const { name, englishName } = LANGUAGE_NAMES[code];
    const tag = htmlLang(code);
    const haystack = fold(
      [code, tag, name, englishName, localized?.of(tag) ?? ""].join(" "),
    );
    return terms.every((term) => haystack.includes(term));
  });
}
