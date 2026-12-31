import NumberFlow from "@number-flow/react";
import { useState } from "react";
import { useTranslate } from "../i18n";
import { slippage } from "../lib/settings";
import { decimalsIn, pressKey, SLIPPAGE_PRESETS } from "../lib/slippage";
import { DeleteIcon } from "./icons";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "delete"];

/** Presets, and a keypad so a phone's keyboard never covers the drawer. */
export function SlippagePanel() {
  const t = useTranslate();
  const saved = slippage.use();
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
            {preset}%
          </button>
        ))}
      </div>
      <output className="slippage-value">
        <NumberFlow
          value={Number(typed)}
          locales="en-US"
          format={{ minimumFractionDigits: decimalsIn(typed) }}
          suffix={typed.endsWith(".") ? ".%" : "%"}
        />
      </output>
      <div className="keypad">
        {KEYS.map((key) => (
          <button
            key={key}
            type="button"
            aria-label={key === "delete" ? t("deleteDigit") : undefined}
            onClick={() => change(pressKey(typed, key))}
          >
            {key === "delete" ? <DeleteIcon /> : key}
          </button>
        ))}
      </div>
    </>
  );
}
