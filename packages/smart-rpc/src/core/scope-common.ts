/**
 * Request scope types, validation, and compiler.
 * @module
 */

/** High-level EVM JSON-RPC request categories. */
export type EvmRequestCategory =
  | "state"
  | "gas"
  | "writes"
  | "blocks"
  | "transactions"
  | "logs"
  | "filters"
  | "meta"
  | "debug"
  | "trace";

export type RequestCategory = EvmRequestCategory;

export interface RequestScopeConfig {
  /** Allow only methods in these categories (plus `allowMethods` when set). */
  readonly allow?: readonly RequestCategory[] | undefined;
  /** Block methods in these categories, overriding `allow`. */
  readonly deny?: readonly RequestCategory[] | undefined;
  /** Additional exact JSON-RPC methods to allow. */
  readonly allowMethods?: readonly string[] | undefined;
  /** Exact JSON-RPC methods to block (always wins over `allow` and `allowMethods`). */
  readonly denyMethods?: readonly string[] | undefined;
}

/**
 * Scope down which RPC methods a pool or provider may serve.
 * Pass a category list shorthand (allowlist) or a detailed allow/deny object.
 */
export type RequestScope = readonly RequestCategory[] | RequestScopeConfig;

const ALL_CATEGORIES: ReadonlySet<string> = /* @__PURE__ */ new Set([
  "state",
  "gas",
  "writes",
  "blocks",
  "transactions",
  "logs",
  "filters",
  "meta",
  "debug",
  "trace",
]);

/** Validate a {@link RequestScope} upfront so typos fail at configuration time. */
export function validateRequestScope(scope: RequestScope | undefined, label = "smart-rpc scope"): void {
  if (scope === undefined) return;
  if (typeof scope !== "object" || scope === null) {
    throw new Error(`${label} must be a category array or scope object.`);
  }
  const spec: RequestScopeConfig = Array.isArray(scope) ? { allow: scope } : (scope as RequestScopeConfig);
  for (const field of ["allow", "deny"] as const) {
    const list = spec[field];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      throw new Error(`${label}.${field} must be an array.`);
    }
    for (const category of list) {
      if (!ALL_CATEGORIES.has(category)) {
        throw new Error(`${label}.${field} contains unknown request category "${String(category)}".`);
      }
    }
  }
  for (const field of ["allowMethods", "denyMethods"] as const) {
    const list = spec[field];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) {
      throw new Error(`${label}.${field} must be an array of strings.`);
    }
  }
}

export function compileWithCategorizer(
  scope: RequestScope | undefined,
  categorize: (method: string) => RequestCategory | undefined,
  identityMethod?: string,
): ((method: string) => boolean) | undefined {
  if (scope === undefined) return undefined;
  validateRequestScope(scope);
  const spec: RequestScopeConfig = Array.isArray(scope) ? { allow: scope } : (scope as RequestScopeConfig);
  const allowCategories = spec.allow ? new Set<string>(spec.allow) : undefined;
  const denyCategories = spec.deny ? new Set<string>(spec.deny) : undefined;
  const allowMethods = spec.allowMethods ? new Set<string>(spec.allowMethods) : undefined;
  const denyMethods = spec.denyMethods ? new Set<string>(spec.denyMethods) : undefined;
  const allowlistMode = allowCategories !== undefined || allowMethods !== undefined;

  return (method: string): boolean => {
    if (denyMethods?.has(method)) return false;
    if (method === identityMethod) return true;
    const category = categorize(method);
    if (category !== undefined && denyCategories?.has(category)) return false;
    if (!allowlistMode) return true;
    if (allowMethods?.has(method)) return true;
    return category !== undefined && allowCategories?.has(category) === true;
  };
}
