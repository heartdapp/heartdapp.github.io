/** Drawer motion curve matching iOS sheets and `--ease-drawer`. */
export const DRAWER_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
/** Enter transition duration in milliseconds. */
export const OPEN_DURATION_MS = 500;
/** Exit transition duration in milliseconds. */
export const CLOSE_DURATION_MS = 350;
/** Fast snap-back duration when a drag does not cross the dismiss threshold. */
export const SNAP_BACK_DURATION_MS = 250;
/** Fade duration under `prefers-reduced-motion: reduce`. */
export const REDUCED_MOTION_DURATION_MS = 200;
/** Minimum fraction of drawer height dragged downward to trigger dismissal. */
export const DEFAULT_DISMISS_THRESHOLD = 0.35;
/** Downward flick velocity threshold in px/ms (450 px/s) to trigger dismissal. */
export const DEFAULT_VELOCITY_THRESHOLD = 0.45;
/** Pointer movement dead-zone in pixels before locking a non-handle drag. */
export const DRAG_SLOP_PX = 6;

const DEFAULT_UPWARD_DAMPING = 0.2;
const DEFAULT_MAX_UPWARD_OFFSET = 48;
const VELOCITY_WINDOW_MS = 100;

export type DrawerPhase = "closed" | "entering" | "open" | "closing";
export type DrawerPhaseEvent = "open" | "enterFrame" | "close" | "exitComplete";

/**
 * Pure open/close/interrupt state machine for drawer mounting and transitions.
 * - Re-opening while `"closing"` interrupts exit cleanly back to `"open"`.
 * - Stale `"exitComplete"` events outside `"closing"` are ignored.
 */
export function transitionDrawerPhase(
  phase: DrawerPhase,
  event: DrawerPhaseEvent,
): DrawerPhase {
  switch (event) {
    case "open":
      if (phase === "closed") return "entering";
      if (phase === "closing") return "open";
      return phase;
    case "enterFrame":
      return phase === "entering" ? "open" : phase;
    case "close":
      if (phase === "closed" || phase === "closing") return phase;
      return "closing";
    case "exitComplete":
      return phase === "closing" ? "closed" : phase;
  }
}

export interface DragOffsetOptions {
  /** Initial slope when pulling upward past the resting position. Defaults to `0.2`. */
  damping?: number;
  /** Asymptotic maximum upward rubber-band displacement in pixels. Defaults to `48`. */
  maxUpwardOffset?: number;
}

/**
 * Maps raw vertical pointer delta (`deltaY`) to rendered `translateY` offset.
 * - Downward drag (`deltaY >= 0`): exact 1:1 finger tracking.
 * - Upward drag (`deltaY < 0`): hyperbolic rubber-band damping approaching `-maxUpwardOffset`.
 */
export function computeDragOffset(
  deltaY: number,
  options?: DragOffsetOptions,
): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
  if (deltaY > 0) return deltaY;

  const damping = Math.max(0, options?.damping ?? DEFAULT_UPWARD_DAMPING);
  const maxUpward = Math.max(
    0,
    options?.maxUpwardOffset ?? DEFAULT_MAX_UPWARD_OFFSET,
  );
  if (damping === 0 || maxUpward === 0) return 0;

  const scaled = -deltaY * damping;
  return -(maxUpward * scaled) / (maxUpward + scaled);
}

export interface DismissDragParams {
  /** Final vertical drag offset in pixels (positive is downward). */
  offset: number;
  /** Release velocity in px/ms (positive is downward). */
  velocity: number;
  /** Current drawer height in pixels. */
  height: number;
  /** Fraction of height required for distance dismissal. Defaults to `0.35`. */
  distanceThreshold?: number;
  /** Downward velocity in px/ms required for flick dismissal. Defaults to `0.45`. */
  velocityThreshold?: number;
}

/**
 * Decides whether a completed drag should dismiss the drawer or snap back.
 * Dismisses when dragged past 35% of drawer height OR flicked downward faster
 * than `0.45 px/ms`, unless canceled by a strong upward flick.
 */
export function shouldDismissDrag({
  offset,
  velocity,
  height,
  distanceThreshold = DEFAULT_DISMISS_THRESHOLD,
  velocityThreshold = DEFAULT_VELOCITY_THRESHOLD,
}: DismissDragParams): boolean {
  if (!Number.isFinite(offset) || offset <= 0) return false;
  const safeVelocity = Number.isFinite(velocity) ? velocity : 0;
  const safeVelocityThreshold = Math.max(0, velocityThreshold);

  // A deliberate upward flick cancels dismissal even past the distance threshold.
  if (safeVelocity < -safeVelocityThreshold) return false;

  if (safeVelocity > safeVelocityThreshold) return true;

  if (Number.isFinite(height) && height > 0) {
    return offset > height * distanceThreshold;
  }

  return false;
}

/**
 * Computes overlay opacity linked 1:1 to vertical drag progress.
 */
export function computeOverlayOpacity(offset: number, height: number): number {
  if (
    !Number.isFinite(offset) ||
    !Number.isFinite(height) ||
    offset <= 0 ||
    height <= 0
  ) {
    return 1;
  }
  return Math.max(0, Math.min(1, 1 - offset / height));
}

/**
 * Computes a velocity-aware exit duration so fast flicks finish seamlessly
 * without jumping or slowing down artificially.
 */
export function computeDismissDuration(
  offset: number,
  velocity: number,
  height: number,
  maxDurationMs = CLOSE_DURATION_MS,
  minDurationMs = 140,
): number {
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 0;
  const safeOffset = Number.isFinite(offset) ? Math.max(0, offset) : 0;
  if (safeHeight <= 0) return maxDurationMs;

  const remaining = Math.max(0, safeHeight - safeOffset);
  if (remaining === 0) return minDurationMs;

  if (Number.isFinite(velocity) && velocity > 0.1) {
    const projected = remaining / velocity;
    return Math.round(
      Math.max(minDurationMs, Math.min(maxDurationMs, projected)),
    );
  }

  const ratio = remaining / safeHeight;
  return Math.round(
    Math.max(minDurationMs, Math.min(maxDurationMs, ratio * maxDurationMs)),
  );
}

export interface DragSample {
  y: number;
  time: number;
}

/**
 * Calculates pointer velocity in px/ms from recent samples within the last 100ms.
 * Returns `0` if fewer than 2 samples exist or if the pointer paused before release.
 */
export function computeVelocity(
  samples: readonly DragSample[],
  now?: number,
): number {
  if (samples.length < 2) return 0;
  const latest = samples[samples.length - 1];
  if (!latest) return 0;

  // If the user held still before lifting, treat release velocity as zero.
  if (now !== undefined && now - latest.time > VELOCITY_WINDOW_MS) {
    return 0;
  }

  const cutoff = latest.time - VELOCITY_WINDOW_MS;
  let earliest = latest;
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    const sample = samples[i];
    if (!sample) continue;
    if (sample.time >= cutoff) {
      earliest = sample;
    } else {
      break;
    }
  }

  const dt = latest.time - earliest.time;
  if (dt <= 0) return 0;
  return (latest.y - earliest.y) / dt;
}

/**
 * Parses vertical translation (`ty` in px) from a CSS `getComputedStyle().transform` matrix string.
 * Used to catch an exiting drawer mid-flight from its live visual position.
 */
export function parseTranslateYFromTransform(transform: string): number {
  if (!transform || transform === "none") return 0;

  const matrix3dMatch = /^matrix3d\(([^)]+)\)$/.exec(transform.trim());
  if (matrix3dMatch?.[1]) {
    const values = matrix3dMatch[1].split(",").map((part) => Number(part));
    const ty = values[13];
    return ty !== undefined && Number.isFinite(ty) ? ty : 0;
  }

  const matrixMatch = /^matrix\(([^)]+)\)$/.exec(transform.trim());
  if (matrixMatch?.[1]) {
    const values = matrixMatch[1].split(",").map((part) => Number(part));
    const ty = values[5];
    return ty !== undefined && Number.isFinite(ty) ? ty : 0;
  }

  return 0;
}

/** Structural subset of an element needed for scrollable-ancestor inspection (Node-testable). */
export interface ScrollableNodeLike {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  parentElement: ScrollableNodeLike | null;
  overflowY?: string;
}

const SCROLLABLE_OVERFLOW = new Set(["auto", "scroll", "overlay"]);

function resolveOverflowY(node: ScrollableNodeLike): string {
  if (
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function" &&
    typeof Element !== "undefined" &&
    node instanceof Element
  ) {
    return window.getComputedStyle(node).overflowY;
  }
  return node.overflowY ?? "";
}

/**
 * Walks up from `target` toward `boundary` (exclusive) and returns the nearest
 * vertically scrollable ancestor that currently has scrollable overflow.
 */
export function findScrollableAncestor<T extends ScrollableNodeLike>(
  target: T | null,
  boundary: ScrollableNodeLike | null,
  getOverflowY?: (node: T) => string,
): T | null {
  let current: ScrollableNodeLike | null = target;
  while (current && current !== boundary) {
    const overflowY = getOverflowY
      ? getOverflowY(current as T)
      : resolveOverflowY(current);
    if (
      SCROLLABLE_OVERFLOW.has(overflowY) &&
      current.scrollHeight > current.clientHeight
    ) {
      return current as T;
    }
    current = current.parentElement;
  }
  return null;
}

/** Structural subset of an element needed to decide whether a drag should be blocked. */
export interface DragTargetNodeLike {
  tagName?: string;
  parentElement: DragTargetNodeLike | null;
  getAttribute?: (name: string) => string | null;
  isContentEditable?: boolean;
}

const INTERACTIVE_DRAG_BLOCK_TAGS = new Set([
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "OPTION",
]);

/**
 * Returns `true` if a pointer gesture starting on `target` should NOT hijack
 * interaction as a drawer drag (e.g. `data-vaul-no-drag`, `data-drawer-no-drag`,
 * or editable form controls).
 */
export function isDragBlockedByElement(
  target: DragTargetNodeLike | null,
  boundary: DragTargetNodeLike | null,
): boolean {
  let current: DragTargetNodeLike | null = target;
  while (current) {
    const noVaulDrag = current.getAttribute?.("data-vaul-no-drag");
    if (
      noVaulDrag !== null &&
      noVaulDrag !== undefined &&
      noVaulDrag !== "false"
    ) {
      return true;
    }
    const noDrawerDrag = current.getAttribute?.("data-drawer-no-drag");
    if (
      noDrawerDrag !== null &&
      noDrawerDrag !== undefined &&
      noDrawerDrag !== "false"
    ) {
      return true;
    }
    if (
      current.tagName &&
      INTERACTIVE_DRAG_BLOCK_TAGS.has(current.tagName.toUpperCase())
    ) {
      return true;
    }
    if (current.isContentEditable) {
      return true;
    }
    const contentEditable = current.getAttribute?.("contenteditable");
    if (contentEditable === "" || contentEditable === "true") {
      return true;
    }
    if (current === boundary) break;
    current = current.parentElement;
  }
  return false;
}

export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "object",
  "embed",
  "[contenteditable='true']",
  "[contenteditable='']",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

/** Structural subset of a focusable element (works with real DOM nodes and Node mocks). */
export interface FocusableNodeLike {
  disabled?: boolean;
  hidden?: boolean;
  inert?: boolean;
  tabIndex?: number;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
  style?: { display?: string; visibility?: string };
}

/** Structural subset of a focus container (works with real DOM nodes and Node mocks). */
export interface FocusableContainerLike<T extends FocusableNodeLike> {
  querySelectorAll: (selector: string) => ArrayLike<T>;
}

function isHiddenByStyle(node: FocusableNodeLike): boolean {
  if (
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function" &&
    typeof Element !== "undefined" &&
    node instanceof Element
  ) {
    const computed = window.getComputedStyle(node);
    return computed.display === "none" || computed.visibility === "hidden";
  }
  return node.style?.display === "none" || node.style?.visibility === "hidden";
}

/**
 * Returns all currently keyboard-focusable elements inside `container`,
 * excluding disabled, hidden, `aria-hidden`, negative `tabIndex`, and `inert` elements.
 */
export function getFocusableElements(
  container: ParentNode | null | undefined,
): HTMLElement[];
export function getFocusableElements<T extends FocusableNodeLike>(
  container: FocusableContainerLike<T> | null | undefined,
): T[];
export function getFocusableElements<T extends FocusableNodeLike>(
  container: FocusableContainerLike<T> | ParentNode | null | undefined,
): T[] {
  if (!container) return [];
  const candidates = Array.from(
    container.querySelectorAll(FOCUSABLE_SELECTOR) as ArrayLike<T>,
  );
  return candidates.filter((node) => {
    if (
      typeof Element !== "undefined" &&
      node instanceof Element &&
      typeof (node as unknown as { focus?: unknown }).focus !== "function"
    ) {
      return false;
    }
    if (node.disabled || node.hidden || node.inert) return false;
    if (typeof node.tabIndex === "number" && node.tabIndex < 0) return false;
    if (node.getAttribute?.("aria-hidden") === "true") return false;
    if (
      node.getAttribute?.("inert") !== null &&
      node.getAttribute?.("inert") !== undefined
    ) {
      return false;
    }
    if (node.closest?.("[inert]")) return false;
    if (isHiddenByStyle(node)) return false;
    return true;
  });
}

/** Minimal target surface for document/body scroll locking (Node-testable). */
export interface ScrollLockTarget {
  style: {
    overflow: string;
    paddingRight?: string;
  };
}

interface ScrollLockEntry {
  count: number;
  previousOverflow: string;
  previousPaddingRight: string | undefined;
  adjustedPadding: boolean;
}

export interface ScrollLockManager {
  acquire: (target: ScrollLockTarget, scrollbarWidth?: number) => number;
  release: (target: ScrollLockTarget) => number;
  count: (target: ScrollLockTarget) => number;
  reset: () => void;
}

/**
 * Creates a reference-counted scroll-lock manager so concurrent or sequential
 * drawers never clobber or leak the document's original `overflow` style.
 */
export function createScrollLockManager(): ScrollLockManager {
  const entries = new Map<ScrollLockTarget, ScrollLockEntry>();

  return {
    acquire(target, scrollbarWidth = 0) {
      const existing = entries.get(target);
      if (existing) {
        existing.count += 1;
        return existing.count;
      }

      const entry: ScrollLockEntry = {
        count: 1,
        previousOverflow: target.style.overflow,
        previousPaddingRight: target.style.paddingRight,
        adjustedPadding: false,
      };
      target.style.overflow = "hidden";
      if (
        Number.isFinite(scrollbarWidth) &&
        scrollbarWidth > 0 &&
        target.style.paddingRight !== undefined
      ) {
        target.style.paddingRight = `${scrollbarWidth}px`;
        entry.adjustedPadding = true;
      }
      entries.set(target, entry);
      return 1;
    },

    release(target) {
      const existing = entries.get(target);
      if (!existing) return 0;

      existing.count -= 1;
      if (existing.count > 0) return existing.count;

      target.style.overflow = existing.previousOverflow;
      if (existing.adjustedPadding) {
        target.style.paddingRight = existing.previousPaddingRight ?? "";
      }
      entries.delete(target);
      return 0;
    },

    count(target) {
      return entries.get(target)?.count ?? 0;
    },

    reset() {
      for (const [target, entry] of entries) {
        target.style.overflow = entry.previousOverflow;
        if (entry.adjustedPadding) {
          target.style.paddingRight = entry.previousPaddingRight ?? "";
        }
      }
      entries.clear();
    },
  };
}

const defaultScrollLock = createScrollLockManager();

export function acquireScrollLock(
  target: ScrollLockTarget,
  scrollbarWidth?: number,
): number {
  return defaultScrollLock.acquire(target, scrollbarWidth);
}

export function releaseScrollLock(target: ScrollLockTarget): number {
  return defaultScrollLock.release(target);
}

export function getScrollLockCount(target: ScrollLockTarget): number {
  return defaultScrollLock.count(target);
}
