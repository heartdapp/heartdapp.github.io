import type { Hash } from "viem";

/** Lists every transaction sent on a mock chain. Real ones have no such method. */
export const SENT_METHOD = "mock_sentTransactions";

export type RpcObject = Record<string, unknown>;

/** A transaction as a chain tells of it, and the block it is in. */
export interface SentTransaction {
  hash: Hash;
  transaction: RpcObject;
  receipt: RpcObject;
  block: RpcObject;
}
