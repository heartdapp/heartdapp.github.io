export const SAFE_SDK_VERSION = "9.1.0";

export const DEFAULT_ALLOWED_DOMAINS: readonly RegExp[] = Object.freeze([
  /^https:\/\/app\.safe\.global$/,
]);

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export type SafeMethod =
  | "sendTransactions"
  | "rpcCall"
  | "getChainInfo"
  | "getSafeInfo"
  | "getTxBySafeTxHash"
  | "getSafeBalances"
  | "signMessage"
  | "signTypedMessage"
  | "getEnvironmentInfo"
  | "getOffChainSignature"
  | "requestAddressBook"
  | "wallet_getPermissions"
  | "wallet_requestPermissions";

export interface SafeRequest<M extends SafeMethod = SafeMethod, P = unknown> {
  readonly id: string;
  readonly method: M;
  readonly params: P;
  readonly env: {
    readonly sdkVersion: string;
  };
}

export interface SafeSuccessResponse<T = unknown> {
  readonly id: string;
  readonly success: true;
  readonly data: T;
  readonly version?: string;
}

export interface SafeErrorResponse {
  readonly id: string;
  readonly success: false;
  readonly error: string;
  readonly version?: string;
}

export type SafeResponse<T = unknown> =
  SafeSuccessResponse<T> | SafeErrorResponse;

export interface SafeCommunicatorOptions {
  /**
   * Allowed parent frame origins.
   * Defaults to `[/^https:\/\/app\.safe\.global$/]` when omitted.
   * Fails closed if an empty array is passed.
   */
  readonly allowedDomains?: readonly RegExp[] | undefined;
  /** Log validated incoming Safe responses to console.info. */
  readonly debug?: boolean | undefined;
  /** Default per-request timeout in milliseconds. Defaults to `30_000`. */
  readonly defaultTimeoutMs?: number | undefined;
}

export interface SafeSendOptions {
  /** Override timeout for this specific request in milliseconds. */
  readonly timeoutMs?: number | undefined;
}

export class SafeRequestTimeoutError extends Error {
  readonly method: SafeMethod;
  readonly timeoutMs: number;

  constructor(method: SafeMethod, timeoutMs: number) {
    super(`Safe request "${method}" timed out after ${timeoutMs}ms`);
    this.name = "SafeRequestTimeoutError";
    this.method = method;
    this.timeoutMs = timeoutMs;
  }
}

interface PendingRequest {
  readonly resolve: (response: SafeSuccessResponse<unknown>) => void;
  readonly reject: (reason: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const SAFE_LITERAL_CHAR = /^[A-Za-z0-9:/_-]$/;
const ESCAPABLE_LITERAL_CHARS = new Set(["/", ".", ":", "-", "_"]);

function getWindow(): Window | undefined {
  return typeof window === "undefined" ? undefined : window;
}

/** Whether the current execution context is a browser window embedded in a parent frame. */
export function isInIframe(): boolean {
  const win = getWindow();
  if (!win) return false;
  try {
    return Boolean(win.parent && win.parent !== win);
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseOrigin(raw: string): string | undefined {
  if (!raw || raw === "null") return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

/**
 * Extracts an exact canonical origin from a strictly anchored RegExp such as
 * `/^https:\/\/app\.safe\.global$/`. Returns `undefined` for any wildcard,
 * alternation, unescaped dot, or non-exact pattern.
 */
function extractExactOrigin(pattern: RegExp): string | undefined {
  if (pattern.flags !== "" && pattern.flags !== "i") return undefined;
  const { source } = pattern;
  if (!source.startsWith("^") || !source.endsWith("$")) return undefined;

  const inner = source.slice(1, -1);
  let candidate = "";

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === undefined) return undefined;

    if (ch === "\\") {
      const next = inner[i + 1];
      if (next === undefined || !ESCAPABLE_LITERAL_CHARS.has(next)) {
        return undefined;
      }
      candidate += next;
      i += 1;
      continue;
    }

    if (!SAFE_LITERAL_CHAR.test(ch)) {
      return undefined;
    }
    candidate += ch;
  }

  const parsed = parseOrigin(candidate);
  if (!parsed) return undefined;
  if (candidate.toLowerCase() !== parsed) return undefined;
  if (!pattern.test(parsed)) return undefined;
  return parsed;
}

function generateRequestId(): string {
  const bytes = new Uint8Array(8);
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    cryptoObj.getRandomValues(bytes);
    let hex = "";
    for (const byte of bytes) {
      hex += byte.toString(16).padStart(2, "0");
    }
    return hex;
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function validateTimeoutMs(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Invalid timeoutMs: ${String(timeoutMs)}`);
  }
  return timeoutMs;
}

/**
 * Safe Apps `window.parent.postMessage` JSON-RPC bridge with strict origin
 * verification, parent source checks, exact targetOrigin delivery, bounded
 * timeouts, and deterministic listener cleanup.
 */
export class SafeCommunicator {
  private readonly allowedDomains: readonly RegExp[];
  private readonly exactAllowedOrigins: readonly string[] | undefined;
  private readonly debug: boolean;
  private readonly defaultTimeoutMs: number;
  private readonly pending = new Map<string, PendingRequest>();

  private attachedWindow: Window | undefined;
  private verifiedParentOrigin: string | undefined;
  private destroyed = false;

  constructor(options: SafeCommunicatorOptions = {}) {
    const rawDomains = options.allowedDomains ?? DEFAULT_ALLOWED_DOMAINS;
    this.allowedDomains = rawDomains.map(
      (pattern) =>
        new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, "")),
    );
    this.debug = options.debug ?? false;
    this.defaultTimeoutMs = validateTimeoutMs(
      options.defaultTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    );

    if (this.allowedDomains.length > 0) {
      const extracted: string[] = [];
      let allExact = true;
      for (const pattern of this.allowedDomains) {
        const origin = extractExactOrigin(pattern);
        if (origin === undefined) {
          allExact = false;
          break;
        }
        extracted.push(origin);
      }
      if (allExact && extracted.length > 0) {
        this.exactAllowedOrigins = Array.from(new Set(extracted));
      }
    }

    if (this.allowedDomains.length > 0 && isInIframe()) {
      this.attachListener();
    }
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  get parentOrigin(): string | undefined {
    return this.verifiedParentOrigin;
  }

  /**
   * Validates that `origin` is a canonical http(s) origin matching
   * `allowedDomains` (and the locked parent origin once verified).
   * Fails closed when `allowedDomains` is empty.
   */
  isAllowedOrigin(origin: string): boolean {
    if (this.allowedDomains.length === 0) return false;
    const canonical = parseOrigin(origin);
    if (!canonical || canonical !== origin) return false;
    if (
      this.verifiedParentOrigin !== undefined &&
      origin !== this.verifiedParentOrigin
    ) {
      return false;
    }
    return this.allowedDomains.some((pattern) => pattern.test(origin));
  }

  private attachListener(): void {
    if (this.destroyed || this.attachedWindow) return;
    const win = getWindow();
    if (!win || !isInIframe()) return;
    win.addEventListener("message", this.onParentMessage);
    this.attachedWindow = win;
  }

  private resolveTargetOrigins(win: Window): readonly string[] {
    if (this.allowedDomains.length === 0) return [];
    if (this.verifiedParentOrigin !== undefined) {
      return [this.verifiedParentOrigin];
    }

    // Prefer browser-provided ancestorOrigins when available (Chromium / Safari).
    const ancestorOrigins = win.location?.ancestorOrigins;
    if (ancestorOrigins && ancestorOrigins.length > 0) {
      const immediateParent = ancestorOrigins[0];
      if (typeof immediateParent === "string" && immediateParent.length > 0) {
        // Fail closed if the immediate parent frame is provably untrusted.
        return this.isAllowedOrigin(immediateParent) ? [immediateParent] : [];
      }
    }

    // Next, check document.referrer validated against allowedDomains.
    const referrer =
      win.document?.referrer ??
      (typeof document !== "undefined" ? document.referrer : "");
    if (typeof referrer === "string" && referrer.length > 0) {
      const referrerOrigin = parseOrigin(referrer);
      if (referrerOrigin && this.isAllowedOrigin(referrerOrigin)) {
        return [referrerOrigin];
      }
    }

    // Fall back to exact literal origins derived from allowedDomains (never "*").
    if (this.exactAllowedOrigins && this.exactAllowedOrigins.length > 0) {
      return this.exactAllowedOrigins;
    }

    return [];
  }

  private readonly onParentMessage = (event: MessageEvent): void => {
    if (this.destroyed) return;

    const win = this.attachedWindow ?? getWindow();
    if (!win?.parent || win.parent === win) return;

    // Strict source & origin validation (fail-closed).
    if (event.source !== win.parent) return;
    if (
      typeof event.origin !== "string" ||
      !this.isAllowedOrigin(event.origin)
    ) {
      return;
    }

    const payload: unknown = event.data;
    if (!isRecord(payload)) return;
    if (typeof payload.id !== "string" || payload.id.length === 0) return;
    if (typeof payload.success !== "boolean") return;

    if (payload.version !== undefined) {
      if (typeof payload.version !== "string") return;
      const majorPart = payload.version.split(".")[0] ?? "";
      const major = Number.parseInt(majorPart, 10);
      if (!Number.isFinite(major) || major < 1) return;
    }

    const pending = this.pending.get(payload.id);
    if (!pending) return;

    this.pending.delete(payload.id);
    clearTimeout(pending.timer);

    if (this.verifiedParentOrigin === undefined) {
      this.verifiedParentOrigin = event.origin;
    }

    if (this.debug) {
      console.info(
        `Safe communicator: received response from ${event.origin}`,
        payload,
      );
    }

    if (payload.success) {
      const response: SafeSuccessResponse<unknown> =
        typeof payload.version === "string"
          ? {
              id: payload.id,
              success: true,
              data: payload.data,
              version: payload.version,
            }
          : {
              id: payload.id,
              success: true,
              data: payload.data,
            };
      pending.resolve(response);
      return;
    }

    const message =
      typeof payload.error === "string" && payload.error.length > 0
        ? payload.error
        : "Safe request failed";
    pending.reject(new Error(message));
  };

  send<T = unknown, M extends SafeMethod = SafeMethod, P = unknown>(
    method: M,
    params: P,
    options?: SafeSendOptions,
  ): Promise<SafeSuccessResponse<T>> {
    if (this.destroyed) {
      return Promise.reject(new Error("Safe communicator destroyed"));
    }

    if (!isInIframe()) {
      return Promise.reject(
        new Error("Safe communicator requires an iframe context"),
      );
    }

    if (this.allowedDomains.length === 0) {
      return Promise.reject(
        new Error("Safe communicator requires at least one allowed domain"),
      );
    }

    const win = getWindow();
    if (!win?.parent || win.parent === win) {
      return Promise.reject(
        new Error("Safe communicator requires an iframe context"),
      );
    }

    let timeoutMs: number;
    try {
      timeoutMs = validateTimeoutMs(
        options?.timeoutMs ?? this.defaultTimeoutMs,
      );
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }

    const targetOrigins = this.resolveTargetOrigins(win);
    if (targetOrigins.length === 0) {
      return Promise.reject(
        new Error(
          "Unable to determine a trusted Safe parent origin matching allowedDomains",
        ),
      );
    }

    this.attachListener();

    let id = generateRequestId();
    while (this.pending.has(id)) {
      id = generateRequestId();
    }

    const request: SafeRequest<M, P> = {
      id,
      method,
      params,
      env: {
        sdkVersion: SAFE_SDK_VERSION,
      },
    };

    return new Promise<SafeSuccessResponse<T>>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        reject(new SafeRequestTimeoutError(method, timeoutMs));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (response: SafeSuccessResponse<unknown>) => void,
        reject,
        timer,
      });

      try {
        for (const targetOrigin of targetOrigins) {
          win.parent.postMessage(request, targetOrigin);
        }
      } catch (error) {
        if (this.pending.delete(id)) {
          clearTimeout(timer);
        }
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.attachedWindow) {
      this.attachedWindow.removeEventListener("message", this.onParentMessage);
      this.attachedWindow = undefined;
    }

    const entries = Array.from(this.pending.values());
    this.pending.clear();
    const error = new Error("Safe communicator destroyed");
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }
}
