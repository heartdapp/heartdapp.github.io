import {
  InternalRpcError,
  UnknownRpcError,
  UserRejectedRequestError,
} from "viem";

/** EIP-1193 and CAIP-25 (WalletConnect) user rejection error codes. */
const REJECTED_CODES = new Set<number>([UserRejectedRequestError.code, 5000]);
const INTERNAL_RPC_CODE = -32603;

/** Rejection phrases used by wallets/SDKs that omit code 4001 (Coinbase WalletLink, Safe, WC). */
const REJECTION_MESSAGE =
  /\b(?:user\s+(?:rejected|denied|canceled|cancelled)|transaction\s+was\s+rejected|user\s+closed\s+modal|request\s+(?:rejected|canceled|cancelled)|rejected\s+the\s+request|connection\s+request\s+reset)\b/i;

function errorCode(value: unknown): number | undefined {
  if (!value || typeof value !== "object") return undefined;
  const code = (value as { code?: unknown }).code;
  return typeof code === "number" ? code : undefined;
}

function matchesRejectionMessage(value: unknown): boolean {
  if (typeof value === "string") return REJECTION_MESSAGE.test(value);
  if (!value || typeof value !== "object") return false;
  const { details, shortMessage, message } = value as {
    details?: unknown;
    shortMessage?: unknown;
    message?: unknown;
  };
  for (const text of [details, shortMessage, message]) {
    if (typeof text === "string" && REJECTION_MESSAGE.test(text)) return true;
  }
  return false;
}

/** Whether an error means that the person said no in their wallet. */
export function isDeclined(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current);
    if (current instanceof UserRejectedRequestError) return true;
    const code = errorCode(current);
    if (code !== undefined && REJECTED_CODES.has(code)) return true;
    const allowMessageMatch =
      current instanceof UnknownRpcError ||
      current instanceof InternalRpcError ||
      code === INTERNAL_RPC_CODE ||
      code === undefined;
    if (allowMessageMatch && matchesRejectionMessage(current)) return true;
    if (typeof current === "object" && "cause" in current) {
      current = (current as { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return false;
}
