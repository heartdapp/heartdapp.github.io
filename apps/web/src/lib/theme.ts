import { setting } from "./settings";

const STORAGE_KEY = "heartdapp.theme";

export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

const isTheme = (value: string): value is Theme =>
  (THEMES as readonly string[]).includes(value);

/**
 * Runs in the page's head, so a saved theme applies before anything is drawn. The content security
 * policy in astro.config.ts allows exactly this text.
 */
export const THEME_SCRIPT = `try{const t=localStorage.getItem("${STORAGE_KEY}");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch{}`;

const themeSetting = setting<Theme>("theme", "system", isTheme);

function applyTheme(theme: Theme): void {
  if (typeof document === "undefined") return;
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

if (typeof window !== "undefined") {
  themeSetting.subscribe(() => applyTheme(themeSetting.get()));
}

export function currentTheme(): Theme {
  const saved = themeSetting.get();
  if (saved !== "system") return saved;
  if (typeof document !== "undefined") {
    const { theme } = document.documentElement.dataset;
    if (theme === "light" || theme === "dark") return theme;
  }
  return "system";
}

export function setTheme(theme: Theme): void {
  if (!isTheme(theme)) return;
  applyTheme(theme);
  themeSetting.set(theme);
}

export const subscribeTheme = themeSetting.subscribe;

/** Reactive theme value synced across components and browser tabs. */
export const useTheme = (): Theme => themeSetting.use();
