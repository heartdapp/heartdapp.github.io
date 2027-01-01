import { Drawer } from "@heartdapp/drawer";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";
import { useTranslate } from "../i18n";
import { BackIcon } from "./icons";

/** Fallback unmount delay (exceeds the 400ms slide transition) if transitionend never fires. */
const DISMISS_FALLBACK_MS = 450;

/** One screen in the drawer. The others wait off to the side they came from. */
export function DrawerScreen({
  title,
  position,
  onBack,
  onGone,
  onHeight,
  children,
}: {
  title: ReactNode;
  position: "before" | "active" | "after";
  onBack?: () => void;
  /** Called once a screen that was left has finished sliding away. */
  onGone: () => void;
  onHeight: (height: number) => void;
  children: ReactNode;
}) {
  const t = useTranslate();
  const active = position === "active";
  const screen = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const lastPressed = useRef<HTMLElement>(null);
  const gone = useEffectEvent(onGone);

  // Guarantee dismissal unmounts even if transitionend is dropped (background tab, reduced motion, etc.).
  useEffect(() => {
    if (position !== "after") return;
    const timer = setTimeout(() => gone(), DISMISS_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [position]);

  // The drawer takes the active screen's height, including when its content changes.
  useLayoutEffect(() => {
    const element = screen.current;
    if (!active || !element) return;
    const measure = () => onHeight(element.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [active, onHeight]);

  // Focus moves along with the screen, and returns to the row that led away from it.
  useLayoutEffect(() => {
    if (!active) return;
    // The row is gone if what it led to was removed.
    const row = lastPressed.current?.isConnected && lastPressed.current;
    (row || back.current)?.focus({ preventScroll: true });
  }, [active]);

  return (
    <section
      ref={screen}
      className="drawer-screen"
      data-position={position}
      inert={!active}
      onClickCapture={({ target }) => {
        if (target instanceof Element) {
          lastPressed.current = target.closest("button");
        }
      }}
      onTransitionEnd={({ target, currentTarget }) => {
        if (position === "after" && target === currentTarget) gone();
      }}
      onTransitionCancel={({ target, currentTarget }) => {
        if (position === "after" && target === currentTarget) gone();
      }}
    >
      <div className="drawer-header">
        {onBack && (
          <button
            ref={back}
            type="button"
            className="drawer-button drawer-back"
            aria-label={t("back")}
            onClick={onBack}
          >
            <BackIcon />
          </button>
        )}
        {/* Only the active title may name the drawer. */}
        {active ? <Drawer.Title>{title}</Drawer.Title> : <h2>{title}</h2>}
      </div>
      <div className="drawer-body">{children}</div>
    </section>
  );
}
