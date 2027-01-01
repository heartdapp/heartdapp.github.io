import { afterEach, expect, it, vi } from "vitest";

const page = { loading: false };
const close = vi.fn();
const createMockNetwork = vi.fn(() => ({
  config: {},
  queryClient: { clear: vi.fn() },
  close,
}));

// Each part of the page loads by itself. Its first render uses the settings the page was built with, not the saved ones.
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useEffect: (effect: () => void) => void effect(),
  useSyncExternalStore: <T>(_: unknown, now: () => T, built: () => T) =>
    page.loading ? built() : now(),
}));
vi.mock("../src/lib/wagmi", () => ({ config: { state: {} } }));
vi.mock("../src/mock/network", () => ({ createMockNetwork }));
vi.mock("@wagmi/core", () => ({
  hydrate: () => ({ onMount: async () => {} }),
  reconnect: async () => {},
}));

afterEach(() => vi.unstubAllGlobals());

it("keeps Demo's chains while the rest of the page loads, and stops them in Live", async () => {
  const saved = new Map([["heartdapp.mode", "demo"]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  const { NetworkProvider } = await import("../src/lib/network");
  const { mode } = await import("../src/lib/settings");

  NetworkProvider({ children: "balance" });
  expect(createMockNetwork).toHaveBeenCalledOnce();

  page.loading = true;
  NetworkProvider({ children: "footer" });
  page.loading = false;
  expect(close).not.toHaveBeenCalled();

  mode.set("live");
  NetworkProvider({ children: "balance" });
  expect(close).toHaveBeenCalledOnce();
});
