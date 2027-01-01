import {
  type CreateConnectorFn,
  createConnector,
  ProviderNotFoundError,
} from "@wagmi/core";
import { type Address, getAddress } from "viem";
import { isInIframe, SafeCommunicator } from "./communicator.js";
import { SafeAppsProvider, type SafeInfo } from "./provider.js";

const DEFAULT_GET_INFO_TIMEOUT_MS = 10;

export interface SafeParameters {
  /**
   * Allowed parent frame origins.
   * Defaults to `[/^https:\/\/app\.safe\.global$/]` when omitted.
   * Fails closed if an empty array is passed.
   */
  allowedDomains?: readonly RegExp[] | undefined;
  /** Enable debug logging of validated incoming Safe responses. */
  debug?: boolean | undefined;
  /**
   * Simulate disconnect behavior by storing connection status in wagmi storage.
   * @default false
   */
  shimDisconnect?: boolean | undefined;
  /**
   * Timeout in milliseconds for the initial `getSafeInfo` handshake with the
   * parent Safe host iframe.
   * @default 10
   */
  unstable_getInfoTimeout?: number | undefined;
}

safe.type = "safe" as const;

export function safe(
  parameters: SafeParameters = {},
): CreateConnectorFn<
  SafeAppsProvider | undefined,
  Record<string, unknown>,
  { "safe.disconnected": true }
> {
  const { shimDisconnect = false } = parameters;

  let provider_: SafeAppsProvider | undefined;
  let providerPromise: Promise<SafeAppsProvider | undefined> | undefined;
  let disconnectListener: (() => void) | undefined;

  return createConnector<
    SafeAppsProvider | undefined,
    Record<string, unknown>,
    { "safe.disconnected": true }
  >((config) => ({
    id: "safe",
    name: "Safe",
    type: safe.type,
    async setup() {
      // Safe requires an active postMessage handshake and never emits
      // unsolicited account/chain changes; defer handshake until needed.
    },
    async connect<withCapabilities extends boolean = false>(
      connectParameters:
        | {
            chainId?: number | undefined;
            isReconnecting?: boolean | undefined;
            withCapabilities?: withCapabilities | boolean | undefined;
          }
        | undefined = {},
    ) {
      const provider = await this.getProvider();
      if (!provider) throw new ProviderNotFoundError();

      const accounts = await this.getAccounts();
      const chainId = await this.getChainId();

      if (!disconnectListener) {
        disconnectListener = this.onDisconnect.bind(this);
        provider.on("disconnect", disconnectListener);
      }

      if (shimDisconnect) {
        await config.storage?.removeItem("safe.disconnected");
      }

      return {
        accounts: (connectParameters.withCapabilities
          ? accounts.map((address) => ({ address, capabilities: {} }))
          : accounts) as withCapabilities extends true
          ? readonly {
              address: Address;
              capabilities: Record<string, unknown>;
            }[]
          : readonly Address[],
        chainId,
      };
    },
    async disconnect() {
      const provider = provider_ ?? (await this.getProvider());
      if (!provider) throw new ProviderNotFoundError();

      if (disconnectListener) {
        provider.removeListener("disconnect", disconnectListener);
        disconnectListener = undefined;
      }

      provider.destroy();
      provider_ = undefined;

      if (shimDisconnect) {
        await config.storage?.setItem("safe.disconnected", true);
      }
    },
    async getAccounts() {
      const provider = await this.getProvider();
      if (!provider) throw new ProviderNotFoundError();
      const accounts = (await provider.request({
        method: "eth_accounts",
      })) as readonly string[];
      return accounts.map((account) => getAddress(account));
    },
    async getChainId() {
      const provider = await this.getProvider();
      if (!provider) throw new ProviderNotFoundError();
      return Number(provider.chainId);
    },
    async getProvider() {
      // Fail closed outside an iframe context.
      if (!isInIframe()) return undefined;
      if (provider_) return provider_;
      if (providerPromise) return providerPromise;

      providerPromise = (async () => {
        const communicator = new SafeCommunicator({
          allowedDomains: parameters.allowedDomains,
          debug: parameters.debug,
        });
        try {
          const response = await communicator.send<SafeInfo>(
            "getSafeInfo",
            undefined,
            {
              timeoutMs:
                parameters.unstable_getInfoTimeout ??
                DEFAULT_GET_INFO_TIMEOUT_MS,
            },
          );
          if (!response.data || typeof response.data.safeAddress !== "string") {
            throw new Error("Could not load Safe information");
          }
          provider_ = new SafeAppsProvider(response.data, communicator);
          return provider_;
        } catch (error) {
          communicator.destroy();
          throw error;
        } finally {
          providerPromise = undefined;
        }
      })();

      return providerPromise;
    },
    async isAuthorized() {
      try {
        const isDisconnected =
          shimDisconnect &&
          (await config.storage?.getItem("safe.disconnected"));
        if (isDisconnected) return false;

        const accounts = await this.getAccounts();
        return accounts.length > 0;
      } catch {
        return false;
      }
    },
    onAccountsChanged() {
      // Safe smart contract wallets reload the iframe when switching accounts.
    },
    onChainChanged() {
      // Safe smart contract wallets are bound to a single chain per iframe.
    },
    onDisconnect() {
      config.emitter.emit("disconnect");
    },
  }));
}

export {
  DEFAULT_ALLOWED_DOMAINS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  isInIframe,
  SAFE_SDK_VERSION,
  SafeCommunicator,
  type SafeCommunicatorOptions,
  type SafeErrorResponse,
  type SafeMethod,
  type SafeRequest,
  SafeRequestTimeoutError,
  type SafeResponse,
  type SafeSendOptions,
  type SafeSuccessResponse,
} from "./communicator.js";
export {
  type CallReceipt,
  type EIP712TypedData,
  type EIP1193RequestArguments,
  type GetCallsStatusResult,
  type ProviderEventListener,
  ProviderRpcError,
  SafeAppsProvider,
  type SafeInfo,
  type SafeTransactionRequest,
  type SendCallsRequest,
  type SendCallsResult,
  type SubmittedSafeTransaction,
} from "./provider.js";
