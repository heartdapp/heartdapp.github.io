import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { FRAME_SCRIPT } from "../src/lib/frame";

const SAFE = "https://app.safe.global";
const APP = "https://heartdapp.github.io";

function createSessionStore(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

/** Whether the page stops itself, given the sites around it. */
function isStopped(page: {
  framed: boolean;
  ancestorOrigins?: string[];
  referrer?: string;
  origin?: string;
  sessionStorage?: ReturnType<typeof createSessionStore>;
}): boolean {
  let stopped = false;
  const self = {};
  runInNewContext(FRAME_SCRIPT, {
    self,
    top: page.framed ? {} : self,
    location: { ancestorOrigins: page.ancestorOrigins, origin: page.origin },
    document: { referrer: page.referrer ?? "", documentElement: {} },
    sessionStorage: page.sessionStorage,
    URL,
    stop: () => {
      stopped = true;
    },
  });
  return stopped;
}

describe("FRAME_SCRIPT", () => {
  it("leaves the page alone outside a frame", () => {
    expect(isStopped({ framed: false, ancestorOrigins: [] })).toBe(false);
  });

  it("allows Safe", () => {
    expect(isStopped({ framed: true, ancestorOrigins: [SAFE] })).toBe(false);
    expect(isStopped({ framed: true, referrer: `${SAFE}/apps` })).toBe(false);
  });

  it("stops the page in any other site's frame", () => {
    for (const origin of [
      "https://evil.example",
      `${SAFE}.evil.example`,
      "http://app.safe.global",
      "null",
    ]) {
      expect(isStopped({ framed: true, ancestorOrigins: [origin] })).toBe(true);
      expect(isStopped({ framed: true, referrer: `${origin}/` })).toBe(true);
    }
  });

  it("stops the page when Safe is itself in another site's frame", () => {
    expect(
      isStopped({
        framed: true,
        ancestorOrigins: [SAFE, "https://evil.example"],
      }),
    ).toBe(true);
  });

  it("stops the page when the site around it is hidden", () => {
    expect(isStopped({ framed: true })).toBe(true);
    expect(isStopped({ framed: true, ancestorOrigins: [] })).toBe(true);
  });

  it("preserves Firefox Safe sessions across same-origin navigation and clears on non-Safe hosts (M72a)", () => {
    const session = createSessionStore();

    // Initial Safe load in Firefox (no ancestorOrigins) records verified flag.
    expect(
      isStopped({
        framed: true,
        referrer: `${SAFE}/apps/open`,
        origin: APP,
        sessionStorage: session,
      }),
    ).toBe(false);
    expect(session.getItem("heartdapp.safe-frame")).toBe("1");

    // Same-origin navigation inside Safe (e.g. clicking header wordmark) stays allowed.
    expect(
      isStopped({
        framed: true,
        referrer: `${APP}/brand`,
        origin: APP,
        sessionStorage: session,
      }),
    ).toBe(false);

    // Same-origin referrer WITHOUT prior Safe verification is blocked.
    expect(
      isStopped({
        framed: true,
        referrer: `${APP}/brand`,
        origin: APP,
        sessionStorage: createSessionStore(),
      }),
    ).toBe(true);

    // Navigating from a different host clears the flag and stops the page.
    expect(
      isStopped({
        framed: true,
        referrer: "https://evil.example/",
        origin: APP,
        sessionStorage: session,
      }),
    ).toBe(true);
    expect(session.getItem("heartdapp.safe-frame")).toBeNull();

    // Opaque "null" origin never matches "null" referrer even if flag is present.
    expect(
      isStopped({
        framed: true,
        referrer: "data:text/html,hi",
        origin: "null",
        sessionStorage: createSessionStore({ "heartdapp.safe-frame": "1" }),
      }),
    ).toBe(true);
  });
});
