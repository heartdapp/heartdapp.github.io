import {
  getBlock,
  getPublicClient,
  getTransaction,
  getTransactionReceipt,
} from "@wagmi/core";
import { type Address, type Hash, parseEventLogs } from "viem";
import type { Config } from "wagmi";
import {
  type BridgeTransfer,
  bridgeAbis,
  messageIn,
  toTransfer,
} from "../lib/bridge";
import type { ChainId } from "../lib/transfer";
import { tokensOn } from "../lib/valuation";
import { SENT_METHOD } from "./sent";

/** What an account sent over the mock bridge from one chain, newest first. No server keeps a list of these. */
export async function readMockHistory(
  config: Config,
  account: Address,
  from: ChainId,
): Promise<BridgeTransfer[]> {
  const on = { chainId: from } as const;
  const [hashes, now] = await Promise.all([
    getPublicClient(config, on)?.request({
      method: SENT_METHOD as never,
    }) as Promise<Hash[]>,
    getBlock(config, on),
  ]);
  const transfers = await Promise.all(
    hashes.map(async (hash): Promise<BridgeTransfer[]> => {
      // It isn't in a block yet.
      const receipt = await getTransactionReceipt(config, {
        ...on,
        hash,
      }).catch(() => undefined);
      const message = receipt && messageIn(from, receipt.logs);
      if (receipt?.from.toLowerCase() !== account.toLowerCase() || !message)
        return [];
      const [started] = parseEventLogs({
        abi: bridgeAbis.homeOmnibridge,
        eventName: "TokensBridgingInitiated",
        logs: receipt.logs,
      });
      if (!started) return [];
      const [{ to }, { timestamp }] = await Promise.all([
        getTransaction(config, { ...on, hash }),
        getBlock(config, { ...on, blockNumber: receipt.blockNumber }),
      ]);
      const { token, value } = started.args;
      const listed = tokensOn(from).find(
        ({ address }) => address === token.toLowerCase(),
      );
      const transfer = toTransfer(from, {
        to,
        token,
        symbol: listed?.symbol ?? "",
        decimals: listed?.decimals ?? 18,
        amount: String(value),
        timestamp: String(timestamp),
        txHash: hash,
        messageId: message.id,
        encodedData: message.data,
      });
      // The mock chains' clock stands still between visits, so this goes by how long before now it was.
      const age = Number(now.timestamp - timestamp) * 1_000;
      return [{ ...transfer, sentAt: Date.now() - age }];
    }),
  );
  return transfers.flat().reverse();
}
