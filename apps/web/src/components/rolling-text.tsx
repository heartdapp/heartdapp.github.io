import NumberFlow from "@number-flow/react";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";

const HOLE = "\0";

/** A message whose number rolls as it changes. The words around it slide along, wherever the language puts them. */
export function RollingText({
  message,
  name,
  value,
  values,
}: {
  message: MessageKey;
  /** The {placeholder} that the number goes in. */
  name: string;
  value: number;
  /** What the other placeholders stand for. */
  values?: Record<string, string>;
}) {
  const t = useTranslate();
  const [before, after] = t(message, { ...values, [name]: HOLE }).split(HOLE);
  return (
    <NumberFlow
      value={value}
      locales="en-US"
      prefix={before || undefined}
      suffix={after || undefined}
    />
  );
}
