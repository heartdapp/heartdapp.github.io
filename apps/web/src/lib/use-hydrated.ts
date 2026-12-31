import { useSyncExternalStore } from "react";

const noSubscription = () => () => {};

/** False on the static page, which has no wallet, and in the first client render, which must match it. */
export const useHydrated = () =>
  useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
