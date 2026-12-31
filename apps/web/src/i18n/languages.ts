export const LANGUAGES = ["en", "es", "zh", "ko", "fr"] as const;
export type Language = (typeof LANGUAGES)[number];
