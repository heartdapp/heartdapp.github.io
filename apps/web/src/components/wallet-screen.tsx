import { type ReactNode, useLayoutEffect, useRef } from "react";
import { Drawer } from "vaul";

/** One screen in the drawer. An inactive screen waits off to its side. */
export function WalletScreen({
  title,
  active = true,
  side = "left",
  onBack,
  onHidden,
  onHeight,
  children,
}: {
  title: string;
  active?: boolean;
  side?: "left" | "right";
  onBack?: () => void;
  /** Called once an inactive screen has finished sliding away. */
  onHidden?: () => void;
  onHeight: (height: number) => void;
  children: ReactNode;
}) {
  const screen = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);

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

  // The row that led here is now out of reach, so move focus along with the screen.
  useLayoutEffect(() => {
    if (active) back.current?.focus({ preventScroll: true });
  }, [active]);

  return (
    <section
      ref={screen}
      className="wallet-screen"
      data-side={side}
      data-active={active || undefined}
      inert={!active}
      onTransitionEnd={(event) => {
        if (!active && event.target === event.currentTarget) onHidden?.();
      }}
    >
      <div className="wallet-screen-header">
        {onBack && (
          <button
            ref={back}
            type="button"
            className="wallet-drawer-button"
            aria-label="Back"
            onClick={onBack}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M10 3 5 8l5 5" />
            </svg>
          </button>
        )}
        {/* Only the active title may name the drawer. */}
        {active ? <Drawer.Title>{title}</Drawer.Title> : <h2>{title}</h2>}
      </div>
      {children}
    </section>
  );
}
