import NumberFlow from "@number-flow/react";
import { Fragment, useLayoutEffect, useState } from "react";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { isRtl } from "../i18n/languages";
import {
  dayNumbers,
  numberLocale,
  type RollingKind,
  rollingParts,
} from "../lib/format";
import { language } from "../lib/settings";

const HOLE = "\0";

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
  const { prefix, ...parts } = rollingParts(value, as);
  return (
    <NumberFlow
      {...parts}
      locales={numberLocale(chosen)}
      prefix={before + prefix || undefined}
      suffix={after || undefined}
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
  const t = useTranslate();
  const rtl = isRtl(language.use());
  const hole = unit ? `${HOLE} ${unit}` : HOLE;
  const [start = "", end = ""] = (
    t(message, { ...values, [name]: hole }) + after
  ).split(HOLE);
  return wraps || rtl ? (
    <>
      {start}
      <RollingNumber value={value} as={as} />
      {end}
    </>
  ) : (
    <RollingNumber value={value} as={as} before={start} after={end} />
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
  const t = useTranslate();
  const chosen = language.use();
  const locale = numberLocale(chosen);
  const [start = "", end = ""] = t(message, { date: HOLE }).split(HOLE);
  const numbers = dayNumbers(chosen, day);
  if (isRtl(chosen)) {
    return (
      <>
        {start}
        {numbers.map(({ value, digits, before, after }, index) => (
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
        ))}
        {end}
      </>
    );
  }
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
