import type { Config } from "@wagmi/core";
import { describe, expect, it, vi } from "vitest";
import { isRunning, onRunning, whileRunning } from "../src/lib/running";

const network = () => ({}) as Config;

describe("whileRunning", () => {
  it("counts a transaction until it is in a block", async () => {
    const live = network();
    const { promise, resolve } = Promise.withResolvers<string>();
    const confirmed = whileRunning(live, () => promise);
    expect(isRunning(live)).toBe(true);
    resolve("0x1");
    await expect(confirmed).resolves.toBe("0x1");
    expect(isRunning(live)).toBe(false);
  });

  it("stops when one fails", async () => {
    const live = network();
    const failed = whileRunning(live, () => Promise.reject(new Error("no")));
    expect(isRunning(live)).toBe(true);
    await expect(failed).rejects.toThrow("no");
    expect(isRunning(live)).toBe(false);
  });

  it("goes on until the last of several is done", async () => {
    const live = network();
    const [first, second] = [
      Promise.withResolvers<void>(),
      Promise.withResolvers<void>(),
    ];
    const one = whileRunning(live, () => first.promise);
    const two = whileRunning(live, () => second.promise);
    first.resolve();
    await one;
    expect(isRunning(live)).toBe(true);
    second.resolve();
    await two;
    expect(isRunning(live)).toBe(false);
  });

  it("keeps Demo's transactions apart from real ones", async () => {
    const [live, demo] = [network(), network()];
    const done = whileRunning(demo, async () => {
      expect(isRunning(demo)).toBe(true);
      expect(isRunning(live)).toBe(false);
    });
    await done;
  });

  it("tells whoever listens, until they stop", async () => {
    const listener = vi.fn();
    const stop = onRunning(listener);
    await whileRunning(network(), async () => {});
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    await whileRunning(network(), async () => {});
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
