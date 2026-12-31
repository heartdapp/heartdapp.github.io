import type { Config } from "@wagmi/core";
import * as wagmi from "@wagmi/core";
import { isMock } from "../mock/config";

/** Turned off, the real chains are only read, and nothing but Demo can send. */
const LIVE_SENDS: boolean = false;

/** EIP-1193 methods requested when pairing a WalletConnect session. */
export const WALLETCONNECT_METHODS = [
  "eth_accounts",
  "eth_requestAccounts",
  "eth_sendRawTransaction",
  "eth_sign",
  "eth_signTransaction",
  "eth_signTypedData",
  "eth_signTypedData_v3",
  "eth_signTypedData_v4",
  "eth_sendTransaction",
  "personal_sign",
  "wallet_switchEthereumChain",
  "wallet_addEthereumChain",
  "wallet_getPermissions",
  "wallet_requestPermissions",
  "wallet_watchAsset",
  "wallet_sendCalls",
  "wallet_getCapabilities",
  "wallet_getCallsStatus",
  "wallet_showCallsStatus",
] as const;

/** Whether transactions can be sent on these chains. */
export const canSend = (config: Config) => LIVE_SENDS || isMock(config);

export function checkCanSend(config: Config) {
  if (!canSend(config)) throw new Error("Live is read-only");
}

// The only way to the wallet for all that sends. A test makes sure that nothing goes around it.

export const writeContract: typeof wagmi.writeContract = async (
  config,
  parameters,
) => {
  checkCanSend(config);
  // The same type, but TypeScript can't tell for one this general.
  return wagmi.writeContract(config, parameters as never);
};

export const sendTransaction: typeof wagmi.sendTransaction = async (
  config,
  parameters,
) => {
  checkCanSend(config);
  return wagmi.sendTransaction(config, parameters);
};

/** Moves the wallet to a chain, unless it is there already. */
export async function switchTo(
  config: Config,
  chainId: Config["chains"][number]["id"],
) {
  checkCanSend(config);
  if (wagmi.getConnection(config).chainId !== chainId)
    await wagmi.switchChain(config, { chainId });
}
