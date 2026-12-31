import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { FRAME_SCRIPT } from "../src/lib/frame";

const SAFE = "https://app.safe.global";

/** Whether the page stops itself, given the sites around it. */
function isStopped(page: {
  framed: boolean;
  ancestorOrigins?: string[];
  referrer?: string;
}): boolean {
  let stopped = false;
  const self = {};
  runInNewContext(FRAME_SCRIPT, {
    self,
    top: page.framed ? {} : self,
    location: { ancestorOrigins: page.ancestorOrigins },
    document: { referrer: page.referrer ?? "", documentElement: {} },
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
});
