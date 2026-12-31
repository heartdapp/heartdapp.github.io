import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

// The modal is large, so it loads only when someone reaches for the connect button.
const ConnectKitLazy = lazy(() => import("./connectkit-lazy"));

type ConnectModal = {
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Load the modal without opening it. */
  prewarm: () => void;
};

const ConnectModalContext = createContext<ConnectModal | null>(null);

export function ConnectModalProvider({ children }: { children: ReactNode }) {
  const [open, setOpenState] = useState(false);
  const [mounted, setMounted] = useState(false);

  const prewarm = useCallback(() => setMounted(true), []);
  const setOpen = useCallback((next: boolean) => {
    if (next) setMounted(true);
    setOpenState(next);
  }, []);
  const value = useMemo(
    () => ({ open, setOpen, prewarm }),
    [open, setOpen, prewarm],
  );

  return (
    <ConnectModalContext value={value}>
      {children}
      {mounted && (
        <Suspense fallback={null}>
          <ConnectKitLazy />
        </Suspense>
      )}
    </ConnectModalContext>
  );
}

export function useConnectModal(): ConnectModal {
  const modal = useContext(ConnectModalContext);
  if (!modal) {
    throw new Error("useConnectModal needs a ConnectModalProvider above it");
  }
  return modal;
}
