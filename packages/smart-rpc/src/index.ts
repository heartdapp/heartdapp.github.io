/**
 * Package root: core routing only. Import chains from `@heartdapp/smart-rpc/ethereum` and
 * `@heartdapp/smart-rpc/pulsechain`. This file must not import a chain, so bundlers include only the ones an app uses.
 */
export type { BudgetConfig, BudgetOptions } from "./core/budget.js";
export {
  type CacheOptions,
  type CacheStats,
  DEFAULT_CACHE_HOT_MIN_READS,
  DEFAULT_CACHE_MAX_REFRESHES_PER_TICK,
} from "./core/cache.js";
export { createPool } from "./core/create-pool.js";
export {
  AllEndpointsFailedError,
  BudgetExhaustedError,
  ChainMismatchError,
  EndpointCapabilityError,
  OperationBudgetExceededError,
  TimeoutError,
  TransportClosedError,
  UnknownChainError,
} from "./core/errors.js";
export type { EndpointSnapshot, RpcEvent } from "./core/events.js";
export { DEFAULT_IDENTITY_REFRESH_MS } from "./core/pool.js";
export {
  DEFAULT_PRIORITY_MULTIPLIERS,
  type EndpointTier,
  type EndpointTransport,
  inferEndpointTransport,
  type PriorityMultipliers,
  type PriorityWeightMultipliers,
  priorityMultiplier,
  type ResolvedPriorityMultipliers,
  type RpcPriority,
  resolvePriorityMultipliers,
  validateEndpointTier,
  validateEndpointTransport,
  validatePriority,
} from "./core/priority.js";
export {
  BUILTIN_PROVIDERS,
  type CustomProviderEndpoint,
  createProviders,
  DEFAULT_KEYED_WEIGHT,
  DEFAULT_KEYED_WEIGHTING,
  type ProviderDefinition,
  type ProviderEndpoint,
  type ProviderEndpointCapabilities,
  type ProviderKeyConfig,
  type ProviderKeyInput,
  type ProvidersOptions,
  type RpcProviders,
} from "./core/providers.js";
export { createSmartRpc, type SmartRpc } from "./core/router.js";
export {
  type EvmRequestCategory,
  type RequestCategory,
  type RequestScope,
  validateRequestScope,
} from "./core/scope-common.js";
export {
  categorizeEvmMethod,
  compileEvmRequestScope,
  EVM_CATEGORY_METHODS,
} from "./core/scope-evm.js";
export { defaultScoreConfig } from "./core/score.js";
export { createPoolScope } from "./core/share.js";
export type {
  ChainPolicy,
  InvalidateCacheOptions,
  ObservedHead,
  PoolMode,
  PoolOptions,
  PoolShareScope,
  PoolSharingOptions,
  RpcPool,
  RpcRequest,
  SmartRpcTransport,
  WarmupOptions,
} from "./core/types.js";
export {
  localStoragePersistence,
  type ScoreBook,
  type ScorePersistence,
  type ScoreSnapshot,
} from "./core/warmstart.js";
