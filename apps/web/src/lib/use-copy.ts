import { useEffect, useState } from "react";

const SHOWN_MS = 1_500;

/** Copies text, and reports true for a moment afterwards. */
export function useCopy() {
  const [copies, setCopies] = useState(0);

  useEffect(() => {
    if (!copies) return;
    const timer = setTimeout(() => setCopies(0), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [copies]);

  const copy = async (text: string) => {
    try {
      const clipboard =
        typeof navigator === "undefined" ? undefined : navigator.clipboard;
      if (!clipboard?.writeText) return;
      await clipboard.writeText(text);
      setCopies((count) => count + 1);
    } catch {
      // The browser refused or clipboard is unavailable, so nothing says "Copied".
    }
  };

  return [copies > 0, copy] as const;
}
