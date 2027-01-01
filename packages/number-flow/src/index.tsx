import {
  type CSSProperties,
  createContext,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  type TransitionEvent,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  computeNextWheelIndex,
  type DigitPart,
  type Format,
  type FormattedNumberParts,
  formatNumberParts,
  type NumberFlowValue,
  type NumberPart,
  type NumberPartType,
  resolveTrend,
  type SymbolPart,
  type Trend,
  WHEEL_HOME_OFFSET,
  WHEEL_RAIL_LENGTH,
} from "./format.js";

export type {
  DigitPart,
  Format,
  FormattedNumberParts,
  NumberFlowValue,
  NumberPart,
  NumberPartType,
  SymbolPart,
  Trend,
};
export { formatNumberParts };

export interface NumberFlowProps
  extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  value: NumberFlowValue;
  locales?: Intl.LocalesArgument;
  format?: Format;
  prefix?: string;
  suffix?: string;
  trend?: Trend;
  animated?: boolean;
  respectMotionPreference?: boolean;
  willChange?: boolean;
  className?: string;
  style?: CSSProperties;
  ref?: Ref<HTMLSpanElement>;
}

export interface NumberFlowGroupProps {
  children?: ReactNode;
}

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onStoreChange: () => void): () => void {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return () => {};
  }
  const media = window.matchMedia(REDUCED_MOTION_QUERY);
  if (typeof media.addEventListener !== "function") {
    return () => {};
  }
  media.addEventListener("change", onStoreChange);
  return () => media.removeEventListener("change", onStoreChange);
}

function getReducedMotionSnapshot(): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

function getReducedMotionServerSnapshot(): boolean {
  return false;
}

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    getReducedMotionServerSnapshot,
  );
}

/** Exact dyadic fraction (9/8 em) avoids float rounding drift and tall-glyph clipping. */
const SLOT_HEIGHT_EM = 1.125;
const TRANSITION_DURATION_MS = 400;
const TRANSITION_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const RAIL_TRANSITION = `transform ${TRANSITION_DURATION_MS}ms ${TRANSITION_EASING}`;

const RAIL_SLOTS: readonly number[] = Array.from(
  { length: WHEEL_RAIL_LENGTH },
  (_, slot) => slot,
);

const ROOT_STYLE: CSSProperties = {
  position: "relative",
  display: "inline-flex",
  alignItems: "baseline",
  fontVariantNumeric: "tabular-nums",
  whiteSpace: "nowrap",
};

const SR_ONLY_STYLE: CSSProperties = {
  position: "absolute",
  width: "1px",
  height: "1px",
  padding: 0,
  margin: "-1px",
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  border: 0,
};

const VISUAL_TRACK_STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "baseline",
  direction: "ltr",
  userSelect: "none",
};

const SYMBOL_STYLE: CSSProperties = {
  display: "inline-block",
  lineHeight: `${SLOT_HEIGHT_EM}em`,
  whiteSpace: "pre",
};

const DIGIT_SLOT_STYLE: CSSProperties = {
  display: "inline-flex",
  flexDirection: "column",
  height: `${SLOT_HEIGHT_EM}em`,
  lineHeight: `${SLOT_HEIGHT_EM}em`,
  overflow: "clip",
};

const DIGIT_CELL_STYLE: CSSProperties = {
  display: "block",
  textAlign: "center",
  height: `${SLOT_HEIGHT_EM}em`,
  lineHeight: `${SLOT_HEIGHT_EM}em`,
  flexShrink: 0,
};

interface GroupCoordinator {
  register: (listener: () => void) => () => void;
  notify: () => void;
}

const NumberFlowGroupContext = createContext<GroupCoordinator | null>(null);

/** Coordinates sibling `NumberFlow` transitions when a neighbor's formatted width changes. */
export function NumberFlowGroup({ children }: NumberFlowGroupProps) {
  const listenersRef = useRef<Set<() => void> | null>(null);
  const coordinator = useMemo<GroupCoordinator>(
    () => ({
      register(listener) {
        if (!listenersRef.current) {
          listenersRef.current = new Set();
        }
        const listeners = listenersRef.current;
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      notify() {
        const listeners = listenersRef.current;
        if (!listeners) return;
        for (const listener of listeners) {
          listener();
        }
      },
    }),
    [],
  );

  return (
    <NumberFlowGroupContext value={coordinator}>
      {children}
    </NumberFlowGroupContext>
  );
}

interface WheelState {
  digit: number;
  index: number;
  animated: boolean;
  pendingInitial: boolean;
}

interface DigitWheelProps {
  digit: number;
  initialDigit?: number;
  digits: readonly string[];
  direction: -1 | 0 | 1;
  partType: DigitPart["type"];
  willChange: boolean;
}

function DigitWheel({
  digit,
  initialDigit,
  digits,
  direction,
  partType,
  willChange,
}: DigitWheelProps) {
  const [wheel, setWheel] = useState<WheelState>(() => {
    const hasInitial = initialDigit !== undefined && initialDigit !== digit;
    const start = hasInitial ? initialDigit : digit;
    return {
      digit: start,
      index: WHEEL_HOME_OFFSET + start,
      animated: false,
      pendingInitial: hasInitial,
    };
  });

  if (!wheel.pendingInitial && wheel.digit !== digit) {
    setWheel({
      digit,
      index: computeNextWheelIndex(wheel.index, wheel.digit, digit, direction),
      animated: true,
      pendingInitial: false,
    });
  }

  useEffect(() => {
    if (!wheel.pendingInitial) return;
    const commit = () => {
      setWheel((prev) => ({
        digit,
        index: computeNextWheelIndex(prev.index, prev.digit, digit, direction),
        animated: true,
        pendingInitial: false,
      }));
    };
    if (typeof requestAnimationFrame !== "function") {
      commit();
      return;
    }
    const frame = requestAnimationFrame(commit);
    return () => cancelAnimationFrame(frame);
  }, [wheel.pendingInitial, digit, direction]);

  const recenterRail = useCallback(() => {
    setWheel((prev) => {
      const settled = WHEEL_HOME_OFFSET + prev.digit;
      if (prev.index === settled) return prev;
      return {
        digit: prev.digit,
        index: settled,
        animated: false,
        pendingInitial: false,
      };
    });
  }, []);

  // Fallback re-centering if `transitionend` is skipped (e.g. rapid edits or backgrounded tab),
  // keeping the rail centered in the home band so subsequent edits never hit rail bounds.
  useEffect(() => {
    if (wheel.pendingInitial || !wheel.animated) return;
    if (wheel.index === WHEEL_HOME_OFFSET + wheel.digit) return;
    const timer = setTimeout(recenterRail, TRANSITION_DURATION_MS + 50);
    return () => clearTimeout(timer);
  }, [
    wheel.pendingInitial,
    wheel.animated,
    wheel.index,
    wheel.digit,
    recenterRail,
  ]);

  const handleTransitionEnd = (event: TransitionEvent<HTMLSpanElement>) => {
    if (event.propertyName !== "transform") return;
    const home = WHEEL_HOME_OFFSET + wheel.digit;
    if (wheel.index !== home) recenterRail();
  };

  const railStyle: CSSProperties = {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    transform: `translate3d(0, ${-wheel.index * SLOT_HEIGHT_EM}em, 0)`,
    transition: wheel.animated ? RAIL_TRANSITION : "none",
    willChange: willChange ? "transform" : undefined,
  };

  return (
    <span data-part={partType} style={DIGIT_SLOT_STYLE}>
      <span style={railStyle} onTransitionEnd={handleTransitionEnd}>
        {RAIL_SLOTS.map((slot) => (
          <span key={slot} style={DIGIT_CELL_STYLE}>
            {digits[slot % 10] ?? ""}
          </span>
        ))}
      </span>
    </span>
  );
}

interface ValueTracker {
  current: NumberFlowValue;
  previous: NumberFlowValue;
  direction: -1 | 0 | 1;
  wasAnimated: boolean;
  fromStaticChange: boolean;
}

/**
 * Rolling numeric display backed by cached `Intl.NumberFormat`.
 * Renders exact clean text on SSR / reduced-motion / `animated={false}`, and rolls changed
 * digits vertically on the compositor after client mount.
 */
export function NumberFlow({
  value,
  locales,
  format,
  prefix,
  suffix,
  trend,
  animated = true,
  respectMotionPreference = true,
  willChange = false,
  className,
  style,
  ref,
  ...rest
}: NumberFlowProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const group = useContext(NumberFlowGroupContext);
  const [mounted, setMounted] = useState(false);

  const rootRef = useRef<HTMLSpanElement | null>(null);
  const lastLayoutRef = useRef<{
    parent: Element | null;
    left: number;
    top: number;
  } | null>(null);
  const flipAnimationRef = useRef<Animation | null>(null);

  const setRootRef = useCallback(
    (node: HTMLSpanElement | null) => {
      rootRef.current = node;
      if (typeof ref === "function") {
        return ref(node);
      }
      if (ref) {
        ref.current = node;
      }
      return undefined;
    },
    [ref],
  );

  useIsomorphicLayoutEffect(() => {
    setMounted(true);
  }, []);

  const shouldAnimate =
    mounted && animated && !(respectMotionPreference && prefersReducedMotion);

  const [tracker, setTracker] = useState<ValueTracker>(() => ({
    current: value,
    previous: value,
    direction: 0,
    wasAnimated: false,
    fromStaticChange: false,
  }));

  const valueChanged = !Object.is(tracker.current, value);
  if (valueChanged || tracker.wasAnimated !== shouldAnimate) {
    setTracker({
      current: value,
      previous: valueChanged ? tracker.current : tracker.previous,
      direction: valueChanged
        ? resolveTrend(trend, tracker.current, value)
        : tracker.direction,
      wasAnimated: shouldAnimate,
      fromStaticChange: valueChanged && !tracker.wasAnimated && shouldAnimate,
    });
  }

  const formatted = formatNumberParts(value, locales, format, prefix, suffix);

  let initialDigitsByKey: Map<string, number> | undefined;
  if (shouldAnimate && tracker.fromStaticChange) {
    const prevFormatted = formatNumberParts(
      tracker.previous,
      locales,
      format,
      prefix,
      suffix,
    );
    initialDigitsByKey = new Map();
    for (const part of prevFormatted.parts) {
      if (part.kind === "digit") {
        initialDigitsByKey.set(part.key, part.digit);
      }
    }
  }

  const syncGroupPosition = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;

    const prev = lastLayoutRef.current;
    const parent = el.offsetParent;
    const left = el.offsetLeft;
    const top = el.offsetTop;
    lastLayoutRef.current = { parent, left, top };

    if (
      !shouldAnimate ||
      !prev ||
      prev.parent !== parent ||
      Math.abs(top - prev.top) >= 2
    ) {
      return;
    }

    const dx = prev.left - left;
    if (
      Math.abs(dx) < 0.5 ||
      Math.abs(dx) >= 200 ||
      typeof el.animate !== "function"
    ) {
      return;
    }

    flipAnimationRef.current?.cancel();
    flipAnimationRef.current = el.animate(
      [
        { transform: `translate3d(${dx}px, 0, 0)` },
        { transform: "translate3d(0, 0, 0)" },
      ],
      {
        duration: TRANSITION_DURATION_MS,
        easing: TRANSITION_EASING,
      },
    );
  }, [shouldAnimate]);

  useIsomorphicLayoutEffect(() => {
    if (!group) return;
    return group.register(syncGroupPosition);
  }, [group, syncGroupPosition]);

  const lastNotifiedTextRef = useRef<string | undefined>(undefined);
  useIsomorphicLayoutEffect(() => {
    const el = rootRef.current;
    if (!group || !el) return;
    if (lastNotifiedTextRef.current === undefined) {
      lastLayoutRef.current = {
        parent: el.offsetParent,
        left: el.offsetLeft,
        top: el.offsetTop,
      };
      lastNotifiedTextRef.current = formatted.text;
      return;
    }
    if (lastNotifiedTextRef.current !== formatted.text) {
      lastNotifiedTextRef.current = formatted.text;
      group.notify();
    }
  }, [group, formatted.text]);

  useEffect(() => {
    return () => {
      flipAnimationRef.current?.cancel();
    };
  }, []);

  const rootStyle = style ? { ...ROOT_STYLE, ...style } : ROOT_STYLE;

  if (!shouldAnimate) {
    return (
      <span
        {...rest}
        ref={setRootRef}
        className={className}
        style={rootStyle}
        data-number-flow=""
      >
        {formatted.text}
      </span>
    );
  }

  return (
    <span
      {...rest}
      ref={setRootRef}
      className={className}
      style={rootStyle}
      data-number-flow=""
    >
      <span style={SR_ONLY_STYLE}>{formatted.text}</span>
      <span aria-hidden="true" style={VISUAL_TRACK_STYLE}>
        {formatted.parts.map((part) =>
          part.kind === "digit" ? (
            <DigitWheel
              key={part.key}
              digit={part.digit}
              initialDigit={
                initialDigitsByKey
                  ? (initialDigitsByKey.get(part.key) ?? 0)
                  : undefined
              }
              digits={formatted.digits}
              direction={tracker.direction}
              partType={part.type}
              willChange={willChange}
            />
          ) : (
            <span key={part.key} data-part={part.type} style={SYMBOL_STYLE}>
              {part.value}
            </span>
          ),
        )}
      </span>
    </span>
  );
}

export default NumberFlow;
