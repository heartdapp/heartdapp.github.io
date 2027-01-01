import { encode } from "@heartdapp/qr";
import type { Config } from "@wagmi/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanPastedAddress } from "../src/components/address-field";
import {
  createScreensState,
  popScreen,
  popToScreen,
  pushScreen,
  removeScreenEntry,
} from "../src/components/floating-drawer";
import { QrCode } from "../src/components/qr-code";
import { ReceiveAddress } from "../src/components/receive-address";
import { ReceivePanel } from "../src/components/receive-panel";
import { resumeWalletSession } from "../src/components/wallet-session";
import { isValidWalletConnectUri } from "../src/components/walletconnect-panel";
import { en } from "../src/i18n/en";
import { DEMO_ACCOUNT } from "../src/lib/demo";

const REAL_ADDRESS = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045" as const;

function createFakeStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
  };
}

describe("ReceiveAddress and ReceivePanel invariants (M49, M60, M62)", () => {
  it("guards DEMO_ACCOUNT internally inside ReceiveAddress even when code is omitted or raw", () => {
    const demoHtmlDefault = renderToStaticMarkup(
      createElement(ReceiveAddress, { address: DEMO_ACCOUNT }),
    );
    const demoHtmlExplicit = renderToStaticMarkup(
      createElement(ReceiveAddress, {
        address: DEMO_ACCOUNT,
        code: DEMO_ACCOUNT,
      }),
    );
    const demoHtmlLower = renderToStaticMarkup(
      createElement(ReceiveAddress, {
        address: DEMO_ACCOUNT.toLowerCase() as typeof DEMO_ACCOUNT,
      }),
    );

    // Visually-hidden accessible text and QR data both reflect the warning, never the burn address.
    const expectedWarningSize = encode(en.receiveDemo, {
      ecc: "M",
      border: 0,
    }).size;
    const rawBurnSize = encode(DEMO_ACCOUNT, { ecc: "M", border: 0 }).size;
    expect(expectedWarningSize).not.toBe(rawBurnSize);

    const expectedWarningHtml = en.receiveDemo.replaceAll("'", "&#x27;");
    for (const html of [demoHtmlDefault, demoHtmlExplicit, demoHtmlLower]) {
      expect(html).toContain(expectedWarningHtml);
      expect(html).toContain(
        `viewBox="0 0 ${expectedWarningSize} ${expectedWarningSize}"`,
      );
      expect(html).not.toContain(`viewBox="0 0 ${rawBurnSize} ${rawBurnSize}"`);
    }

    // Real addresses still encode the real address normally.
    const realHtml = renderToStaticMarkup(
      createElement(ReceiveAddress, { address: REAL_ADDRESS }),
    );
    const realSize = encode(REAL_ADDRESS, { ecc: "M", border: 0 }).size;
    expect(realHtml).toContain(`viewBox="0 0 ${realSize} ${realSize}"`);
    expect(realHtml).toContain(REAL_ADDRESS);
  });

  it("renders a clear empty note in ReceivePanel instead of null when accounts is empty", () => {
    const html = renderToStaticMarkup(
      createElement(ReceivePanel, {
        symbol: "HEX",
        networks: ["Ethereum", "PulseChain"],
        accounts: [],
      }),
    );
    expect(html).toContain(en.noWallets);
    expect(html).toContain("drawer-note");
  });
});

describe("QrCode and WalletConnect URI safety (M65)", () => {
  it("catches uqr RangeError on oversized inputs instead of crashing render", () => {
    const valid = renderToStaticMarkup(
      createElement(QrCode, {
        value: "wc:abc123@2?relay-protocol=irn&symKey=deadbeef",
        label: "WalletConnect QR code",
      }),
    );
    expect(valid).toContain("<svg");
    expect(valid).toContain('class="qr-code"');

    const oversized = renderToStaticMarkup(
      createElement(QrCode, {
        value: `wc:${"a".repeat(3_000)}`,
        label: "WalletConnect QR code",
      }),
    );
    expect(oversized).toBe("");
  });

  it("validates WalletConnect display_uri scheme and max length", () => {
    expect(isValidWalletConnectUri("wc:topic@2?relay-protocol=irn")).toBe(true);
    expect(isValidWalletConnectUri(`wc:${"a".repeat(2_045)}`)).toBe(true);
    expect(isValidWalletConnectUri(`wc:${"a".repeat(2_046)}`)).toBe(false);
    expect(isValidWalletConnectUri("javascript:alert(1)")).toBe(false);
    expect(isValidWalletConnectUri("https://example.com")).toBe(false);
    expect(isValidWalletConnectUri("")).toBe(false);
    expect(isValidWalletConnectUri(null)).toBe(false);
  });
});

describe("AddressField payment target preservation (M61)", () => {
  it("keeps unsupported-chain and calldata URIs unstripped so validation rejects them", () => {
    expect(cleanPastedAddress(`ethereum:${REAL_ADDRESS}@1`)).toBe(REAL_ADDRESS);
    expect(cleanPastedAddress(`ethereum:${REAL_ADDRESS}@369`)).toBe(
      REAL_ADDRESS,
    );
    expect(cleanPastedAddress(`ethereum:${REAL_ADDRESS}@8453`)).toBe(
      `ethereum:${REAL_ADDRESS}@8453`,
    );
    expect(
      cleanPastedAddress(`ethereum:${REAL_ADDRESS}@1?data=0xa9059cbb`),
    ).toBe(`ethereum:${REAL_ADDRESS}@1?data=0xa9059cbb`);
  });
});

describe("FloatingDrawer screen stack invariants (M63a, M63b, M64, M43)", () => {
  type Screen = "menu" | "wallets" | "savedWallet" | "scan" | "end";

  it("enforces a length-1 floor on popScreen and ignores unknown targets in popToScreen", () => {
    const initial = createScreensState<Screen>("menu");
    expect(popScreen(initial)).toBe(initial);
    expect(popScreen(initial).stack).toHaveLength(1);

    const pushed = pushScreen(initial, "scan");
    const poppedOnce = popScreen(pushed);
    expect(poppedOnce.stack.map((s) => s.screen)).toEqual(["menu"]);
    // Double-pop (e.g. ghost scan firing back() after manual back()) never empties stack.
    const poppedTwice = popScreen(poppedOnce);
    expect(poppedTwice.stack.map((s) => s.screen)).toEqual(["menu"]);

    // Unknown screen in popToScreen is a safe no-op.
    expect(popToScreen(pushed, "end")).toBe(pushed);
  });

  it("assigns a fresh monotonic instance ID when re-pushing a screen within 400ms", () => {
    const s0 = createScreensState<Screen>("wallets");
    const s1 = pushScreen(s0, "savedWallet");
    const firstVisitId = s1.stack[1]?.id;
    const s2 = popScreen(s1);
    // Still mounted while sliding out.
    expect(s2.mounted.map((e) => e.id)).toContain(firstVisitId);

    // Re-enter before transitionend fires.
    const s3 = pushScreen(s2, "savedWallet");
    const secondVisitId = s3.stack[1]?.id;
    expect(secondVisitId).toBeDefined();
    expect(secondVisitId).not.toBe(firstVisitId);
    expect(s3.mounted.map((e) => e.id)).not.toContain(firstVisitId);
    expect(s3.mounted.map((e) => e.id)).toContain(secondVisitId);
  });

  it("drops already-before screens immediately on popToScreen so reduced-motion never leaks them", () => {
    let state = createScreensState<Screen>("menu");
    state = pushScreen(state, "wallets");
    state = pushScreen(state, "savedWallet");
    state = pushScreen(state, "end");
    const walletsId = state.stack[1]?.id;
    const savedId = state.stack[2]?.id;
    const endId = state.stack[3]?.id;

    const jumped = popToScreen(state, "menu");
    expect(jumped.stack.map((e) => e.screen)).toEqual(["menu"]);
    // Intermediate "before" screens ("wallets", "savedWallet") are dropped immediately;
    // the active exiting screen ("end") stays mounted for its exit animation.
    expect(jumped.mounted.map((e) => e.id)).not.toContain(walletsId);
    expect(jumped.mounted.map((e) => e.id)).not.toContain(savedId);
    expect(jumped.mounted.map((e) => e.id)).toContain(endId);

    // Active root cannot be removed by removeScreenEntry; exiting screen can.
    const rootId = jumped.stack[0]?.id ?? 0;
    expect(removeScreenEntry(jumped, rootId)).toBe(jumped);
    const cleaned = removeScreenEntry(jumped, endId ?? 0);
    expect(cleaned.mounted.map((e) => e.screen)).toEqual(["menu"]);
  });
});

describe("WalletSession bounded recovery invariants (M65, M66)", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", createFakeStorage());
    localStorage.setItem("heartdapp.wc-session", "1");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function makeConfig(
    status: "disconnected" | "connecting" | "reconnecting" | "connected",
    getProvider: () => Promise<unknown>,
  ): Config {
    return {
      state: { status },
      connectors: [{ id: "walletConnect", getProvider }],
    } as unknown as Config;
  }

  it("skips resume when wagmi status is not disconnected", async () => {
    const getProvider = vi.fn();
    const connectWallet = vi.fn();
    for (const status of ["connecting", "reconnecting", "connected"] as const) {
      await resumeWalletSession(makeConfig(status, getProvider), {
        isDisposed: () => false,
        onCancel: () => () => {},
        connectWallet: connectWallet as never,
      });
    }
    expect(getProvider).not.toHaveBeenCalled();
    expect(connectWallet).not.toHaveBeenCalled();
  });

  it("aborts if SAVED_KEY is cleared while awaiting restartTransport (no session resurrection)", async () => {
    const connectWallet = vi.fn();
    const restartTransport = vi.fn(async () => {
      // Simulate another tab disconnecting while transport restarts.
      localStorage.removeItem("heartdapp.wc-session");
    });
    const config = makeConfig("disconnected", async () => ({
      session: { topic: "t" },
      accounts: [REAL_ADDRESS],
      signer: {
        client: { core: { relayer: { connected: false, restartTransport } } },
      },
    }));

    await resumeWalletSession(config, {
      isDisposed: () => false,
      onCancel: () => () => {},
      connectWallet: connectWallet as never,
    });
    expect(restartTransport).toHaveBeenCalledOnce();
    expect(connectWallet).not.toHaveBeenCalled();
  });

  it("refuses to call connect when provider.accounts is empty", async () => {
    const connectWallet = vi.fn();
    const config = makeConfig("disconnected", async () => ({
      session: { topic: "t" },
      accounts: [],
    }));

    await resumeWalletSession(config, {
      isDisposed: () => false,
      onCancel: () => () => {},
      connectWallet: connectWallet as never,
    });
    expect(connectWallet).not.toHaveBeenCalled();
  });

  it("bounds hanging restartTransport and connect calls so resume never deadlocks", async () => {
    vi.useFakeTimers();
    const never = () => new Promise<never>(() => {});
    const connectWallet = vi.fn(never);
    const config = makeConfig("disconnected", async () => ({
      session: { topic: "t" },
      accounts: [REAL_ADDRESS],
      signer: {
        client: {
          core: { relayer: { connected: false, restartTransport: never } },
        },
      },
    }));

    const promise = resumeWalletSession(config, {
      isDisposed: () => false,
      onCancel: () => () => {},
      restartTimeoutMs: 50,
      connectTimeoutMs: 50,
      connectWallet: connectWallet as never,
    });

    await vi.advanceTimersByTimeAsync(150);
    await expect(promise).resolves.toBeUndefined();
    expect(connectWallet).toHaveBeenCalledOnce();
  });
});
