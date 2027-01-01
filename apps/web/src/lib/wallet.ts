import type { Config } from "@wagmi/core";
import * as wagmi from "@wagmi/core";
import {
  type Abi,
  type Account,
  type Address,
  bytesToHex,
  encodeFunctionData,
  type Hash,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  getBlock as viemGetBlock,
  getTransactionCount as viemGetTransactionCount,
  sendRawTransaction as viemSendRawTransaction,
} from "viem/actions";
import { isMock } from "../mock/config";
import {
  bufferGasLimit,
  PULSECHAIN_ID,
  type PulsechainGasInput,
  pulsechainGasFor,
} from "./gas";

/** Turned on, Live sends real transactions through this single gateway; turned off, only Demo can send. */
const LIVE_SENDS: boolean = true;

const READ_WALLETCONNECT_METHODS = [
  "eth_accounts",
  "eth_requestAccounts",
  "wallet_switchEthereumChain",
  "wallet_addEthereumChain",
] as const;

const WRITE_WALLETCONNECT_METHODS = [
  "eth_sendRawTransaction",
  "eth_signTransaction",
  "eth_signTypedData",
  "eth_signTypedData_v3",
  "eth_signTypedData_v4",
  "eth_sendTransaction",
  "personal_sign",
  "wallet_getPermissions",
  "wallet_requestPermissions",
  "wallet_watchAsset",
  "wallet_sendCalls",
  "wallet_getCapabilities",
  "wallet_getCallsStatus",
  "wallet_showCallsStatus",
] as const;

/** EIP-1193 methods requested when pairing a WalletConnect session. */
export const WALLETCONNECT_METHODS: readonly string[] = LIVE_SENDS
  ? [...READ_WALLETCONNECT_METHODS, ...WRITE_WALLETCONNECT_METHODS]
  : [...READ_WALLETCONNECT_METHODS];

/** Whether transactions can be sent on these chains. */
export const canSend = (config: Config) => LIVE_SENDS || isMock(config);

export function checkCanSend(config: Config) {
  if (!canSend(config)) throw new Error("Live is read-only");
}

/** Whether the active connection is a Safe App connector, whose send returns an off-chain safeTxHash. */
export const isSafeConnector = (config: Config) =>
  wagmi.getConnection(config)?.connector?.type === "safe";

/** Ensures an explicit sender address matches the currently active connected wallet account. */
export function checkActiveAccount(
  config: Config,
  account: Address | Account | null | undefined,
) {
  const wanted = typeof account === "string" ? account : account?.address;
  if (!wanted) return;
  const connection = wagmi.getConnection(config);
  const active = connection?.address;
  if (
    !isMock(config) ||
    active !== undefined ||
    connection?.status === "disconnected"
  ) {
    if (!active || wanted.toLowerCase() !== active.toLowerCase()) {
      throw new Error("Account does not match the connected wallet");
    }
  }
}

const HASH_PATTERN = /^0x[0-9a-f]{64}$/i;
const SAFE_POLL_MS = 4_000;

interface Eip1193ProviderLike {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  sdk?: {
    txs?: {
      getBySafeTxHash?: (hash: string) => Promise<{ txHash?: string }>;
    };
  };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isRevertedStatus(status: unknown): boolean {
  return status === "0x0" || status === 0 || status === "reverted";
}

function parseReceiptBlockNumber(value: unknown): bigint | undefined {
  if (typeof value === "bigint") return value >= 0n ? value : undefined;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0
      ? BigInt(value)
      : undefined;
  }
  if (typeof value === "string" && /^0x[0-9a-f]+$/i.test(value)) {
    try {
      return BigInt(value);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Resolves a Safe App's off-chain `safeTxHash` to its on-chain execution receipt via the Safe connector's
 * provider, notifying `onHash` once the on-chain transaction hash is known.
 */
export async function waitForSafeTransaction(
  config: Config,
  safeTxHash: Hash,
  {
    onHash,
    timeout,
    signal,
    pollMs = SAFE_POLL_MS,
  }: {
    onHash: (hash: Hash) => void;
    timeout: number;
    signal?: AbortSignal;
    pollMs?: number;
  },
): Promise<{ blockNumber?: bigint }> {
  signal?.throwIfAborted();
  const connector = wagmi.getConnection(config)?.connector;
  const provider = (await connector?.getProvider?.()) as
    | Eip1193ProviderLike
    | undefined;
  if (!provider?.request) throw new Error("Safe provider unavailable");

  const deadline = Date.now() + timeout;
  let tryCallsStatus = true;

  for (;;) {
    signal?.throwIfAborted();

    if (tryCallsStatus) {
      try {
        const result = (await provider.request({
          method: "wallet_getCallsStatus",
          params: [safeTxHash],
        })) as
          | {
              status?: number;
              receipts?: Array<{
                transactionHash?: string;
                blockNumber?: unknown;
                status?: unknown;
              }>;
            }
          | undefined;
        if (result && typeof result === "object") {
          if (result.status === 400) throw new Error("Transaction cancelled");
          if (result.status === 500) throw new Error("Transaction failed");
          const receipt = result.receipts?.[0];
          if (receipt) {
            if (
              typeof receipt.transactionHash === "string" &&
              HASH_PATTERN.test(receipt.transactionHash) &&
              receipt.transactionHash.toLowerCase() !== safeTxHash.toLowerCase()
            ) {
              onHash(receipt.transactionHash as Hash);
            }
            if (isRevertedStatus(receipt.status)) {
              throw new Error("Transaction reverted");
            }
            return {
              blockNumber: parseReceiptBlockNumber(receipt.blockNumber),
            };
          }
        }
      } catch (error) {
        if (
          error instanceof Error &&
          /Transaction (cancelled|failed|reverted)/.test(error.message)
        ) {
          throw error;
        }
        tryCallsStatus = false;
      }
    }

    if (!tryCallsStatus) {
      const receipt = (await provider.request({
        method: "eth_getTransactionReceipt",
        params: [safeTxHash],
      })) as
        | { transactionHash?: string; blockNumber?: unknown; status?: unknown }
        | null
        | undefined;
      if (receipt && typeof receipt === "object") {
        let onChainHash =
          typeof receipt.transactionHash === "string" &&
          HASH_PATTERN.test(receipt.transactionHash)
            ? receipt.transactionHash
            : undefined;
        // SafeAppProvider rewrites receipt.transactionHash to safeTxHash; ask the SDK for the real txHash if available.
        if (
          onChainHash?.toLowerCase() === safeTxHash.toLowerCase() &&
          provider.sdk?.txs?.getBySafeTxHash
        ) {
          const info = await provider.sdk.txs
            .getBySafeTxHash(safeTxHash)
            .catch(() => undefined);
          if (
            typeof info?.txHash === "string" &&
            HASH_PATTERN.test(info.txHash)
          ) {
            onChainHash = info.txHash;
          }
        }
        if (
          onChainHash &&
          onChainHash.toLowerCase() !== safeTxHash.toLowerCase()
        ) {
          onHash(onChainHash as Hash);
        }
        if (isRevertedStatus(receipt.status)) {
          throw new Error("Transaction reverted");
        }
        return {
          blockNumber: parseReceiptBlockNumber(receipt.blockNumber),
        };
      }
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error("Timed out waiting for Safe transaction");
    }
    await sleepAbortable(Math.min(pollMs, remaining), signal);
  }
}

// The only way to the wallet for all that sends. A test makes sure that nothing goes around it.

function encodeContractCall(parameters: {
  abi?: unknown;
  functionName?: unknown;
  args?: unknown;
}): Hex | undefined {
  if (!parameters.abi || typeof parameters.functionName !== "string") {
    return undefined;
  }
  try {
    return encodeFunctionData({
      abi: parameters.abi as Abi,
      functionName: parameters.functionName,
      args: parameters.args as readonly unknown[] | undefined,
    });
  } catch {
    return undefined;
  }
}

export const writeContract: typeof wagmi.writeContract = async (
  config,
  parameters,
) => {
  checkCanSend(config);
  const request = parameters as Partial<
    Omit<PulsechainGasInput, "gas" | "to">
  > & {
    address?: PulsechainGasInput["to"];
    abi?: unknown;
    functionName?: unknown;
    args?: unknown;
    gas?: bigint | null;
  };
  checkActiveAccount(config, request.account);
  const connection = wagmi.getConnection(config);
  const extra = await pulsechainGasFor(config, {
    chainId: request.chainId ?? connection?.chainId,
    account: request.account ?? connection?.address,
    to: request.address,
    data: encodeContractCall(request),
    value: request.value,
    accessList: request.accessList,
    gas: request.gas ?? undefined,
    gasPrice: request.gasPrice,
    maxFeePerGas: request.maxFeePerGas,
    maxPriorityFeePerGas: request.maxPriorityFeePerGas,
    omitGas: isSafeConnector(config),
  });
  // The same type, but TypeScript can't tell for one this general.
  return wagmi.writeContract(config, { ...parameters, ...extra } as never);
};

export const sendTransaction: typeof wagmi.sendTransaction = async (
  config,
  parameters,
) => {
  checkCanSend(config);
  const request = parameters as Partial<
    Omit<PulsechainGasInput, "gas" | "to">
  > & {
    to?: PulsechainGasInput["to"] | null;
    gas?: bigint | null;
  };
  checkActiveAccount(config, request.account);
  const connection = wagmi.getConnection(config);
  const extra = await pulsechainGasFor(config, {
    chainId: request.chainId ?? connection?.chainId,
    account: request.account ?? connection?.address,
    to: request.to ?? undefined,
    data: request.data,
    value: request.value,
    accessList: request.accessList,
    gas: request.gas ?? undefined,
    gasPrice: request.gasPrice,
    maxFeePerGas: request.maxFeePerGas,
    maxPriorityFeePerGas: request.maxPriorityFeePerGas,
    omitGas: isSafeConnector(config),
  });
  return wagmi.sendTransaction(config, { ...parameters, ...extra } as never);
};

/** Moves the wallet to a chain, unless it is there already. */
export async function switchTo(
  config: Config,
  chainId: Config["chains"][number]["id"],
  account?: Address | Account | null,
) {
  checkCanSend(config);
  checkActiveAccount(config, account);
  if (wagmi.getConnection(config).chainId !== chainId)
    await wagmi.switchChain(config, { chainId });
}

/** Generates a fresh disposable keeper keypair in browser memory (used only for gas stipends, never token custody). */
export function createKeeperKey(): { address: Address; privateKey: Hex } {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  const privateKey = bytesToHex(bytes);
  return { address: privateKeyToAccount(privateKey).address, privateKey };
}

/**
 * Signs and broadcasts a transaction from an ephemeral browser keeper key through the chain RPC.
 * Keeps all signing/broadcasting behind `lib/wallet.ts`, enforcing `checkCanSend` and capped gas fees.
 */
export async function sendKeeperTransaction(
  config: Config,
  {
    chainId,
    privateKey,
    to,
    data,
    value = 0n,
    gas,
    maxFeePerGas,
    maxPriorityFeePerGas,
  }: {
    chainId: 1 | 369;
    privateKey: Hex;
    to: Address;
    data?: Hex;
    value?: bigint;
    gas?: bigint;
    maxFeePerGas?: bigint;
    maxPriorityFeePerGas?: bigint;
  },
): Promise<Hash> {
  checkCanSend(config);
  const account = privateKeyToAccount(privateKey);
  const client = config.getClient({ chainId });

  const nonce = await viemGetTransactionCount(client, {
    address: account.address,
    blockTag: "pending",
  }).catch(() =>
    viemGetTransactionCount(client, {
      address: account.address,
      blockTag: "latest",
    }),
  );

  let finalGas = gas;
  let finalMaxFee = maxFeePerGas;
  let finalMaxTip = maxPriorityFeePerGas;

  if (chainId === PULSECHAIN_ID) {
    const extra = await pulsechainGasFor(config, {
      chainId,
      account: account.address,
      to,
      data,
      value,
      gas: finalGas,
      maxFeePerGas: finalMaxFee,
      maxPriorityFeePerGas: finalMaxTip,
    });
    finalGas ??= extra.gas;
    finalMaxFee ??= extra.maxFeePerGas;
    finalMaxTip ??= extra.maxPriorityFeePerGas;
  }

  if (finalMaxFee === undefined || finalMaxTip === undefined) {
    const fees = await wagmi
      .estimateFeesPerGas(config, { chainId })
      .catch(async () => {
        const block = await viemGetBlock(client, { blockTag: "latest" });
        const base = block.baseFeePerGas ?? 1_000_000_000n;
        const tip = base / 10n > 1n ? base / 10n : 1n;
        return { maxFeePerGas: base * 2n + tip, maxPriorityFeePerGas: tip };
      });
    finalMaxFee ??= fees.maxFeePerGas;
    finalMaxTip ??= fees.maxPriorityFeePerGas;
  }

  if (finalGas === undefined) {
    const estimated = await wagmi.estimateGas(config, {
      chainId,
      account: account.address,
      to,
      data,
      value,
    });
    finalGas = bufferGasLimit(estimated, {
      hasData: Boolean(data && data !== "0x"),
    });
  }

  const serializedTransaction = await account.signTransaction({
    chainId,
    nonce,
    to,
    data,
    value,
    gas: finalGas,
    maxFeePerGas: finalMaxFee,
    maxPriorityFeePerGas: finalMaxTip,
    type: "eip1559",
  });
  return viemSendRawTransaction(client, { serializedTransaction });
}
