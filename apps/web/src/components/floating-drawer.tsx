import { Drawer } from "@heartdapp/drawer";
import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useTranslate } from "../i18n";
import { useKeyboardHeight } from "../lib/use-keyboard-height";
import { DrawerScreen } from "./drawer-screen";
import { CloseIcon } from "./icons";

export interface ScreenEntry<View extends string> {
  id: number;
  screen: View;
}

export interface ScreensState<View extends string> {
  nextId: number;
  /** Screens from the first to the one showing. Never empty. */
  stack: ScreenEntry<View>[];
  /** Also holds screens that are still sliding away. */
  mounted: ScreenEntry<View>[];
}

export function createScreensState<View extends string>(
  first: View,
): ScreensState<View> {
  const root: ScreenEntry<View> = { id: 1, screen: first };
  return { nextId: 2, stack: [root], mounted: [root] };
}

export function pushScreen<View extends string>(
  current: ScreensState<View>,
  next: View,
): ScreensState<View> {
  const entry: ScreenEntry<View> = { id: current.nextId, screen: next };
  const stackedIds = new Set(current.stack.map((item) => item.id));
  return {
    nextId: current.nextId + 1,
    stack: [...current.stack, entry],
    // Drop any stale exiting copy of the same screen and mount a fresh instance under the new ID.
    mounted: [
      ...current.mounted.filter(
        (item) => item.screen !== next || stackedIds.has(item.id),
      ),
      entry,
    ],
  };
}

export function popScreen<View extends string>(
  current: ScreensState<View>,
): ScreensState<View> {
  if (current.stack.length <= 1) return current;
  return {
    ...current,
    stack: current.stack.slice(0, -1),
  };
}

export function popToScreen<View extends string>(
  current: ScreensState<View>,
  target: View,
): ScreensState<View> {
  let index = -1;
  for (let i = current.stack.length - 1; i >= 0; i -= 1) {
    if (current.stack[i]?.screen === target) {
      index = i;
      break;
    }
  }
  if (index < 0) return current;
  const nextStack = current.stack.slice(0, index + 1);
  if (nextStack.length === current.stack.length) return current;
  const activeId = current.stack[current.stack.length - 1]?.id;
  const keptIds = new Set(nextStack.map((item) => item.id));
  // Immediately drop already-"before" intermediate screens (not the current active view) so
  // prefers-reduced-motion ("before" -> "after", opacity 0 -> 0) never leaks screens.
  const nextMounted = current.mounted.filter(
    (item) => keptIds.has(item.id) || item.id === activeId,
  );
  return {
    ...current,
    stack: nextStack,
    mounted: nextMounted,
  };
}

export function removeScreenEntry<View extends string>(
  current: ScreensState<View>,
  id: number,
): ScreensState<View> {
  if (current.stack.some((item) => item.id === id)) return current;
  const nextMounted = current.mounted.filter((item) => item.id !== id);
  if (nextMounted.length === current.mounted.length) return current;
  return { ...current, mounted: nextMounted };
}

/** A drawer that floats above the bottom of the page. Its content starts over each time it opens. */
export function FloatingDrawer({
  open,
  onOpenChange,
  trigger,
  returnFocus,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The button that opens it, if there is only one. */
  trigger?: ReactNode;
  /** Moves focus back to what opened it, when that isn't the trigger. */
  returnFocus?: () => void;
  children: ReactNode;
}) {
  const keyboard = useKeyboardHeight();
  // Counts openings, so each one starts over even while the last is still closing.
  const [opening, setOpening] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpening(opening + 1);
  }

  // The drawer just shrank to fit above the keyboard, so the field may have scrolled out of it.
  useEffect(() => {
    if (keyboard > 0) {
      document.activeElement?.scrollIntoView({ block: "nearest" });
    }
  }, [keyboard]);

  return (
    <Drawer.Root
      autoFocus
      // Vaul would fix the drawer's height at its first size, but each screen has its own.
      repositionInputs={false}
      open={open}
      onOpenChange={onOpenChange}
    >
      {trigger && <Drawer.Trigger asChild>{trigger}</Drawer.Trigger>}
      <Drawer.Portal>
        <Drawer.Overlay className="drawer-overlay" />
        <Drawer.Content
          className="drawer"
          aria-describedby={undefined}
          style={{ "--keyboard": `${keyboard}px` } as CSSProperties}
          onCloseAutoFocus={(event) => {
            if (!returnFocus) return;
            event.preventDefault();
            returnFocus();
          }}
        >
          <Fragment key={opening}>{children}</Fragment>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

/** The screens pushed onto a drawer's first one. */
export function useScreens<View extends string>(first: View) {
  const [state, setState] = useState<ScreensState<View>>(() =>
    createScreensState(first),
  );

  const path = useMemo(
    () => state.stack.map((entry) => entry.screen),
    [state.stack],
  );
  const mounted = useMemo(
    () => state.mounted.map((entry) => entry.screen),
    [state.mounted],
  );
  const push = useCallback((next: View) => {
    setState((current) => pushScreen(current, next));
  }, []);
  const back = useCallback(() => {
    setState(popScreen);
  }, []);
  const backTo = useCallback((screen: View) => {
    setState((current) => popToScreen(current, screen));
  }, []);
  const removeEntry = useCallback((id: number) => {
    setState((current) => removeScreenEntry(current, id));
  }, []);
  const remove = useCallback((gone: View) => {
    setState((current) => {
      const stackedIds = new Set(current.stack.map((item) => item.id));
      const nextMounted = current.mounted.filter(
        (item) => item.screen !== gone || stackedIds.has(item.id),
      );
      if (nextMounted.length === current.mounted.length) return current;
      return { ...current, mounted: nextMounted };
    });
  }, []);

  return {
    first,
    path,
    mounted,
    stack: state.stack,
    entries: state.mounted,
    view: path[path.length - 1] ?? first,
    push,
    back,
    backTo,
    remove,
    removeEntry,
  };
}

export function DrawerScreens<View extends string>({
  screens: { stack, entries, back, removeEntry },
  titleOf,
  children,
}: {
  screens: ReturnType<typeof useScreens<View>>;
  titleOf: (screen: View) => ReactNode;
  /** Draws a screen's content. `active` is true only while the screen is on top of the stack. */
  children: (screen: View, active: boolean) => ReactNode;
}) {
  const t = useTranslate();
  const [height, setHeight] = useState<number>();
  const rootId = stack[0]?.id;
  const activeId = stack[stack.length - 1]?.id;
  const stackedIds = new Set(stack.map((entry) => entry.id));

  return (
    <>
      <Drawer.Handle />
      <div className="drawer-screens" style={{ height }}>
        {entries.map((entry) => {
          const active = entry.id === activeId;
          const position = active
            ? "active"
            : stackedIds.has(entry.id)
              ? "before"
              : "after";
          return (
            <DrawerScreen
              key={entry.id}
              title={titleOf(entry.screen)}
              position={position}
              onBack={entry.id === rootId ? undefined : back}
              onGone={() => removeEntry(entry.id)}
              onHeight={setHeight}
            >
              {children(entry.screen, active)}
            </DrawerScreen>
          );
        })}
      </div>
      <Drawer.Close
        className="drawer-button drawer-close"
        aria-label={t("close")}
      >
        <CloseIcon />
      </Drawer.Close>
    </>
  );
}
