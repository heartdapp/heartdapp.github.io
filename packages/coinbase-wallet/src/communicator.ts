export const TRUSTED_KEYS_ORIGIN = "https://keys.coinbase.com";
export const DEFAULT_KEYS_URL = `${TRUSTED_KEYS_ORIGIN}/connect`;

const PROTOCOL_SDK_NAME = "@coinbase/wallet-sdk";
const PROTOCOL_SDK_VERSION = "4.4.0";
const POPUP_WIDTH = 420;
const POPUP_HEIGHT = 540;
const DEFAULT_POPUP_POLL_INTERVAL_MS = 250;

export const USER_REJECTED_ERROR_CODE = 4001;
export const INTERNAL_RPC_ERROR_CODE = -32603;

export interface AppMetadata {
  appName: string;
  appLogoUrl: string | null;
  appChainIds: number[];
}

export interface CommunicatorPreference {
  options: "smartWalletOnly";
  telemetry: false;
}

export interface PopupCommunicatorOptions {
  url?: string;
  metadata: AppMetadata;
  preference?: {
    options?: string;
    telemetry?: boolean;
  };
  popupPollIntervalMs?: number;
}

export interface CommunicatorMessage {
  id?: string;
  requestId?: string;
  event?: string;
  data?: unknown;
  sender?: string;
  content?: unknown;
  timestamp?: Date;
}

export class CommunicatorRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "CommunicatorRpcError";
    this.code = code;
    if (data !== undefined) {
      this.data = data;
    }
  }
}

/**
 * Validates and pins the popup target URL strictly to `https://keys.coinbase.com`.
 */
export function parseTrustedKeysUrl(rawUrl: string = DEFAULT_KEYS_URL): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid Coinbase Smart Wallet URL");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.origin !== TRUSTED_KEYS_ORIGIN ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    throw new Error(
      `Untrusted Coinbase Smart Wallet origin: expected ${TRUSTED_KEYS_ORIGIN}`,
    );
  }
  return parsed;
}

function isMessageObject(value: unknown): value is CommunicatorMessage {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface PendingListener {
  eventListener: (event: MessageEvent) => void;
  reject: (reason: unknown) => void;
}

/**
 * Strictly origin-pinned `window.open` + `postMessage` communicator for `https://keys.coinbase.com/connect`.
 * Opens no popup and starts no background timers until an explicit request is made.
 */
export class PopupCommunicator {
  private readonly url: URL;
  private readonly metadata: AppMetadata;
  private readonly preference: CommunicatorPreference;
  private readonly popupPollIntervalMs: number;
  private popup: Window | null = null;
  private popupLoadedPromise: Promise<Window> | null = null;
  private closePollTimer: ReturnType<typeof setInterval> | null = null;
  private readonly listeners = new Set<PendingListener>();

  constructor(options: PopupCommunicatorOptions) {
    this.url = parseTrustedKeysUrl(options.url);
    this.metadata = {
      appName: options.metadata.appName,
      appLogoUrl: options.metadata.appLogoUrl,
      appChainIds: [...options.metadata.appChainIds],
    };
    // Smart Wallet popup only; telemetry is unconditionally disabled.
    this.preference = {
      options: "smartWalletOnly",
      telemetry: false,
    };
    this.popupPollIntervalMs =
      options.popupPollIntervalMs ?? DEFAULT_POPUP_POLL_INTERVAL_MS;
  }

  /**
   * Lazily opens `https://keys.coinbase.com/connect` (only on demand) and waits for `PopupLoaded`.
   */
  waitForPopupLoaded = async (): Promise<Window> => {
    if (typeof window === "undefined") {
      throw new CommunicatorRpcError(
        INTERNAL_RPC_ERROR_CODE,
        "Coinbase Smart Wallet requires a browser window.",
      );
    }

    if (this.popup?.closed) {
      this.disconnect();
    }

    if (this.popup && !this.popup.closed) {
      if (this.popupLoadedPromise) {
        return this.popupLoadedPromise;
      }
      this.popup.focus?.();
      return this.popup;
    }

    const popupUrl = new URL(this.url.href);
    popupUrl.searchParams.set("sdkName", PROTOCOL_SDK_NAME);
    popupUrl.searchParams.set("sdkVersion", PROTOCOL_SDK_VERSION);
    if (window.location?.origin) {
      popupUrl.searchParams.set("origin", window.location.origin);
    }

    const screenX = typeof window.screenX === "number" ? window.screenX : 0;
    const screenY = typeof window.screenY === "number" ? window.screenY : 0;
    const innerWidth =
      typeof window.innerWidth === "number" ? window.innerWidth : POPUP_WIDTH;
    const innerHeight =
      typeof window.innerHeight === "number"
        ? window.innerHeight
        : POPUP_HEIGHT;
    const left = Math.round((innerWidth - POPUP_WIDTH) / 2 + screenX);
    const top = Math.round((innerHeight - POPUP_HEIGHT) / 2 + screenY);
    const popupName = `wallet_${crypto.randomUUID()}`;
    const features = `width=${POPUP_WIDTH},height=${POPUP_HEIGHT},left=${left},top=${top}`;

    const opened = window.open(popupUrl.toString(), popupName, features);
    if (!opened) {
      throw new CommunicatorRpcError(
        INTERNAL_RPC_ERROR_CODE,
        "Popup window was blocked.",
      );
    }

    opened.focus?.();
    this.popup = opened;
    this.startCloseWatcher();

    this.onMessage((message) => message.event === "PopupUnload")
      .then(() => {
        this.disconnect();
      })
      .catch(() => {});

    const loadPromise = this.onMessage(
      (message) => message.event === "PopupLoaded",
    )
      .then((message) => {
        if (!this.popup || this.popup.closed) {
          throw new CommunicatorRpcError(
            USER_REJECTED_ERROR_CODE,
            "User rejected the request.",
          );
        }
        this.popup.postMessage(
          {
            requestId: message.id,
            data: {
              version: PROTOCOL_SDK_VERSION,
              metadata: this.metadata,
              preference: this.preference,
              location: window.location?.toString?.() ?? "",
            },
          },
          TRUSTED_KEYS_ORIGIN,
        );
        return this.popup;
      })
      .finally(() => {
        if (this.popupLoadedPromise === loadPromise) {
          this.popupLoadedPromise = null;
        }
      });

    this.popupLoadedPromise = loadPromise;
    return loadPromise;
  };

  /**
   * Sends a correlated request to the pinned `https://keys.coinbase.com` popup
   * and resolves with the response matching `request.id`.
   */
  postRequestAndWaitForResponse = async <
    TResponse extends CommunicatorMessage = CommunicatorMessage,
  >(
    request: CommunicatorMessage & { id: string },
  ): Promise<TResponse> => {
    const popup = await this.waitForPopupLoaded();
    if (popup.closed) {
      this.disconnect();
      throw new CommunicatorRpcError(
        USER_REJECTED_ERROR_CODE,
        "User rejected the request.",
      );
    }

    let cleanupPending: (() => void) | undefined;
    const responsePromise = this.onMessage<TResponse>(
      (message) =>
        typeof message.requestId === "string" &&
        message.requestId === request.id,
      (cleanup) => {
        cleanupPending = cleanup;
      },
    );

    try {
      popup.postMessage(request, TRUSTED_KEYS_ORIGIN);
    } catch (error) {
      cleanupPending?.();
      throw error;
    }

    return responsePromise;
  };

  /**
   * Listens for a single validated message from the active `https://keys.coinbase.com` popup.
   */
  onMessage = <TMessage extends CommunicatorMessage = CommunicatorMessage>(
    predicate: (message: CommunicatorMessage) => boolean,
    registerCleanup?: (cleanup: () => void) => void,
  ): Promise<TMessage> => {
    return new Promise<TMessage>((resolve, reject) => {
      if (typeof window === "undefined" || !this.popup || this.popup.closed) {
        reject(
          new CommunicatorRpcError(
            USER_REJECTED_ERROR_CODE,
            "User rejected the request.",
          ),
        );
        return;
      }

      const activePopup = this.popup;

      const entry: PendingListener = {
        eventListener: (event: MessageEvent) => {
          // Strict origin and window source pinning.
          if (event.origin !== TRUSTED_KEYS_ORIGIN) return;
          if (
            !this.popup ||
            event.source !== activePopup ||
            event.source !== this.popup
          ) {
            return;
          }
          if (!isMessageObject(event.data)) return;
          if (!predicate(event.data)) return;

          cleanup();
          resolve(event.data as TMessage);
        },
        reject,
      };

      const cleanup = () => {
        if (!this.listeners.delete(entry)) return;
        window.removeEventListener("message", entry.eventListener);
      };

      this.listeners.add(entry);
      window.addEventListener("message", entry.eventListener);
      registerCleanup?.(cleanup);
    });
  };

  /**
   * Closes the popup if still open, stops timers, removes all event listeners,
   * and rejects any pending requests with EIP-1193 user-rejected error `code: 4001`.
   */
  disconnect = (): void => {
    this.stopCloseWatcher();

    const currentPopup = this.popup;
    this.popup = null;
    this.popupLoadedPromise = null;

    if (currentPopup && !currentPopup.closed) {
      try {
        currentPopup.close();
      } catch {
        // Ignore cross-origin close restrictions.
      }
    }

    const pending = [...this.listeners];
    this.listeners.clear();

    const rejectedError = new CommunicatorRpcError(
      USER_REJECTED_ERROR_CODE,
      "User rejected the request.",
    );

    for (const entry of pending) {
      if (typeof window !== "undefined") {
        window.removeEventListener("message", entry.eventListener);
      }
      entry.reject(rejectedError);
    }
  };

  private startCloseWatcher(): void {
    this.stopCloseWatcher();
    if (this.popupPollIntervalMs <= 0) return;

    this.closePollTimer = setInterval(() => {
      if (!this.popup || this.popup.closed) {
        this.disconnect();
      }
    }, this.popupPollIntervalMs);
  }

  private stopCloseWatcher(): void {
    if (this.closePollTimer !== null) {
      clearInterval(this.closePollTimer);
      this.closePollTimer = null;
    }
  }
}
