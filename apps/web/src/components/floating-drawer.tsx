import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
} from "react";
import { Drawer } from "vaul";
import { useTranslate } from "../i18n";
import { useKeyboardHeight } from "../lib/use-keyboard-height";
import { DrawerScreen } from "./drawer-screen";
import { CloseIcon } from "./icons";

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
  // Screens from the first to the one showing.
  const [path, setPath] = useState<View[]>([first]);
  // Also holds screens that are still sliding away.
  const [mounted, setMounted] = useState<View[]>([first]);

  return {
    first,
    path,
    mounted,
    view: path[path.length - 1],
    push: (next: View) => {
      setPath([...path, next]);
      setMounted([...mounted.filter((screen) => screen !== next), next]);
    },
    back: () => setPath(path.slice(0, -1)),
    backTo: (screen: View) => setPath(path.slice(0, path.indexOf(screen) + 1)),
    remove: useCallback(
      (gone: View) =>
        setMounted((screens) => screens.filter((screen) => screen !== gone)),
      [],
    ),
  };
}

export function DrawerScreens<View extends string>({
  screens: { first, path, mounted, view, back, remove },
  titleOf,
  children,
}: {
  screens: ReturnType<typeof useScreens<View>>;
  titleOf: (screen: View) => ReactNode;
  /** Draws a screen's content. */
  children: (screen: View) => ReactNode;
}) {
  const t = useTranslate();
  const [height, setHeight] = useState<number>();

  return (
    <>
      <Drawer.Handle />
      <div className="drawer-screens" style={{ height }}>
        {mounted.map((screen) => (
          <DrawerScreen
            key={screen}
            title={titleOf(screen)}
            position={
              screen === view
                ? "active"
                : path.includes(screen)
                  ? "before"
                  : "after"
            }
            onBack={screen === first ? undefined : back}
            onGone={() => remove(screen)}
            onHeight={setHeight}
          >
            {children(screen)}
          </DrawerScreen>
        ))}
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
