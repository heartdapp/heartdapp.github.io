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

  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => setCopies((count) => count + 1),
      () => {}, // The browser refused, so nothing says "Copied".
    );

  return [copies > 0, copy] as const;
}
