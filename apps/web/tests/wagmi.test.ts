import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import astroConfig from "../astro.config";
import { isPhone } from "../src/lib/device";
import {
  BRIDGE_SUBGRAPH_ORIGINS,
  CSP_CONNECT_SOURCES,
  ETHEREUM_MAINNET_ENDPOINTS,
  PULSECHAIN_MAINNET_ENDPOINTS,
} from "../src/lib/endpoints";
import { tokenColor } from "../src/lib/token-colors";
import { useCopy } from "../src/lib/use-copy";
import {
  config,
  guardReadOnlyProvider,
  isReadOnlyRpcMethod,
} from "../src/lib/wagmi";

describe("Live connector EIP-1193 read-only allowlist (G3-4b)", () => {
  it("allows read-only, account, and chain-switching methods while rejecting signing/sending", async () => {
    const underlying = {
      request: vi.fn(async ({ method }: { method: string }) => `ok:${method}`),
      send: vi.fn(async (method: string) => `sent:${method}`),
      sendAsync: vi.fn(
        (
          payload: { method: string },
          cb: (error: Error | null, response?: unknown) => void,
        ) => cb(null, { result: payload.method }),
      ),
    };

    let liveSendsEnabled = false;
    const guarded = guardReadOnlyProvider(underlying, () => liveSendsEnabled);

    // Read-only & account/chain-switch methods pass through.
    for (const method of [
      "eth_accounts",
      "eth_requestAccounts",
      "eth_chainId",
      "wallet_switchEthereumChain",
      "wallet_addEthereumChain",
      "wallet_revokePermissions",
      "eth_call",
    ]) {
      expect(isReadOnlyRpcMethod(method)).toBe(true);
      expect(await guarded.request({ method })).toBe(`ok:${method}`);
    }

    // wallet_requestPermissions is allowed only for eth_accounts.
    expect(
      isReadOnlyRpcMethod("wallet_requestPermissions", [{ eth_accounts: {} }]),
    ).toBe(true);
    expect(
      isReadOnlyRpcMethod("wallet_requestPermissions", [
        { eth_accounts: {}, wallet_sendCalls: {} },
      ]),
    ).toBe(false);

    // Signing, sending, and permission-granting methods are rejected at the connector boundary.
    const blocked = [
      "eth_sendTransaction",
      "eth_sendRawTransaction",
      "eth_sign",
      "eth_signTransaction",
      "eth_signTypedData",
      "eth_signTypedData_v3",
      "eth_signTypedData_v4",
      "personal_sign",
      "personal_sendTransaction",
      "wallet_sendCalls",
      "wallet_grantPermissions",
    ];
    for (const method of blocked) {
      expect(isReadOnlyRpcMethod(method), method).toBe(false);
      await expect(guarded.request({ method }), method).rejects.toThrow(
        "Live is read-only",
      );
      await expect(guarded.send(method), method).rejects.toThrow(
        "Live is read-only",
      );
      await new Promise<void>((resolve) => {
        guarded.sendAsync({ method }, (error) => {
          expect(error?.message, method).toBe("Live is read-only");
          resolve();
        });
      });
    }
    expect(underlying.request).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "eth_sendTransaction" }),
    );
    expect(underlying.send).not.toHaveBeenCalled();
    expect(underlying.sendAsync).not.toHaveBeenCalled();

    // Once LIVE_SENDS is enabled, requests pass through.
    liveSendsEnabled = true;
    expect(await guarded.request({ method: "eth_sendTransaction" })).toBe(
      "ok:eth_sendTransaction",
    );
  });

  it("wraps frozen EIP-6963 providers without triggering Proxy invariant TypeErrors", async () => {
    const request = vi.fn(
      async ({ method }: { method: string }) => `ok:${method}`,
    );
    const on = vi.fn();
    const removeListener = vi.fn();
    const frozen = Object.freeze({
      isMetaMask: true,
      request,
      on,
      removeListener,
    });

    let liveSendsEnabled = false;
    const guarded = guardReadOnlyProvider(frozen, () => liveSendsEnabled);

    expect(guarded.isMetaMask).toBe(true);
    expect("request" in guarded).toBe(true);
    expect(Object.keys(guarded)).toContain("request");
    expect(await guarded.request({ method: "eth_accounts" })).toBe(
      "ok:eth_accounts",
    );
    await expect(
      guarded.request({ method: "eth_sendTransaction" }),
    ).rejects.toThrow("Live is read-only");

    liveSendsEnabled = true;
    expect(await guarded.request({ method: "eth_sendTransaction" })).toBe(
      "ok:eth_sendTransaction",
    );
    guarded.on("accountsChanged", () => {});
    guarded.removeListener("accountsChanged", () => {});
    expect(on).toHaveBeenCalledOnce();
    expect(removeListener).toHaveBeenCalledOnce();
  });
});

describe("CSP & endpoint single source of truth (M72b, M58b)", () => {
  it("keeps astro.config.ts CSP synced with wagmi chains, subgraphs, and wasm-unsafe-eval", () => {
    const directives = astroConfig.security?.csp;
    if (!directives || typeof directives === "boolean") {
      throw new Error("expected CSP config object");
    }
    const connectDirective = directives.directives?.find((d) =>
      d.startsWith("connect-src "),
    );
    expect(connectDirective).toBeDefined();

    for (const endpoint of [
      ...ETHEREUM_MAINNET_ENDPOINTS,
      ...PULSECHAIN_MAINNET_ENDPOINTS,
      ...BRIDGE_SUBGRAPH_ORIGINS,
      ...CSP_CONNECT_SOURCES,
    ]) {
      expect(connectDirective, endpoint).toContain(endpoint);
    }

    // wagmi chains' rpcUrls match the shared endpoint arrays.
    const chainRpcUrls = config.chains.flatMap((c) => c.rpcUrls.default.http);
    for (const url of chainRpcUrls) {
      expect(CSP_CONNECT_SOURCES, url).toContain(url);
    }

    // scriptDirective keeps 'self' alongside 'wasm-unsafe-eval'.
    expect(directives.scriptDirective?.resources).toContain("'self'");
    expect(directives.scriptDirective?.resources).toContain(
      "'wasm-unsafe-eval'",
    );
  });
});

function CopyProbe({
  onCopy,
}: {
  onCopy: (fn: (text: string) => Promise<void>) => void;
}) {
  const [, copy] = useCopy();
  onCopy(copy);
  return null;
}

describe("device, clipboard, and unpriced token color guards (M73a, M58a)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("handles missing navigator safely in isPhone()", () => {
    vi.stubGlobal("navigator", undefined);
    expect(isPhone()).toBe(false);
  });

  it("never throws synchronously in useCopy when navigator.clipboard is undefined", async () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0" });
    let copyFn: ((text: string) => Promise<void>) | undefined;
    renderToStaticMarkup(
      createElement(CopyProbe, {
        onCopy: (fn) => {
          copyFn = fn;
        },
      }),
    );
    expect(copyFn).toBeDefined();
    await expect(copyFn?.("0x1234")).resolves.toBeUndefined();
  });

  it("gives POLY and WATER distinct colors that do not collide with DECI", () => {
    const deci = tokenColor("DECI");
    const poly = tokenColor("POLY");
    const water = tokenColor("WATER");
    expect(poly).not.toBe(deci);
    expect(water).not.toBe(deci);
    expect(poly).not.toBe(water);
  });
});
