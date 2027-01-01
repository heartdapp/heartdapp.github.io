import { type Address, getAddress, numberToHex } from "viem";
import type { SafeCommunicator } from "./communicator.js";

const INTERACTIVE_REQUEST_TIMEOUT_MS = 5 * 60_000;
const MAX_SUBMITTED_TX_CACHE = 100;

const RESTRICTED_PERMISSION_METHODS = new Set<string>(["requestAddressBook"]);

const CALL_STATUS_BY_TX_STATUS: Readonly<
  Record<string, 100 | 200 | 400 | 500>
> = Object.freeze({
  AWAITING_CONFIRMATIONS: 100,
  AWAITING_EXECUTION: 100,
  SUCCESS: 200,
  CANCELLED: 400,
  FAILED: 500,
});

export interface SafeInfo {
  readonly safeAddress: string;
  readonly chainId: number;
  readonly threshold?: number;
  readonly owners?: readonly string[];
  readonly isReadOnly?: boolean;
}

export interface EIP1193RequestArguments {
  readonly method: string;
  readonly params?: readonly unknown[] | Record<string, unknown> | undefined;
}

export interface SafeTransactionRequest {
  readonly to: string;
  readonly value?: string | undefined;
  readonly data?: string | undefined;
  readonly gas?: string | number | undefined;
  readonly [key: string]: unknown;
}

export interface SubmittedSafeTransaction {
  readonly from: Address;
  readonly hash: string;
  readonly gas: number;
  readonly gasPrice: string;
  readonly nonce: number;
  readonly input: string;
  readonly value: string;
  readonly to: string;
  readonly blockHash: null;
  readonly blockNumber: null;
  readonly transactionIndex: null;
}

export interface SendCallsRequest {
  readonly version?: string | undefined;
  readonly id?: string | undefined;
  readonly from?: string | undefined;
  readonly chainId: string;
  readonly calls: readonly {
    readonly to?: string | undefined;
    readonly data?: string | undefined;
    readonly value?: string | undefined;
    readonly capabilities?: Record<string, unknown> | undefined;
  }[];
  readonly capabilities?: Record<string, unknown> | undefined;
}

export interface SendCallsResult {
  readonly id: string;
  readonly capabilities?: Record<string, unknown> | undefined;
}

export interface CallReceipt {
  readonly logs: readonly {
    readonly address: string;
    readonly data: string;
    readonly topics: readonly string[];
  }[];
  readonly status: string;
  readonly blockHash: string;
  readonly blockNumber: string;
  readonly gasUsed: string;
  readonly transactionHash: string;
}

export interface GetCallsStatusResult {
  readonly version: "1.0";
  readonly id: string;
  readonly chainId: string;
  readonly status: 100 | 200 | 400 | 500 | 600;
  readonly receipts?: readonly CallReceipt[] | undefined;
  readonly capabilities?: Record<string, unknown> | undefined;
}

export interface EIP712TypedData {
  readonly domain: Record<string, unknown>;
  readonly types: Record<string, readonly { name: string; type: string }[]>;
  readonly message: Record<string, unknown>;
  readonly primaryType?: string | undefined;
}

interface GatewayTransactionDetails {
  readonly txHash?: string | null | undefined;
  readonly txStatus: string;
  readonly txData?:
    | {
        readonly dataDecoded?:
          | {
              readonly method?: string | undefined;
              readonly parameters?:
                | readonly {
                    readonly valueDecoded?: readonly unknown[] | undefined;
                  }[]
                | undefined;
            }
          | undefined;
      }
    | undefined;
}

interface RpcReceipt {
  readonly logs: readonly {
    readonly address: string;
    readonly data: string;
    readonly topics: readonly string[];
  }[];
  readonly blockHash: string;
  readonly blockNumber: string | number;
  readonly gasUsed: string | number;
  readonly transactionHash?: string | undefined;
  readonly [key: string]: unknown;
}

export type ProviderEventListener = (...args: unknown[]) => void;

export class ProviderRpcError extends Error {
  readonly code: number;

  constructor(message: string, code: number) {
    super(message);
    this.name = "ProviderRpcError";
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isEIP712TypedData(value: unknown): value is EIP712TypedData {
  return (
    isRecord(value) &&
    isRecord(value.domain) &&
    isRecord(value.types) &&
    isRecord(value.message)
  );
}

function defaultBlockParam(value: unknown): unknown {
  return value === undefined ? "latest" : value;
}

function returnFullTxObjectParam(value: unknown): unknown {
  return value === undefined ? false : value;
}

function blockNumberToHex(value: unknown): unknown {
  return typeof value === "number" && Number.isInteger(value)
    ? numberToHex(value)
    : value;
}

function toLowerCaseIfString(value: unknown): unknown {
  return typeof value === "string" ? value.toLowerCase() : value;
}

function normalizeParams(
  params: readonly unknown[] | Record<string, unknown> | undefined,
): readonly unknown[] {
  return Array.isArray(params) ? params : [];
}

function extractSignature(data: unknown): string {
  if (isRecord(data) && typeof data.signature === "string" && data.signature) {
    return data.signature;
  }
  return "0x";
}

function parseGasValue(gas: unknown): number | undefined {
  if (typeof gas === "number" && Number.isFinite(gas)) {
    return gas;
  }
  if (typeof gas === "string" && gas.length > 0) {
    const parsed = gas.startsWith("0x")
      ? Number.parseInt(gas, 16)
      : Number.parseInt(gas, 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * Minimal zero-dependency EIP-1193 provider backed by `SafeCommunicator`.
 */
export class SafeAppsProvider {
  private readonly safeAddressValue: Address;
  private readonly safeChainId: number;
  private readonly safeMetadata: SafeInfo & { readonly safeAddress: Address };
  private readonly communicator: SafeCommunicator;
  private readonly submittedTxs = new Map<string, SubmittedSafeTransaction>();
  private readonly listeners = new Map<string, Set<ProviderEventListener>>();
  private readonly interactiveTimeoutMs: number;

  constructor(
    safe: SafeInfo,
    communicator: SafeCommunicator,
    options?: { readonly interactiveTimeoutMs?: number | undefined },
  ) {
    if (!safe || typeof safe.safeAddress !== "string") {
      throw new Error("Invalid Safe info: missing safeAddress");
    }
    if (!Number.isSafeInteger(safe.chainId) || safe.chainId <= 0) {
      throw new Error(`Invalid Safe chainId: ${String(safe.chainId)}`);
    }

    // Validate and checksum the Safe address via viem's getAddress.
    this.safeAddressValue = getAddress(safe.safeAddress);
    this.safeChainId = safe.chainId;
    this.safeMetadata = Object.freeze({
      ...safe,
      safeAddress: this.safeAddressValue,
      chainId: this.safeChainId,
    });
    this.communicator = communicator;
    this.interactiveTimeoutMs =
      options?.interactiveTimeoutMs ?? INTERACTIVE_REQUEST_TIMEOUT_MS;
  }

  get chainId(): number {
    return this.safeChainId;
  }

  get safeAddress(): Address {
    return this.safeAddressValue;
  }

  get safeInfo(): SafeInfo & { readonly safeAddress: Address } {
    return this.safeMetadata;
  }

  on(event: string, listener: ProviderEventListener): this {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return this;
  }

  removeListener(event: string, listener: ProviderEventListener): this {
    const set = this.listeners.get(event);
    if (set) {
      set.delete(listener);
      if (set.size === 0) {
        this.listeners.delete(event);
      }
    }
    return this;
  }

  off(event: string, listener: ProviderEventListener): this {
    return this.removeListener(event, listener);
  }

  protected emit(event: string, ...args: unknown[]): boolean {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return false;
    for (const listener of Array.from(set)) {
      listener(...args);
    }
    return true;
  }

  async connect(): Promise<void> {
    this.emit("connect", { chainId: numberToHex(this.safeChainId) });
  }

  async disconnect(): Promise<void> {
    this.emit(
      "disconnect",
      new ProviderRpcError("Safe provider disconnected", 4900),
    );
    this.destroy();
  }

  destroy(): void {
    this.communicator.destroy();
    this.submittedTxs.clear();
    this.listeners.clear();
  }

  private assertMatchesSafeAddress(
    address: unknown,
    errorMessage: string,
  ): void {
    if (typeof address !== "string") {
      throw new ProviderRpcError(errorMessage, -32602);
    }
    let normalized: Address;
    try {
      normalized = getAddress(address);
    } catch {
      throw new ProviderRpcError(errorMessage, -32602);
    }
    if (normalized !== this.safeAddressValue) {
      throw new ProviderRpcError(errorMessage, -32602);
    }
  }

  private async rpcCall<T = unknown>(
    call: string,
    params: readonly unknown[] = [],
  ): Promise<T> {
    const response = await this.communicator.send<T>("rpcCall", {
      call,
      params,
    });
    return response.data;
  }

  private async resolveSafeTxHash(requestedHash: string): Promise<string> {
    try {
      const response = await this.communicator.send<GatewayTransactionDetails>(
        "getTxBySafeTxHash",
        { safeTxHash: requestedHash },
      );
      if (
        isRecord(response.data) &&
        typeof response.data.txHash === "string" &&
        response.data.txHash.length > 0
      ) {
        return response.data.txHash;
      }
    } catch {
      // Fall back to treating the requested hash as a regular on-chain tx hash.
    }
    return requestedHash;
  }

  private cacheSubmittedTx(
    safeTxHash: string,
    tx: SubmittedSafeTransaction,
  ): void {
    if (this.submittedTxs.size >= MAX_SUBMITTED_TX_CACHE) {
      const oldestKey = this.submittedTxs.keys().next().value;
      if (oldestKey !== undefined) {
        this.submittedTxs.delete(oldestKey);
      }
    }
    this.submittedTxs.set(safeTxHash, tx);
  }

  async request(request: EIP1193RequestArguments): Promise<unknown> {
    const { method } = request;
    const params = normalizeParams(request.params);

    switch (method) {
      case "eth_accounts":
      case "eth_requestAccounts":
        return [getAddress(this.safeAddressValue)];

      case "eth_chainId":
        return numberToHex(this.safeChainId);

      case "net_version":
        return String(this.safeChainId);

      case "personal_sign": {
        const [message, address] = params;
        if (typeof message !== "string") {
          throw new ProviderRpcError(
            "The address or message hash is invalid",
            -32602,
          );
        }
        this.assertMatchesSafeAddress(
          address,
          "The address or message hash is invalid",
        );
        const response = await this.communicator.send(
          "signMessage",
          { message },
          { timeoutMs: this.interactiveTimeoutMs },
        );
        return extractSignature(response.data);
      }

      case "eth_sign": {
        const [address, messageHash] = params;
        if (typeof messageHash !== "string" || !messageHash.startsWith("0x")) {
          throw new ProviderRpcError(
            "The address or message hash is invalid",
            -32602,
          );
        }
        this.assertMatchesSafeAddress(
          address,
          "The address or message hash is invalid",
        );
        const response = await this.communicator.send(
          "signMessage",
          { message: messageHash },
          { timeoutMs: this.interactiveTimeoutMs },
        );
        return extractSignature(response.data);
      }

      case "eth_signTypedData":
      case "eth_signTypedData_v4": {
        const [address, rawTypedData] = params;
        this.assertMatchesSafeAddress(address, "The address is invalid");
        let parsedTypedData: unknown = rawTypedData;
        if (typeof rawTypedData === "string") {
          try {
            parsedTypedData = JSON.parse(rawTypedData);
          } catch {
            throw new ProviderRpcError("Invalid typed data JSON", -32602);
          }
        }
        if (!isEIP712TypedData(parsedTypedData)) {
          throw new ProviderRpcError("Invalid typed data", -32602);
        }
        const response = await this.communicator.send(
          "signTypedMessage",
          { typedData: parsedTypedData },
          { timeoutMs: this.interactiveTimeoutMs },
        );
        return extractSignature(response.data);
      }

      case "eth_sendTransaction": {
        const rawTx = params[0];
        if (!isRecord(rawTx) || typeof rawTx.to !== "string" || !rawTx.to) {
          throw new ProviderRpcError(
            "Invalid transaction parameters: missing recipient address",
            -32602,
          );
        }

        const value =
          rawTx.value !== undefined &&
          rawTx.value !== null &&
          rawTx.value !== ""
            ? String(rawTx.value)
            : "0";
        const data =
          typeof rawTx.data === "string" && rawTx.data.length > 0
            ? rawTx.data
            : "0x";
        const safeTxGas = parseGasValue(rawTx.gas);

        const tx: SafeTransactionRequest = {
          ...rawTx,
          to: rawTx.to,
          value,
          data,
          ...(safeTxGas !== undefined ? { gas: safeTxGas } : {}),
        };

        const response = await this.communicator.send<{
          readonly safeTxHash: string;
        }>(
          "sendTransactions",
          {
            txs: [tx],
            params: { safeTxGas },
          },
          { timeoutMs: this.interactiveTimeoutMs },
        );

        const safeTxHash = response.data?.safeTxHash;
        if (typeof safeTxHash !== "string" || safeTxHash.length === 0) {
          throw new Error("Safe did not return a valid safeTxHash");
        }

        this.cacheSubmittedTx(safeTxHash, {
          from: this.safeAddressValue,
          hash: safeTxHash,
          gas: 0,
          gasPrice: "0x00",
          nonce: 0,
          input: data,
          value,
          to: rawTx.to,
          blockHash: null,
          blockNumber: null,
          transactionIndex: null,
        });

        return safeTxHash;
      }

      case "eth_getTransactionByHash": {
        const requestedHash = params[0];
        if (typeof requestedHash !== "string" || requestedHash.length === 0) {
          throw new ProviderRpcError("Invalid transaction hash", -32602);
        }

        const resolvedHash = await this.resolveSafeTxHash(requestedHash);
        const cached = this.submittedTxs.get(resolvedHash);
        if (cached) {
          return cached;
        }

        const tx = await this.rpcCall<Record<string, unknown> | null>(
          "eth_getTransactionByHash",
          [resolvedHash],
        );
        if (tx && isRecord(tx)) {
          return { ...tx, hash: requestedHash };
        }
        return tx;
      }

      case "eth_getTransactionReceipt": {
        const requestedHash = params[0];
        if (typeof requestedHash !== "string" || requestedHash.length === 0) {
          throw new ProviderRpcError("Invalid transaction hash", -32602);
        }

        const resolvedHash = await this.resolveSafeTxHash(requestedHash);
        const receipt = await this.rpcCall<Record<string, unknown> | null>(
          "eth_getTransactionReceipt",
          [resolvedHash],
        );
        if (receipt && isRecord(receipt)) {
          return { ...receipt, transactionHash: requestedHash };
        }
        return receipt;
      }

      case "eth_blockNumber": {
        const block = await this.rpcCall<{ readonly number?: string } | null>(
          "eth_getBlockByNumber",
          ["latest", false],
        );
        if (!block || typeof block.number !== "string") {
          throw new Error("Failed to fetch latest block number");
        }
        return block.number;
      }

      case "eth_call":
        return this.rpcCall("eth_call", [
          params[0],
          defaultBlockParam(params[1]),
        ]);

      case "eth_getBalance":
        return this.rpcCall("eth_getBalance", [
          toLowerCaseIfString(params[0]),
          defaultBlockParam(params[1]),
        ]);

      case "eth_getCode":
        return this.rpcCall("eth_getCode", [
          toLowerCaseIfString(params[0]),
          defaultBlockParam(params[1]),
        ]);

      case "eth_getTransactionCount":
        return this.rpcCall("eth_getTransactionCount", [
          toLowerCaseIfString(params[0]),
          defaultBlockParam(params[1]),
        ]);

      case "eth_getStorageAt":
        return this.rpcCall("eth_getStorageAt", [
          toLowerCaseIfString(params[0]),
          blockNumberToHex(params[1]),
          defaultBlockParam(params[2]),
        ]);

      case "eth_getBlockByNumber":
        return this.rpcCall("eth_getBlockByNumber", [
          blockNumberToHex(params[0]),
          returnFullTxObjectParam(params[1]),
        ]);

      case "eth_getBlockByHash":
        return this.rpcCall("eth_getBlockByHash", [
          params[0],
          returnFullTxObjectParam(params[1]),
        ]);

      case "eth_estimateGas":
        return this.rpcCall("eth_estimateGas", [params[0]]);

      case "eth_gasPrice":
        return this.rpcCall("eth_gasPrice", []);

      case "eth_getLogs":
        return this.rpcCall("eth_getLogs", [params[0]]);

      case "safe_setSettings":
        return this.rpcCall("safe_setSettings", [params[0]]);

      case "wallet_getPermissions": {
        const response = await this.communicator.send(
          "wallet_getPermissions",
          undefined,
        );
        return response.data;
      }

      case "wallet_requestPermissions": {
        const permissions = params[0];
        if (
          !Array.isArray(permissions) ||
          permissions.length === 0 ||
          !permissions.every(
            (entry) =>
              isRecord(entry) &&
              Object.keys(entry).length > 0 &&
              Object.keys(entry).every((key) =>
                RESTRICTED_PERMISSION_METHODS.has(key),
              ),
          )
        ) {
          throw new ProviderRpcError("Permissions request is invalid", 4001);
        }
        const response = await this.communicator.send(
          "wallet_requestPermissions",
          permissions,
          { timeoutMs: this.interactiveTimeoutMs },
        );
        return response.data;
      }

      case "wallet_getCapabilities":
        return {
          [numberToHex(this.safeChainId)]: {
            atomicBatch: {
              supported: true,
            },
          },
        };

      case "wallet_sendCalls": {
        const rawSendCalls = params[0];
        if (!isRecord(rawSendCalls)) {
          throw new ProviderRpcError("Invalid wallet_sendCalls params", -32602);
        }

        const sendCalls = rawSendCalls as unknown as SendCallsRequest;
        const expectedChainHex = numberToHex(this.safeChainId);
        if (
          typeof sendCalls.chainId !== "string" ||
          sendCalls.chainId.toLowerCase() !== expectedChainHex
        ) {
          throw new Error(`Safe is not on chain ${String(sendCalls.chainId)}`);
        }

        if (sendCalls.from !== undefined) {
          this.assertMatchesSafeAddress(sendCalls.from, "Invalid from address");
        }

        if (!Array.isArray(sendCalls.calls) || sendCalls.calls.length === 0) {
          throw new ProviderRpcError("No calls provided", -32602);
        }

        const txs = sendCalls.calls.map((call, index) => {
          if (!isRecord(call) || typeof call.to !== "string" || !call.to) {
            throw new Error(`Invalid call #${index}: missing "to" field`);
          }
          return {
            to: call.to,
            data: typeof call.data === "string" ? call.data : "0x",
            value: typeof call.value === "string" ? call.value : "0x0",
          };
        });

        const response = await this.communicator.send<{
          readonly safeTxHash: string;
        }>(
          "sendTransactions",
          { txs },
          { timeoutMs: this.interactiveTimeoutMs },
        );

        const safeTxHash = response.data?.safeTxHash;
        if (typeof safeTxHash !== "string" || safeTxHash.length === 0) {
          throw new Error("Safe did not return a valid safeTxHash");
        }

        const result: SendCallsResult = { id: safeTxHash };
        return result;
      }

      case "wallet_getCallsStatus": {
        const safeTxHash = params[0];
        if (typeof safeTxHash !== "string" || safeTxHash.length === 0) {
          throw new ProviderRpcError("Invalid call batch id", -32602);
        }

        const txResponse =
          await this.communicator.send<GatewayTransactionDetails>(
            "getTxBySafeTxHash",
            { safeTxHash },
          );
        const tx = txResponse.data;
        const status = CALL_STATUS_BY_TX_STATUS[tx.txStatus] ?? 100;

        const baseResult: GetCallsStatusResult = {
          version: "1.0",
          id: safeTxHash,
          chainId: numberToHex(this.safeChainId),
          status,
        };

        if (!tx.txHash) {
          return baseResult;
        }

        const receipt = await this.rpcCall<RpcReceipt | null>(
          "eth_getTransactionReceipt",
          [tx.txHash],
        );
        if (!receipt) {
          return baseResult;
        }

        const callCount =
          tx.txData?.dataDecoded?.method !== "multiSend"
            ? 1
            : (tx.txData.dataDecoded.parameters?.[0]?.valueDecoded?.length ??
              1);

        const receiptEntry: CallReceipt = {
          logs: receipt.logs,
          status: numberToHex(tx.txStatus === "SUCCESS" ? 1 : 0),
          blockHash: receipt.blockHash,
          blockNumber: numberToHex(Number(receipt.blockNumber)),
          gasUsed: numberToHex(Number(receipt.gasUsed)),
          transactionHash: tx.txHash,
        };

        const result: GetCallsStatusResult = {
          ...baseResult,
          receipts: Array.from({ length: callCount }, () => receiptEntry),
        };
        return result;
      }

      case "wallet_showCallsStatus":
        throw new ProviderRpcError(`"${method}" not supported`, 4200);

      default:
        throw new ProviderRpcError(`"${method}" not implemented`, 4200);
    }
  }
}
