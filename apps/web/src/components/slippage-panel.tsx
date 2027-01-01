import NumberFlow from "@heartdapp/number-flow";
import { useEffect, useState } from "react";
import { formatSlippage, numberLocale, percentAffixes } from "../lib/format";
import { language, slippage } from "../lib/settings";
import {
  decimalsIn,
  isSlippage,
  pressKey,
  SLIPPAGE_PRESETS,
} from "../lib/slippage";
import { Keypad } from "./keypad";

/** Resolves the edited slippage text, syncing immediately whenever external `saved` changes. */
export const resolveTypedSlippage = (
  draft: { base: string; typed: string },
  saved: string,
) => (draft.base === saved ? draft.typed : saved);

/** Validates an edited slippage string; omits `save` for incomplete trailing-dot or empty edits. */
export function commitSlippage(
  next: string,
  saved: string,
): { base: string; typed: string; save?: string } {
  if (next !== "" && !next.endsWith(".")) {
    const normalized = String(Number(next));
    if (isSlippage(normalized)) {
      return { base: normalized, typed: next, save: normalized };
    }
  }
  return { base: saved, typed: next };
}

/** Presets, and a keypad so a phone's keyboard never covers the drawer. */
export function SlippagePanel() {
  const saved = slippage.use();
  const chosen = language.use();
  const locale = numberLocale(chosen);
  const { before, after, decimal } = percentAffixes(chosen);
  // Differs from the saved value only while typing, as in "1." or "1.0".
  const [draft, setDraft] = useState({ base: saved, typed: saved });
  const typed = resolveTypedSlippage(draft, saved);

  useEffect(() => {
    setDraft((prev) =>
      prev.base === saved ? prev : { base: saved, typed: saved },
    );
  }, [saved]);

  const change = (next: string) => {
    const committed = commitSlippage(next, saved);
    setDraft({ base: committed.base, typed: committed.typed });
    if (committed.save !== undefined) slippage.set(committed.save);
  };

  return (
    <>
      <div className="presets">
        {SLIPPAGE_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            aria-pressed={preset === saved}
            onClick={() => change(preset)}
          >
            {formatSlippage(preset, chosen)}
          </button>
        ))}
      </div>
      <output className="slippage-value">
        <NumberFlow
          value={Number(typed)}
          locales={locale}
          format={{ minimumFractionDigits: decimalsIn(typed) }}
          prefix={before || undefined}
          suffix={(typed.endsWith(".") ? decimal : "") + after || undefined}
        />
      </output>
      <Keypad onKey={(key) => change(pressKey(typed, key))} />
    </>
  );
}
