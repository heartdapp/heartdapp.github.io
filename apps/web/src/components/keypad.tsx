import { useTranslate } from "../i18n";
import { DeleteIcon } from "./icons";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "delete"];

/** Number keys, so a phone's keyboard never covers the drawer. */
export function Keypad({
  className = "",
  disabled,
  onKey,
}: {
  className?: string;
  disabled?: boolean;
  /** Gets a digit, "." or "delete". */
  onKey: (key: string) => void;
}) {
  const t = useTranslate();
  return (
    <div className={`keypad ${className}`}>
      {KEYS.map((key) => (
        <button
          key={key}
          type="button"
          disabled={disabled}
          aria-label={key === "delete" ? t("deleteDigit") : undefined}
          onClick={() => onKey(key)}
        >
          {key === "delete" ? <DeleteIcon /> : key}
        </button>
      ))}
    </div>
  );
}
