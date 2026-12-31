import { createWalletClient, custom, numberToHex, parseAbi } from "viem";
import { HEX } from "../lib/stake-reads";
import type { MockChain } from "./chain";
import { MOCK_VALIDATORS } from "./validators";

export const storeDayAbi = parseAbi([
  "function dailyDataUpdate(uint256 beforeDay)",
]);

const STORE_DAY_BALANCE = numberToHex(10n ** 21n);

/** Has HEX store what the days that are over paid. Whoever uses HEX first on a day does that on the real chains. */
export async function storeDay(chain: MockChain) {
  const [account] = MOCK_VALIDATORS;
  if (!account) return;
  await chain.request({
    method: "anvil_setBalance",
    params: [account, STORE_DAY_BALANCE],
  });
  await chain.request({
    method: "anvil_setCode",
    params: [account, "0x"],
  });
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
