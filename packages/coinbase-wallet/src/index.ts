import {
  ChainNotConfiguredError,
  type CreateConnectorFn,
  createConnector,
} from "@wagmi/core";
import {
  type Address,
  getAddress,
  numberToHex,
  SwitchChainError,
  UserRejectedRequestError,
} from "viem";
import {
  DEFAULT_KEYS_URL,
  parseTrustedKeysUrl,
  USER_REJECTED_ERROR_CODE,
} from "./communicator.js";
import {
  CoinbaseSmartWalletProvider,
  PROVIDER_ERROR_CODES,
  type StorageLike,
} from "./provider.js";

export {
  type AppMetadata,
  type CommunicatorMessage,
  type CommunicatorPreference,
  CommunicatorRpcError,
  DEFAULT_KEYS_URL,
  PopupCommunicator,
  type PopupCommunicatorOptions,
  parseTrustedKeysUrl,
  TRUSTED_KEYS_ORIGIN,
  USER_REJECTED_ERROR_CODE,
} from "./communicator.js";
export {
  decrypt,
  decryptContent,
  deriveSharedSecret,
  type EncryptedData,
  type EncryptedDataInput,
  encrypt,
  encryptContent,
  exportKeyToHexString,
  generateKeyPair,
  hexStringToUint8Array,
  importKeyFromHexString,
  type KeyType,
  uint8ArrayToHex,
} from "./crypto.js";
export {
  CoinbaseSmartWalletProvider,
  type CoinbaseSmartWalletProviderOptions,
  type EIP1193RequestArguments,
  PROVIDER_ERROR_CODES,
  type ProviderConnectInfo,
  type ProviderEventMap,
  type ProviderMessage,
  ProviderRpcError,
  type StorageLike,
} from "./provider.js";

export interface CoinbaseWalletPreference {
  options?: string;
  telemetry?: boolean;
  keysUrl?: string;
}

export interface CoinbaseWalletParameters {
  appName?: string;
  appLogoUrl?: string | null;
  keysUrl?: string;
  preference?: CoinbaseWalletPreference;
  storage?: StorageLike;
  popupPollIntervalMs?: number;
}

const USER_REJECTION_PATTERN =
  /(user closed|accounts received is empty|user denied|user rejected|request rejected)/i;

function getErrorCode(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "number" ? code : undefined;
}

function toError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (error && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) {
      return new Error(message);
    }
  }
  return new Error(String(error));
}

function isUserRejectedError(error: unknown): boolean {
  if (error instanceof UserRejectedRequestError) return true;
  if (getErrorCode(error) === USER_REJECTED_ERROR_CODE) return true;
  const message =
    error && typeof error === "object"
      ? (error as { message?: unknown }).message
      : typeof error === "string"
        ? error
        : undefined;
  return typeof message === "string" && USER_REJECTION_PATTERN.test(message);
}

coinbaseWallet.type = "coinbaseWallet" as const;

export function coinbaseWallet(
  parameters: CoinbaseWalletParameters = {},
): CreateConnectorFn<CoinbaseSmartWalletProvider> {
  const configuredKeysUrl =
    parameters.keysUrl ?? parameters.preference?.keysUrl ?? DEFAULT_KEYS_URL;
  // Validate keysUrl up front so untrusted origins fail fast.
  const pinnedKeysUrl = parseTrustedKeysUrl(configuredKeysUrl).toString();

  let walletProvider: CoinbaseSmartWalletProvider | undefined;
  let accountsChanged: ((accounts: string[]) => void) | undefined;
  let chainChanged: ((chainId: string) => void) | undefined;
  let disconnectListener: ((error?: Error) => void) | undefined;

  return createConnector<CoinbaseSmartWalletProvider>((config) => ({
    id: "coinbaseWalletSDK",
    name: "Coinbase Wallet",
    rdns: "com.coinbase.wallet",
    type: coinbaseWallet.type,

    async connect<withCapabilities extends boolean = false>({
      chainId,
      withCapabilities,
      ...rest
    }: {
      chainId?: number | undefined;
      instantOnboarding?: boolean | undefined;
      isReconnecting?: boolean | undefined;
      withCapabilities?: withCapabilities | boolean | undefined;
    } = {}) {
      try {
        const provider = await this.getProvider();
        const instantOnboarding =
          "instantOnboarding" in rest && Boolean(rest.instantOnboarding);
        const rawAccounts = await provider.request<string[]>({
          method: "eth_requestAccounts",
          params: instantOnboarding ? [{ onboarding: "instant" }] : [],
        });
        const accounts = rawAccounts.map((address) => getAddress(address));

        if (!accountsChanged) {
          accountsChanged = this.onAccountsChanged.bind(this);
          provider.on("accountsChanged", accountsChanged);
        }
        if (!chainChanged) {
          chainChanged = this.onChainChanged.bind(this);
          provider.on("chainChanged", chainChanged);
        }
        if (!disconnectListener) {
          disconnectListener = this.onDisconnect.bind(this);
          provider.on("disconnect", disconnectListener);
        }

        let currentChainId = await this.getChainId();
        if (chainId && currentChainId !== chainId && this.switchChain) {
          const chain = await this.switchChain({ chainId }).catch(
            (error: unknown) => {
              if (getErrorCode(error) === UserRejectedRequestError.code) {
                throw error;
              }
              return { id: currentChainId };
            },
          );
          currentChainId = chain?.id ?? currentChainId;
        }

        return {
          accounts: (withCapabilities
            ? accounts.map((address) => ({
                address,
                capabilities: {} as Record<string, unknown>,
              }))
            : accounts) as unknown as withCapabilities extends true
            ? readonly {
                address: Address;
                capabilities: Record<string, unknown>;
              }[]
            : readonly Address[],
          chainId: currentChainId,
        };
      } catch (error) {
        if (isUserRejectedError(error)) {
          throw new UserRejectedRequestError(toError(error));
        }
        throw error;
      }
    },

    async disconnect() {
      const provider = await this.getProvider();
      if (accountsChanged) {
        provider.removeListener("accountsChanged", accountsChanged);
        accountsChanged = undefined;
      }
      if (chainChanged) {
        provider.removeListener("chainChanged", chainChanged);
        chainChanged = undefined;
      }
      if (disconnectListener) {
        provider.removeListener("disconnect", disconnectListener);
        disconnectListener = undefined;
      }
      await provider.disconnect();
      provider.close();
    },

    async getAccounts() {
      const provider = await this.getProvider();
      const accounts = await provider.request<string[]>({
        method: "eth_accounts",
      });
      return accounts.map((address) => getAddress(address));
    },

    async getChainId() {
      const provider = await this.getProvider();
      const chainId = await provider.request<string>({
        method: "eth_chainId",
      });
      return Number(chainId);
    },

    async getProvider() {
      if (!walletProvider) {
        walletProvider = new CoinbaseSmartWalletProvider({
          appName: parameters.appName ?? "Dapp",
          appLogoUrl: parameters.appLogoUrl ?? null,
          appChainIds: config.chains.map((chain) => chain.id),
          keysUrl: pinnedKeysUrl,
          preference: {
            options: "smartWalletOnly",
            telemetry: false,
          },
          storage: parameters.storage,
          popupPollIntervalMs: parameters.popupPollIntervalMs,
        });
      }
      return walletProvider;
    },

    async isAuthorized() {
      try {
        const accounts = await this.getAccounts();
        return accounts.length > 0;
      } catch {
        return false;
      }
    },

    async switchChain({ addEthereumChainParameter, chainId }) {
      const chain = config.chains.find((entry) => entry.id === chainId);
      if (!chain) {
        throw new SwitchChainError(new ChainNotConfiguredError());
      }

      const provider = await this.getProvider();

      try {
        await provider.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: numberToHex(chain.id) }],
        });
        return chain;
      } catch (error) {
        if (getErrorCode(error) === PROVIDER_ERROR_CODES.unsupportedChain) {
          try {
            const blockExplorerUrls =
              addEthereumChainParameter?.blockExplorerUrls ??
              (chain.blockExplorers?.default.url
                ? [chain.blockExplorers.default.url]
                : []);
            const rpcUrls = addEthereumChainParameter?.rpcUrls?.length
              ? addEthereumChainParameter.rpcUrls
              : [chain.rpcUrls.default?.http[0] ?? ""];

            await provider.request({
              method: "wallet_addEthereumChain",
              params: [
                {
                  blockExplorerUrls,
                  chainId: numberToHex(chainId),
                  chainName: addEthereumChainParameter?.chainName ?? chain.name,
                  iconUrls: addEthereumChainParameter?.iconUrls,
                  nativeCurrency:
                    addEthereumChainParameter?.nativeCurrency ??
                    chain.nativeCurrency,
                  rpcUrls,
                },
              ],
            });
            return chain;
          } catch (addError) {
            if (isUserRejectedError(addError)) {
              throw new UserRejectedRequestError(toError(addError));
            }
            throw new SwitchChainError(toError(addError));
          }
        }
        if (isUserRejectedError(error)) {
          throw new UserRejectedRequestError(toError(error));
        }
        throw new SwitchChainError(toError(error));
      }
    },

    onAccountsChanged(accounts) {
      if (accounts.length === 0) {
        this.onDisconnect();
      } else {
        config.emitter.emit("change", {
          accounts: accounts.map((address) => getAddress(address)),
        });
      }
    },

    onChainChanged(chain) {
      const chainId = Number(chain);
      config.emitter.emit("change", { chainId });
    },

    async onDisconnect(_error) {
      config.emitter.emit("disconnect");
      const provider = await this.getProvider();
      if (accountsChanged) {
        provider.removeListener("accountsChanged", accountsChanged);
        accountsChanged = undefined;
      }
      if (chainChanged) {
        provider.removeListener("chainChanged", chainChanged);
        chainChanged = undefined;
      }
      if (disconnectListener) {
        provider.removeListener("disconnect", disconnectListener);
        disconnectListener = undefined;
      }
    },
  }));
}
