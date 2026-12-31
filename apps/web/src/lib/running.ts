import type { Config } from "@wagmi/core";

/** How many transactions wait for a block, on each network: the real chains, or Demo's. */
const waiting = new WeakMap<Config, number>();
const listeners = new Set<() => void>();

function add(config: Config, change: number) {
  waiting.set(config, (waiting.get(config) ?? 0) + change);
  for (const listener of listeners) listener();
}

export const isRunning = (config: Config) => (waiting.get(config) ?? 0) > 0;

/** Counts a transaction as running until it is in a block or has failed. */
export async function whileRunning<Result>(
  config: Config,
  confirm: () => Promise<Result>,
): Promise<Result> {
  add(config, 1);
  try {
    return await confirm();
  } finally {
    add(config, -1);
  }
}

export function onRunning(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
