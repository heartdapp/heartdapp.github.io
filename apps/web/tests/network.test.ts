import { afterEach, describe, expect, it, vi } from "vitest";

const hydrateMock = vi.fn();
const reconnectMock = vi.fn();
const fakeConfig = { id: "test-config" };

vi.mock("../src/lib/wagmi", () => ({
  config: fakeConfig,
}));

vi.mock("../src/mock/network", () => ({
  createMockNetwork: vi.fn(),
}));

vi.mock("@wagmi/core", () => ({
  hydrate: (...args: unknown[]) => hydrateMock(...args),
  reconnect: (...args: unknown[]) => reconnectMock(...args),
}));

vi.mock("wagmi", () => ({
  WagmiContext: {},
}));

describe("network wagmi bootstrap (M59, M71)", () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    hydrateMock.mockReset();
    reconnectMock.mockReset();
  });

  it("hydrates once with reconnectOnMount: true in Live mode", async () => {
    const store = new Map<string, string>([["heartdapp.mode", "live"]]);
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      location: { origin: "https://heartdapp.github.io" },
    });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });

    const onMount = vi.fn(async () => {});
    hydrateMock.mockReturnValue({ onMount });

    const { ensureWagmiHydrated } = await import("../src/lib/network");

    // Calling twice is idempotent and shares one hydrate/onMount call.
    await Promise.all([ensureWagmiHydrated(), ensureWagmiHydrated()]);
    expect(hydrateMock).toHaveBeenCalledOnce();
    expect(hydrateMock).toHaveBeenCalledWith(expect.anything(), {
      reconnectOnMount: true,
    });
    expect(onMount).toHaveBeenCalledOnce();
  });

  it("hydrates with reconnectOnMount: false in Demo mode so live wallets stay untouched", async () => {
    const store = new Map<string, string>([["heartdapp.mode", "demo"]]);
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      location: { origin: "https://heartdapp.github.io" },
    });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });

    const onMount = vi.fn(async () => {});
    hydrateMock.mockReturnValue({ onMount });

    const { ensureWagmiHydrated } = await import("../src/lib/network");

    await ensureWagmiHydrated();
    expect(hydrateMock).toHaveBeenCalledOnce();
    expect(hydrateMock).toHaveBeenCalledWith(expect.anything(), {
      reconnectOnMount: false,
    });
    expect(onMount).toHaveBeenCalledOnce();
  });
});
