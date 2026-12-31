/**
 * Public `createPool` entry with EVM latest-block pinning attached.
 * @module
 */

import { isHeadSensitiveRead, isStatePinMethod, LatestPin, resolvePin } from "./pin.js";
import { createCorePool, type PoolPinSupport } from "./pool.js";
import type { PoolOptions, RpcPool } from "./types.js";

const DEFAULT_PIN_SUPPORT: PoolPinSupport = {
  createPin: (value, source, probeMethod) => new LatestPin(resolvePin(value), source, probeMethod),
  isHeadSensitiveRead,
  isStatePinMethod,
};

/** Create a pool with default latest-block pinning support. */
export function createPool(options: PoolOptions): RpcPool {
  return createCorePool(options, DEFAULT_PIN_SUPPORT);
}
