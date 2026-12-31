import { useSyncExternalStore } from "react";

// Less than this is the browser's own toolbar moving.
const MIN_KEYBOARD_PX = 60;

function subscribe(listener: () => void) {
  const viewport = window.visualViewport;
  viewport?.addEventListener("resize", listener);
  viewport?.addEventListener("scroll", listener);
  return () => {
    viewport?.removeEventListener("resize", listener);
    viewport?.removeEventListener("scroll", listener);
  };
}

function keyboardHeight() {
  const viewport = window.visualViewport;
  // Pinch zoom shrinks the visible part of the page too.
  if (viewport?.scale !== 1) return 0;
  const covered = window.innerHeight - viewport.height - viewport.offsetTop;
  return covered > MIN_KEYBOARD_PX ? Math.round(covered) : 0;
}

/** How much of the page's bottom a phone's on-screen keyboard covers. */
export const useKeyboardHeight = () =>
  useSyncExternalStore(subscribe, keyboardHeight, () => 0);
