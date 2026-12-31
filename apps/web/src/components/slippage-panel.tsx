import NumberFlow from "@number-flow/react";
import { useState } from "react";
import { formatSlippage, numberLocale, percentAffixes } from "../lib/format";
import { language, slippage } from "../lib/settings";
import { decimalsIn, pressKey, SLIPPAGE_PRESETS } from "../lib/slippage";
import { Keypad } from "./keypad";

/** Presets, and a keypad so a phone's keyboard never covers the drawer. */
export function SlippagePanel() {
  const saved = slippage.use();
  const chosen = language.use();
  const locale = numberLocale(chosen);
  const { before, after, decimal } = percentAffixes(chosen);
  // Differs from the saved value only while typing, as in "1." or "1.0".
  const [typed, setTyped] = useState(saved);
  const change = (next: string) => {
    setTyped(next);
    slippage.set(String(Number(next)));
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
