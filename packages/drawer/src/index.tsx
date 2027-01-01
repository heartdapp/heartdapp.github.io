import {
  type ComponentPropsWithoutRef,
  type CSSProperties,
  cloneElement,
  createContext,
  isValidElement,
  type AnimationEvent as ReactAnimationEvent,
  type ReactElement,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type TransitionEvent as ReactTransitionEvent,
  type Ref,
  type RefCallback,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  acquireScrollLock,
  CLOSE_DURATION_MS,
  computeDismissDuration,
  computeDragOffset,
  computeOverlayOpacity,
  computeVelocity,
  DRAG_SLOP_PX,
  DRAWER_EASE,
  type DragSample,
  type DrawerPhase,
  findScrollableAncestor,
  getFocusableElements,
  isDragBlockedByElement,
  OPEN_DURATION_MS,
  parseTranslateYFromTransform,
  REDUCED_MOTION_DURATION_MS,
  releaseScrollLock,
  SNAP_BACK_DURATION_MS,
  shouldDismissDrag,
  transitionDrawerPhase,
} from "./gesture.js";

export type {
  DismissDragParams,
  DragOffsetOptions,
  DragSample,
  DragTargetNodeLike,
  DrawerPhase,
  DrawerPhaseEvent,
  FocusableContainerLike,
  FocusableNodeLike,
  ScrollableNodeLike,
  ScrollLockManager,
  ScrollLockTarget,
} from "./gesture.js";
export {
  acquireScrollLock,
  CLOSE_DURATION_MS,
  computeDismissDuration,
  computeDragOffset,
  computeOverlayOpacity,
  computeVelocity,
  createScrollLockManager,
  DEFAULT_DISMISS_THRESHOLD,
  DEFAULT_VELOCITY_THRESHOLD,
  DRAG_SLOP_PX,
  DRAWER_EASE,
  FOCUSABLE_SELECTOR,
  findScrollableAncestor,
  getFocusableElements,
  getScrollLockCount,
  isDragBlockedByElement,
  OPEN_DURATION_MS,
  parseTranslateYFromTransform,
  REDUCED_MOTION_DURATION_MS,
  releaseScrollLock,
  SNAP_BACK_DURATION_MS,
  shouldDismissDrag,
  transitionDrawerPhase,
} from "./gesture.js";

const useIsomorphicLayoutEffect =
  typeof document !== "undefined" ? useLayoutEffect : useEffect;

const EXIT_FALLBACK_BUFFER_MS = 80;
const MAX_VELOCITY_SAMPLES = 8;

interface DrawerContextValue {
  open: boolean;
  phase: DrawerPhase;
  mounted: boolean;
  setOpen: (next: boolean) => void;
  advanceToOpen: () => void;
  finishClose: () => void;
  setExitHeld: (held: boolean) => void;
  dismissible: boolean;
  autoFocus: boolean;
  repositionInputs: boolean;
  reducedMotion: boolean;
  contentId: string;
  titleId: string;
  triggerRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  overlayRef: RefObject<HTMLDivElement | null>;
  closeDurationRef: RefObject<number>;
}

const DrawerContext = createContext<DrawerContextValue | null>(null);

function useDrawerContext(component: string): DrawerContextValue {
  const ctx = useContext(DrawerContext);
  if (!ctx) {
    throw new Error(`Drawer.${component} must be used within Drawer.Root`);
  }
  return ctx;
}

function mergeRefs<T>(
  ...refs: ReadonlyArray<Ref<T> | undefined>
): RefCallback<T> {
  return (node: T | null) => {
    const cleanups: Array<() => void> = [];
    for (const ref of refs) {
      if (!ref) continue;
      if (typeof ref === "function") {
        const cleanup = ref(node);
        if (typeof cleanup === "function") {
          cleanups.push(cleanup);
        }
      } else {
        ref.current = node;
      }
    }
    if (cleanups.length > 0) {
      return () => {
        for (const cleanup of cleanups) {
          cleanup();
        }
      };
    }
  };
}

function mergeClassNames(
  ...names: ReadonlyArray<string | undefined>
): string | undefined {
  const joined = names.filter(Boolean).join(" ");
  return joined || undefined;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useIsomorphicLayoutEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mql.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setReduced(event.matches);
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

interface SlotChildProps {
  className?: string;
  style?: CSSProperties;
  onClick?: (event: ReactMouseEvent<HTMLElement>) => void;
  ref?: Ref<HTMLElement>;
  [key: string]: unknown;
}

function cloneAsChildElement(
  children: ReactNode,
  slotProps: SlotChildProps,
  slotRefs: ReadonlyArray<Ref<HTMLElement> | undefined>,
): ReactElement | null {
  if (!isValidElement<SlotChildProps>(children)) {
    return null;
  }

  const childProps = children.props;
  const mergedProps: SlotChildProps = {
    ...slotProps,
    ...childProps,
    className: mergeClassNames(slotProps.className, childProps.className),
    style:
      slotProps.style || childProps.style
        ? { ...slotProps.style, ...childProps.style }
        : undefined,
    onClick: (event: ReactMouseEvent<HTMLElement>) => {
      childProps.onClick?.(event);
      slotProps.onClick?.(event);
    },
    ref: mergeRefs(...slotRefs, childProps.ref),
  };

  // Preserve drawer ARIA/data attributes even when child spreads defaults, unless explicitly set by child.
  for (const key of [
    "aria-haspopup",
    "aria-expanded",
    "aria-controls",
    "data-state",
  ] as const) {
    if (childProps[key] === undefined && slotProps[key] !== undefined) {
      mergedProps[key] = slotProps[key];
    }
  }

  return cloneElement(children, mergedProps);
}

export interface DrawerRootProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  autoFocus?: boolean;
  repositionInputs?: boolean;
  dismissible?: boolean;
  children?: ReactNode;
}

export function Root({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  autoFocus = false,
  repositionInputs = true,
  dismissible = true,
  children,
}: DrawerRootProps) {
  const isControlled = controlledOpen !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const open = isControlled ? controlledOpen : uncontrolledOpen;

  const [phase, setPhase] = useState<DrawerPhase>(() =>
    open ? "entering" : "closed",
  );
  const [exitHeld, setExitHeld] = useState(false);
  const [prevOpen, setPrevOpen] = useState(open);

  if (open !== prevOpen) {
    setPrevOpen(open);
    setExitHeld(false);
    setPhase((current) =>
      transitionDrawerPhase(current, open ? "open" : "close"),
    );
  }

  const reducedMotion = useReducedMotion();
  const baseId = useId();
  const contentId = `${baseId}-content`;
  const titleId = `${baseId}-title`;

  const triggerRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const closeDurationRef = useRef<number>(CLOSE_DURATION_MS);

  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  const setOpen = useCallback(
    (next: boolean) => {
      if (next) {
        closeDurationRef.current = CLOSE_DURATION_MS;
      }
      if (!isControlled) {
        setUncontrolledOpen(next);
      }
      onOpenChangeRef.current?.(next);
    },
    [isControlled],
  );

  const advanceToOpen = useCallback(() => {
    setPhase((current) => transitionDrawerPhase(current, "enterFrame"));
  }, []);

  const finishClose = useCallback(() => {
    closeDurationRef.current = CLOSE_DURATION_MS;
    setPhase((current) => transitionDrawerPhase(current, "exitComplete"));
  }, []);

  // Advance `"entering"` -> `"open"` on the next animation frame so the browser
  // commits the starting off-screen transform / zero opacity before transitioning.
  useIsomorphicLayoutEffect(() => {
    if (phase !== "entering") return;

    const contentEl = contentRef.current;
    // Under reduced motion with author CSS animations (e.g. drawer-fade-in),
    // avoid holding inline opacity: 0 on frame 0 so the CSS animation plays cleanly.
    if (
      reducedMotion &&
      contentEl &&
      typeof window !== "undefined" &&
      typeof window.getComputedStyle === "function" &&
      window.getComputedStyle(contentEl).animationName !== "none"
    ) {
      advanceToOpen();
      return;
    }

    if (typeof requestAnimationFrame !== "function") {
      advanceToOpen();
      return;
    }

    const frameId = requestAnimationFrame(() => {
      if (
        typeof window !== "undefined" &&
        typeof window.getComputedStyle === "function"
      ) {
        // Flush starting styles so enter transitions reliably start on this frame.
        if (contentRef.current) {
          void window.getComputedStyle(contentRef.current).transform;
        }
        if (overlayRef.current) {
          void window.getComputedStyle(overlayRef.current).opacity;
        }
      }
      advanceToOpen();
    });
    return () => cancelAnimationFrame(frameId);
  }, [phase, reducedMotion, advanceToOpen]);

  // Guaranteed unmount fallback if transitionend/animationend is dropped
  // (e.g. background tabs, reduced motion, or non-browser test environments).
  // Paused while the user is actively holding a mid-close drawer.
  useEffect(() => {
    if (phase !== "closing" || exitHeld) return;
    const duration = reducedMotion
      ? REDUCED_MOTION_DURATION_MS
      : closeDurationRef.current;
    const timer = setTimeout(finishClose, duration + EXIT_FALLBACK_BUFFER_MS);
    return () => clearTimeout(timer);
  }, [phase, exitHeld, reducedMotion, finishClose]);

  const contextValue = useMemo<DrawerContextValue>(
    () => ({
      open,
      phase,
      mounted: phase !== "closed",
      setOpen,
      advanceToOpen,
      finishClose,
      setExitHeld,
      dismissible,
      autoFocus,
      repositionInputs,
      reducedMotion,
      contentId,
      titleId,
      triggerRef,
      contentRef,
      overlayRef,
      closeDurationRef,
    }),
    [
      open,
      phase,
      setOpen,
      advanceToOpen,
      finishClose,
      dismissible,
      autoFocus,
      repositionInputs,
      reducedMotion,
      contentId,
      titleId,
    ],
  );

  return (
    <DrawerContext.Provider value={contextValue}>
      {children}
    </DrawerContext.Provider>
  );
}

export interface DrawerTriggerProps extends ComponentPropsWithoutRef<"button"> {
  asChild?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function Trigger({
  asChild = false,
  children,
  onClick,
  type = "button",
  ref,
  ...rest
}: DrawerTriggerProps) {
  const ctx = useDrawerContext("Trigger");

  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    onClick?.(event);
    if (!event.defaultPrevented) {
      ctx.setOpen(!ctx.open);
    }
  };

  const triggerAria = {
    "aria-haspopup": "dialog" as const,
    "aria-expanded": ctx.open,
    "aria-controls": ctx.contentId,
    "data-state": ctx.open ? ("open" as const) : ("closed" as const),
  };

  if (asChild) {
    return cloneAsChildElement(
      children,
      {
        ...rest,
        ...triggerAria,
        onClick: (event: ReactMouseEvent<HTMLElement>) => {
          onClick?.(event as ReactMouseEvent<HTMLButtonElement>);
          if (!event.defaultPrevented) {
            ctx.setOpen(!ctx.open);
          }
        },
      },
      [ref as Ref<HTMLElement> | undefined, ctx.triggerRef],
    );
  }

  return (
    <button
      {...rest}
      {...triggerAria}
      ref={mergeRefs(ref, ctx.triggerRef as Ref<HTMLButtonElement>)}
      type={type}
      onClick={handleClick}
    >
      {children}
    </button>
  );
}

export interface DrawerPortalProps {
  container?: Element | DocumentFragment | null;
  children?: ReactNode;
}

export function Portal({ container, children }: DrawerPortalProps) {
  const ctx = useDrawerContext("Portal");

  if (!ctx.mounted || typeof document === "undefined") {
    return null;
  }

  return createPortal(children, container ?? document.body);
}

export interface DrawerOverlayProps extends ComponentPropsWithoutRef<"div"> {
  ref?: Ref<HTMLDivElement>;
}

export function Overlay({ onClick, style, ref, ...rest }: DrawerOverlayProps) {
  const ctx = useDrawerContext("Overlay");

  if (!ctx.mounted) {
    return null;
  }

  const closeMs = ctx.reducedMotion
    ? REDUCED_MOTION_DURATION_MS
    : ctx.closeDurationRef.current;

  let opacity: number;
  let transition: string;

  if (ctx.phase === "entering") {
    opacity = 0;
    transition = "none";
  } else if (ctx.phase === "closing") {
    opacity = 0;
    transition = ctx.reducedMotion
      ? `opacity ${REDUCED_MOTION_DURATION_MS}ms ease`
      : `opacity ${closeMs}ms ${DRAWER_EASE}`;
  } else {
    opacity = 1;
    transition = ctx.reducedMotion
      ? `opacity ${REDUCED_MOTION_DURATION_MS}ms ease`
      : `opacity ${OPEN_DURATION_MS}ms ${DRAWER_EASE}`;
  }

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    onClick?.(event);
    if (!event.defaultPrevented && ctx.dismissible) {
      ctx.setOpen(false);
    }
  };

  return (
    <div
      {...rest}
      ref={mergeRefs(ref, ctx.overlayRef)}
      data-vaul-overlay=""
      data-drawer-overlay=""
      data-state={ctx.open ? "open" : "closed"}
      aria-hidden="true"
      onClick={handleClick}
      style={{
        opacity,
        transition,
        pointerEvents: ctx.phase === "closing" ? "none" : undefined,
        ...style,
      }}
    />
  );
}

interface ActiveDragState {
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  dragOriginY: number;
  baseOffset: number;
  currentOffset: number;
  engaged: boolean;
  rejected: boolean;
  fromHandle: boolean;
  caughtClosing: boolean;
  previousUserSelect: string;
  scrollable: HTMLElement | null;
  samples: DragSample[];
}

export interface DrawerContentProps extends ComponentPropsWithoutRef<"div"> {
  onCloseAutoFocus?: (event: Event) => void;
  ref?: Ref<HTMLDivElement>;
}

export function Content({
  id,
  tabIndex = -1,
  style,
  children,
  onCloseAutoFocus,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onClickCapture,
  onTransitionEnd,
  onAnimationEnd,
  "aria-modal": ariaModal = true,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  ref,
  ...rest
}: DrawerContentProps) {
  const ctx = useDrawerContext("Content");

  const dragRef = useRef<ActiveDragState | null>(null);
  const suppressNextClickRef = useRef(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const openRef = useRef(ctx.open);
  openRef.current = ctx.open;

  const onCloseAutoFocusRef = useRef(onCloseAutoFocus);
  onCloseAutoFocusRef.current = onCloseAutoFocus;

  // Lock body scroll while the drawer is open and always release on close/unmount.
  useEffect(() => {
    if (!ctx.open || typeof document === "undefined") return;
    const scrollbarWidth =
      typeof window !== "undefined"
        ? Math.max(0, window.innerWidth - document.documentElement.clientWidth)
        : 0;
    acquireScrollLock(document.body, scrollbarWidth);
    return () => {
      releaseScrollLock(document.body);
    };
  }, [ctx.open]);

  // Capture trigger/previous focus and move focus into the drawer on open;
  // restore focus (or fire onCloseAutoFocus) when transitioning open -> closed.
  useIsomorphicLayoutEffect(() => {
    if (typeof document === "undefined") return;
    const contentEl = ctx.contentRef.current;

    if (ctx.open) {
      if (!wasOpenRef.current) {
        wasOpenRef.current = true;
        const active = document.activeElement;
        previousFocusRef.current =
          active instanceof HTMLElement ? active : null;

        if (contentEl && !contentEl.contains(active)) {
          const explicitAutoFocus = contentEl.querySelector<HTMLElement>(
            "[autofocus]:not([disabled])",
          );
          if (explicitAutoFocus) {
            explicitAutoFocus.focus({ preventScroll: true });
          } else if (ctx.autoFocus) {
            const firstFocusable = getFocusableElements(contentEl)[0];
            (firstFocusable ?? contentEl).focus({ preventScroll: true });
          } else {
            contentEl.focus({ preventScroll: true });
          }
        }
      }
      return;
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      const closeEvent = new Event("drawer.closeAutoFocus", {
        cancelable: true,
      });
      onCloseAutoFocusRef.current?.(closeEvent);
      if (!closeEvent.defaultPrevented) {
        const trigger = ctx.triggerRef.current;
        const previous = previousFocusRef.current;
        const target =
          (trigger?.isConnected ? trigger : null) ??
          (previous?.isConnected ? previous : null);
        target?.focus({ preventScroll: true });
      }
    }
  }, [ctx.open, ctx.autoFocus, ctx.contentRef, ctx.triggerRef]);

  // Keyboard handling: Escape to dismiss, Tab / Shift+Tab focus trapping.
  useEffect(() => {
    if (!ctx.open || typeof document === "undefined") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (ctx.dismissible && !event.defaultPrevented) {
          event.preventDefault();
          ctx.setOpen(false);
        }
        return;
      }

      if (event.key !== "Tab") return;
      const contentEl = ctx.contentRef.current;
      if (!contentEl) return;

      const focusables = getFocusableElements(contentEl);
      if (focusables.length === 0) {
        event.preventDefault();
        contentEl.focus({ preventScroll: true });
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) return;

      const active = document.activeElement;
      if (!contentEl.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({ preventScroll: true });
      } else if (event.shiftKey) {
        if (active === first || active === contentEl) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        }
      } else if (active === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [ctx.open, ctx.dismissible, ctx.setOpen, ctx.contentRef]);

  // Under reduced motion on exit, if author CSS (like drawer-fade-out) is not animating
  // opacity, trigger inline opacity transition to 0 for standalone usage.
  useIsomorphicLayoutEffect(() => {
    if (!ctx.reducedMotion || ctx.phase !== "closing") return;
    const contentEl = ctx.contentRef.current;
    if (!contentEl) return;

    const animName =
      typeof window !== "undefined" &&
      typeof window.getComputedStyle === "function"
        ? window.getComputedStyle(contentEl).animationName
        : "none";

    if (animName === "none" || animName === "") {
      contentEl.style.transition = `opacity ${REDUCED_MOTION_DURATION_MS}ms ease`;
      contentEl.style.opacity = "0";
    }
  }, [ctx.reducedMotion, ctx.phase, ctx.contentRef]);

  // Preserve active drag transform across incidental parent re-renders.
  useIsomorphicLayoutEffect(() => {
    const drag = dragRef.current;
    const contentEl = ctx.contentRef.current;
    if (!drag?.engaged || !contentEl) return;
    contentEl.style.transition = "none";
    contentEl.style.transform = `translate3d(0, ${drag.currentOffset}px, 0)`;
  });

  // Non-passive touchmove guard while a touch drag gesture is active, preventing
  // mobile Safari/Chrome pull-to-refresh from hijacking drawer dismissal without
  // slowing down normal scrolling when no drag is underway.
  const detachTouchGuardRef = useRef<(() => void) | null>(null);

  const detachTouchGuard = useCallback(() => {
    detachTouchGuardRef.current?.();
    detachTouchGuardRef.current = null;
  }, []);

  useEffect(() => detachTouchGuard, [detachTouchGuard]);

  const applyDragVisuals = useCallback(
    (offset: number) => {
      const contentEl = ctx.contentRef.current;
      if (!contentEl) return;
      const height = contentEl.getBoundingClientRect().height;
      contentEl.style.transition = "none";
      contentEl.style.transform = `translate3d(0, ${offset}px, 0)`;

      const overlayEl = ctx.overlayRef.current;
      if (overlayEl) {
        overlayEl.style.transition = "none";
        overlayEl.style.opacity = String(computeOverlayOpacity(offset, height));
      }
    },
    [ctx.contentRef, ctx.overlayRef],
  );

  const snapBackVisuals = useCallback(() => {
    const contentEl = ctx.contentRef.current;
    const overlayEl = ctx.overlayRef.current;
    const duration = ctx.reducedMotion
      ? REDUCED_MOTION_DURATION_MS
      : SNAP_BACK_DURATION_MS;

    if (contentEl) {
      contentEl.style.transition = ctx.reducedMotion
        ? `transform ${duration}ms ease`
        : `transform ${duration}ms ${DRAWER_EASE}`;
      contentEl.style.transform = "translate3d(0, 0, 0)";
    }
    if (overlayEl) {
      overlayEl.style.transition = ctx.reducedMotion
        ? `opacity ${duration}ms ease`
        : `opacity ${duration}ms ${DRAWER_EASE}`;
      overlayEl.style.opacity = "1";
    }
  }, [ctx.contentRef, ctx.overlayRef, ctx.reducedMotion]);

  const applyExitVisuals = useCallback(
    (durationMs: number) => {
      const contentEl = ctx.contentRef.current;
      const overlayEl = ctx.overlayRef.current;

      if (contentEl) {
        if (ctx.reducedMotion) {
          contentEl.style.transition = `opacity ${REDUCED_MOTION_DURATION_MS}ms ease`;
          contentEl.style.opacity = "0";
        } else {
          contentEl.style.transition = `transform ${durationMs}ms ${DRAWER_EASE}`;
          contentEl.style.transform =
            "translate3d(0, var(--initial-transform, 100%), 0)";
        }
      }
      if (overlayEl) {
        overlayEl.style.transition = ctx.reducedMotion
          ? `opacity ${REDUCED_MOTION_DURATION_MS}ms ease`
          : `opacity ${durationMs}ms ${DRAWER_EASE}`;
        overlayEl.style.opacity = "0";
      }
    },
    [ctx.contentRef, ctx.overlayRef, ctx.reducedMotion],
  );

  const finishDragGesture = useCallback(
    (cancelled: boolean, pointerId: number) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== pointerId) return;
      dragRef.current = null;
      detachTouchGuard();

      const contentEl = ctx.contentRef.current;
      if (contentEl) {
        if (drag.engaged) {
          contentEl.style.userSelect = drag.previousUserSelect;
        }
        try {
          if (contentEl.hasPointerCapture?.(pointerId)) {
            contentEl.releasePointerCapture(pointerId);
          }
        } catch {
          // Pointer capture may already have been released by the browser.
        }
      }

      if (!drag.engaged) {
        if (drag.caughtClosing) {
          ctx.setExitHeld(false);
        }
        return;
      }

      // Suppress synthetic click emitted immediately after a drag release.
      suppressNextClickRef.current = true;
      setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 0);

      const height = contentEl?.getBoundingClientRect().height ?? 0;
      const velocity = cancelled
        ? 0
        : computeVelocity(drag.samples, performance.now());

      const shouldDismiss =
        !cancelled &&
        shouldDismissDrag({
          offset: drag.currentOffset,
          velocity,
          height,
        });

      if (shouldDismiss || (drag.caughtClosing && cancelled)) {
        const duration = ctx.reducedMotion
          ? REDUCED_MOTION_DURATION_MS
          : computeDismissDuration(drag.currentOffset, velocity, height);
        ctx.closeDurationRef.current = duration;

        if (drag.caughtClosing) {
          // `open` is already false, so drive the remaining exit transition directly
          // and resume the exit fallback timer.
          applyExitVisuals(duration);
          ctx.setExitHeld(false);
          return;
        }

        ctx.setOpen(false);
        // If the controlled parent declines closing, smoothly snap back on the next frame.
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => {
            if (openRef.current && !dragRef.current) {
              snapBackVisuals();
            }
          });
        }
        return;
      }

      if (drag.caughtClosing) {
        ctx.setExitHeld(false);
        ctx.setOpen(true);
      }
      snapBackVisuals();
    },
    [applyExitVisuals, ctx, detachTouchGuard, snapBackVisuals],
  );

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    onPointerDown?.(event);
    if (event.defaultPrevented || !ctx.dismissible) return;
    if (event.button !== 0 || dragRef.current) return;

    const contentEl = ctx.contentRef.current;
    if (!contentEl) return;

    const target = event.target instanceof HTMLElement ? event.target : null;
    if (!target) return;

    const fromHandle = Boolean(
      target.closest("[data-vaul-handle], [data-drawer-handle]"),
    );

    if (!fromHandle) {
      if (isDragBlockedByElement(target, contentEl)) return;
      const selection =
        typeof window !== "undefined" ? window.getSelection?.() : null;
      if (
        selection &&
        !selection.isCollapsed &&
        selection.anchorNode &&
        contentEl.contains(selection.anchorNode)
      ) {
        return;
      }
    }

    const scrollable = fromHandle
      ? null
      : findScrollableAncestor(target, contentEl);

    if (scrollable && scrollable.scrollTop > 0) return;

    const caughtClosing = ctx.phase === "closing";
    const baseOffset =
      caughtClosing &&
      typeof window !== "undefined" &&
      typeof window.getComputedStyle === "function"
        ? Math.max(
            0,
            parseTranslateYFromTransform(
              window.getComputedStyle(contentEl).transform,
            ),
          )
        : 0;

    const engaged = fromHandle || caughtClosing;
    const now = performance.now();
    const previousUserSelect = contentEl.style.userSelect;

    dragRef.current = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      dragOriginY: event.clientY,
      baseOffset,
      currentOffset: baseOffset,
      engaged,
      rejected: false,
      fromHandle,
      caughtClosing,
      previousUserSelect,
      scrollable,
      samples: [{ y: baseOffset, time: now }],
    };

    if (caughtClosing) {
      ctx.setExitHeld(true);
    }

    if (engaged) {
      contentEl.style.userSelect = "none";
      applyDragVisuals(baseOffset);
      try {
        contentEl.setPointerCapture?.(event.pointerId);
      } catch {
        // Synthetic or detached pointer events may not support capture.
      }
    }

    if (event.pointerType === "touch") {
      const onTouchMove = (touchEvent: TouchEvent) => {
        const activeDrag = dragRef.current;
        if (!activeDrag || activeDrag.rejected) return;
        const touch = touchEvent.touches[0];
        if (!touch) return;
        const dy = touch.clientY - activeDrag.startY;
        const pullDownAtTop =
          (!activeDrag.scrollable || activeDrag.scrollable.scrollTop <= 0) &&
          dy > 0;
        if (activeDrag.engaged || activeDrag.fromHandle || pullDownAtTop) {
          if (touchEvent.cancelable) {
            touchEvent.preventDefault();
          }
        }
      };
      contentEl.addEventListener("touchmove", onTouchMove, { passive: false });
      detachTouchGuardRef.current = () => {
        contentEl.removeEventListener("touchmove", onTouchMove);
      };
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    onPointerMove?.(event);
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || drag.rejected) return;

    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;

    if (!drag.engaged) {
      if (Math.hypot(dx, dy) < DRAG_SLOP_PX) return;

      // Reject horizontal swipes or upward scrolling inside a scrollable body.
      if (Math.abs(dx) > Math.abs(dy)) {
        drag.rejected = true;
        detachTouchGuard();
        return;
      }

      if (drag.scrollable && (drag.scrollable.scrollTop > 0 || dy < 0)) {
        drag.rejected = true;
        detachTouchGuard();
        return;
      }

      drag.engaged = true;
      drag.dragOriginY = event.clientY;
      if (ctx.contentRef.current) {
        drag.previousUserSelect = ctx.contentRef.current.style.userSelect;
        ctx.contentRef.current.style.userSelect = "none";
      }
      try {
        ctx.contentRef.current?.setPointerCapture?.(event.pointerId);
      } catch {
        // Ignore when capture is unavailable.
      }
    }

    const rawDelta = drag.baseOffset + (event.clientY - drag.dragOriginY);
    const offset = computeDragOffset(rawDelta);
    drag.currentOffset = offset;

    const now = performance.now();
    drag.samples.push({ y: offset, time: now });
    if (drag.samples.length > MAX_VELOCITY_SAMPLES) {
      drag.samples.shift();
    }

    applyDragVisuals(offset);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    onPointerUp?.(event);
    finishDragGesture(false, event.pointerId);
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    onPointerCancel?.(event);
    finishDragGesture(true, event.pointerId);
  };

  const handleClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    onClickCapture?.(event);
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const handleTransitionEnd = (event: ReactTransitionEvent<HTMLDivElement>) => {
    onTransitionEnd?.(event);
    if (event.target !== event.currentTarget) return;
    if (ctx.phase !== "closing") return;
    if (
      event.propertyName === "transform" ||
      event.propertyName === "opacity"
    ) {
      ctx.finishClose();
    }
  };

  const handleAnimationEnd = (event: ReactAnimationEvent<HTMLDivElement>) => {
    onAnimationEnd?.(event);
    if (event.target !== event.currentTarget) return;
    if (ctx.phase !== "closing") return;
    ctx.finishClose();
  };

  if (!ctx.mounted) {
    return null;
  }

  const closeMs = ctx.reducedMotion
    ? REDUCED_MOTION_DURATION_MS
    : ctx.closeDurationRef.current;

  let motionStyle: CSSProperties;
  if (ctx.reducedMotion) {
    if (ctx.phase === "entering") {
      motionStyle = {
        transform: "translate3d(0, 0, 0)",
        opacity: 0,
        transition: "none",
      };
    } else if (ctx.phase === "closing") {
      motionStyle = {
        transform: "translate3d(0, 0, 0)",
        transition: `opacity ${REDUCED_MOTION_DURATION_MS}ms ease`,
      };
    } else {
      motionStyle = {
        transform: "translate3d(0, 0, 0)",
        opacity: 1,
        transition: `opacity ${REDUCED_MOTION_DURATION_MS}ms ease`,
      };
    }
  } else if (ctx.phase === "entering") {
    motionStyle = {
      transform: "translate3d(0, var(--initial-transform, 100%), 0)",
      transition: "none",
    };
  } else if (ctx.phase === "closing") {
    motionStyle = {
      transform: "translate3d(0, var(--initial-transform, 100%), 0)",
      transition: `transform ${closeMs}ms ${DRAWER_EASE}`,
    };
  } else {
    motionStyle = {
      transform: "translate3d(0, 0, 0)",
      transition: `transform ${OPEN_DURATION_MS}ms ${DRAWER_EASE}`,
    };
  }

  return (
    <div
      role="dialog"
      {...rest}
      ref={mergeRefs(ref, ctx.contentRef)}
      id={id ?? ctx.contentId}
      aria-modal={ariaModal}
      aria-labelledby={ariaLabelledBy ?? ctx.titleId}
      aria-describedby={ariaDescribedBy}
      tabIndex={tabIndex}
      data-vaul-drawer=""
      data-drawer-content=""
      data-vaul-drawer-direction="bottom"
      data-state={ctx.open ? "open" : "closed"}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onClickCapture={handleClickCapture}
      onTransitionEnd={handleTransitionEnd}
      onAnimationEnd={handleAnimationEnd}
      style={{
        ...motionStyle,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export interface DrawerHandleProps extends ComponentPropsWithoutRef<"div"> {
  ref?: Ref<HTMLDivElement>;
}

const HANDLE_STYLE: CSSProperties = {
  display: "block",
  position: "relative",
  width: "var(--drawer-handle-width, 3rem)",
  height: "var(--handle, 0.375rem)",
  marginLeft: "auto",
  marginRight: "auto",
  borderRadius: "9999px",
  background: "var(--handle-color, rgba(128, 128, 128, 0.35))",
  flexShrink: 0,
  touchAction: "none",
  cursor: "grab",
};

const HANDLE_HITAREA_STYLE: CSSProperties = {
  position: "absolute",
  left: "50%",
  top: "50%",
  transform: "translate(-50%, -50%)",
  width: "max(100%, 44px)",
  height: "max(100%, 44px)",
  touchAction: "none",
};

export function Handle({ style, children, ref, ...rest }: DrawerHandleProps) {
  return (
    <div
      {...rest}
      ref={ref}
      data-vaul-handle=""
      data-drawer-handle=""
      aria-hidden="true"
      style={{ ...HANDLE_STYLE, ...style }}
    >
      <span
        data-vaul-handle-hitarea=""
        aria-hidden="true"
        style={HANDLE_HITAREA_STYLE}
      />
      {children}
    </div>
  );
}

export interface DrawerTitleProps extends ComponentPropsWithoutRef<"h2"> {
  ref?: Ref<HTMLHeadingElement>;
}

export function Title({ id, children, ref, ...rest }: DrawerTitleProps) {
  const ctx = useDrawerContext("Title");

  return (
    <h2 {...rest} ref={ref} id={id ?? ctx.titleId}>
      {children}
    </h2>
  );
}

export interface DrawerCloseProps extends ComponentPropsWithoutRef<"button"> {
  asChild?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function Close({
  asChild = false,
  children,
  onClick,
  type = "button",
  ref,
  ...rest
}: DrawerCloseProps) {
  const ctx = useDrawerContext("Close");

  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    onClick?.(event);
    if (!event.defaultPrevented) {
      ctx.setOpen(false);
    }
  };

  if (asChild) {
    return cloneAsChildElement(
      children,
      {
        ...rest,
        onClick: (event: ReactMouseEvent<HTMLElement>) => {
          onClick?.(event as ReactMouseEvent<HTMLButtonElement>);
          if (!event.defaultPrevented) {
            ctx.setOpen(false);
          }
        },
      },
      [ref as Ref<HTMLElement> | undefined],
    );
  }

  return (
    <button {...rest} ref={ref} type={type} onClick={handleClick}>
      {children}
    </button>
  );
}

export const Drawer = {
  Root,
  Trigger,
  Portal,
  Overlay,
  Content,
  Handle,
  Title,
  Close,
} as const;
