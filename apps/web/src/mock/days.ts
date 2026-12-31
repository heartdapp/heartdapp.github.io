import { createWalletClient, custom, parseAbi } from "viem";
import { HEX } from "../lib/stake-reads";
import type { MockChain } from "./chain";
import { MOCK_VALIDATORS } from "./validators";

export const storeDayAbi = parseAbi([
  "function dailyDataUpdate(uint256 beforeDay)",
]);

/** Has HEX store what the days that are over paid. Whoever uses HEX first on a day does that on the real chains. */
export async function storeDay(chain: MockChain) {
  const [account] = MOCK_VALIDATORS;
  if (!account) return;
  await createWalletClient({
    transport: custom(chain, { retryCount: 0 }),
  }).writeContract({
    account,
    chain: null,
    address: HEX,
    abi: storeDayAbi,
    functionName: "dailyDataUpdate",
    args: [0n],
  });
}
