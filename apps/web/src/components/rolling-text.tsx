import NumberFlow from "@heartdapp/number-flow";
import { Fragment, useLayoutEffect, useState } from "react";
import { messages } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { isRtl } from "../i18n/languages";
import {
  dayNumbers,
  numberLocale,
  type RollingKind,
  rollingParts,
} from "../lib/format";
import { language } from "../lib/settings";

/**
 * Splits a localized template on `{name}` via regex (no sentinel character) and substitutes all other
 * `{placeholders}` from `values`. Preserves multiple occurrences of `{name}` and literal `\0` in `values`.
 */
export function splitPlaceholder(
  template: string,
  name: string,
  values: Record<string, string> = {},
): string[] {
  const segments: string[] = [""];
  let lastIndex = 0;
  for (const match of template.matchAll(/\{(\w+)\}/g)) {
    const index = match.index ?? 0;
    const placeholder = match[0];
    const key = match[1] ?? "";
    segments[segments.length - 1] += template.slice(lastIndex, index);
    if (key === name) {
      segments.push("");
    } else {
      segments[segments.length - 1] += values[key] ?? placeholder;
    }
    lastIndex = index + placeholder.length;
  }
  segments[segments.length - 1] += template.slice(lastIndex);
  return segments;
}

/** A number whose digits roll as it changes. The text around it slides along. */
export function RollingNumber({
  value,
  as,
  before = "",
  after = "",
}: {
  value: number;
  as: RollingKind;
  before?: string;
  after?: string;
}) {
  const chosen = language.use();
  const { prefix, suffix, ...parts } = rollingParts(value, as);
  return (
    <NumberFlow
      {...parts}
      locales={numberLocale(chosen)}
      prefix={before + prefix || undefined}
      suffix={suffix + after || undefined}
    />
  );
}

/** Counts up from nothing as it appears, and rolls on from there. */
export function CountUp({ value, as }: { value: number; as: RollingKind }) {
  const [counting, setCounting] = useState(false);
  // Before the first frame, so the zero is never on screen by itself.
  useLayoutEffect(() => setCounting(true), []);
  return <RollingNumber value={counting ? value : 0} as={as} />;
}

/** A message whose number rolls as it changes. The words around it slide along, wherever the language puts them. */
export function RollingText({
  message,
  name,
  value,
  values,
  as = "amount",
  unit,
  after = "",
  wraps,
}: {
  message: MessageKey;
  /** The {placeholder} that the number goes in. */
  name: string;
  value: number;
  /** What the other placeholders stand for. */
  values?: Record<string, string>;
  as?: RollingKind;
  /** The token's symbol. */
  unit?: string;
  /** What follows the message. */
  after?: string;
  /** Whether it can take more than a line. Then its words don't slide. */
  wraps?: boolean;
}) {
  const chosen = language.use();
  const rtl = isRtl(chosen);
  const segments = splitPlaceholder(messages[chosen][message], name, values);
  const unitSuffix = unit ? ` ${unit}` : "";
  if (segments.length === 1) return <>{(segments[0] ?? "") + after}</>;
  if (segments.length === 2 && !wraps && !rtl) {
    const [start = "", end = ""] = segments;
    return (
      <RollingNumber
        value={value}
        as={as}
        before={start}
        after={unitSuffix + end + after}
      />
    );
  }
  return (
    <>
      {segments.map((segment, index) => (
        // Segments stay in fixed template order.
        // biome-ignore lint/suspicious/noArrayIndexKey: template segment order is static
        <Fragment key={index}>
          {segment}
          {index < segments.length - 1 && (
            <>
              <RollingNumber value={value} as={as} />
              {unitSuffix}
            </>
          )}
        </Fragment>
      ))}
      {after}
    </>
  );
}

/** A message about a day, whose numbers roll as it changes. */
export function RollingDate({
  message,
  day,
}: {
  /** Has a {date}. */
  message: MessageKey;
  day: number;
}) {
  const chosen = language.use();
  const locale = numberLocale(chosen);
  const segments = splitPlaceholder(messages[chosen][message], "date");
  let numbers: ReturnType<typeof dayNumbers> = [];
  try {
    numbers = dayNumbers(chosen, day);
  } catch {
    numbers = [];
  }
  if (segments.length === 1) return <>{segments[0] ?? ""}</>;
  if (numbers.length === 0) {
    return (
      <>
        {segments.map((segment, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: template segment order is static
          <Fragment key={index}>
            {segment}
            {index < segments.length - 1 && "—"}
          </Fragment>
        ))}
      </>
    );
  }
  const renderDate = () =>
    numbers.map(({ value, digits, before, after }, index) => (
      // They stay in the same order.
      // biome-ignore lint/suspicious/noArrayIndexKey: which number it is, is all that tells them apart
      <Fragment key={index}>
        {before}
        <NumberFlow
          value={value}
          locales={locale}
          format={{ useGrouping: false, minimumIntegerDigits: digits }}
        />
        {after}
      </Fragment>
    ));
  if (isRtl(chosen) || segments.length > 2) {
    return (
      <>
        {segments.map((segment, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: template segment order is static
          <Fragment key={index}>
            {segment}
            {index < segments.length - 1 && renderDate()}
          </Fragment>
        ))}
      </>
    );
  }
  const [start = "", end = ""] = segments;
  return numbers.map(({ value, digits, before, after }, index) => {
    const isLast = index === numbers.length - 1;
    const text = isLast ? after + end : after;
    return (
      // They stay in the same order.
      // biome-ignore lint/suspicious/noArrayIndexKey: which number it is, is all that tells them apart
      <Fragment key={index}>
        <NumberFlow
          value={value}
          locales={locale}
          format={{ useGrouping: false, minimumIntegerDigits: digits }}
          prefix={(index === 0 ? start : "") + before || undefined}
          suffix={text.trimEnd() || undefined}
        />
        {/* Outside of it, so the line can wrap there. */}
        {!isLast && text !== text.trimEnd() && " "}
      </Fragment>
    );
  });
}
