import { afterEach, describe, expect, it, vi } from "vitest";

describe("theme cross-tab sync (M69)", () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it("updates dataset.theme and notifies subscribers on setTheme and cross-tab storage events", async () => {
    const store = new Map<string, string>();
    const listeners = new Set<(event: Event) => void>();
    const dataset: { theme?: string } = {};

    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    });
    vi.stubGlobal("document", { documentElement: { dataset } });
    vi.stubGlobal("window", {
      addEventListener: (_type: string, fn: (event: Event) => void) =>
        listeners.add(fn),
      removeEventListener: (_type: string, fn: (event: Event) => void) =>
        listeners.delete(fn),
    });

    const { currentTheme, setTheme, subscribeTheme } = await import(
      "../src/lib/theme"
    );

    expect(currentTheme()).toBe("system");

    setTheme("dark");
    expect(dataset.theme).toBe("dark");
    expect(currentTheme()).toBe("dark");
    expect(store.get("heartdapp.theme")).toBe("dark");

    // Invalid theme values are ignored.
    setTheme("neon" as "dark");
    expect(currentTheme()).toBe("dark");

    // Simulate another tab switching to light, then back to system.
    const notified = vi.fn();
    const unsub = subscribeTheme(notified);

    store.set("heartdapp.theme", "light");
    for (const fn of listeners) {
      fn({ key: "heartdapp.theme" } as unknown as Event);
    }
    expect(dataset.theme).toBe("light");
    expect(currentTheme()).toBe("light");
    expect(notified).toHaveBeenCalledTimes(1);

    store.set("heartdapp.theme", "system");
    for (const fn of listeners) {
      fn({ key: "heartdapp.theme" } as unknown as Event);
    }
    expect(dataset.theme).toBeUndefined();
    expect(currentTheme()).toBe("system");
    expect(notified).toHaveBeenCalledTimes(2);
    unsub();
  });
});
