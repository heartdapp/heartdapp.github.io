import {
  type Config,
  getConnection,
  readContract,
  simulateContract,
  switchChain,
  writeContract,
} from "@wagmi/core";
import { type Address, erc20Abi } from "viem";
import { type ChainId, confirmTransaction } from "./transfer";

/** Moves the wallet to a chain, unless it is there already. */
export async function switchTo(config: Config, chainId: ChainId) {
  if (getConnection(config).chainId !== chainId)
    await switchChain(config, { chainId });
}

/** What the wallet is asked for before a contract can take a token. */
export type AllowStep = "allow" | "allowing";

export interface Allowance {
  chainId: ChainId;
  token: Address;
  /** The contract that takes it. */
  spender: Address;
  amount: bigint;
}

const READS = 6;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Lets a contract take one amount of a token and no more, unless it already may. */
export async function allow(
  config: Config,
  account: Address,
  { chainId, token, spender, amount }: Allowance,
  onStep: (step: AllowStep) => void,
) {
  const isAllowed = async () =>
    (await readContract(config, {
      chainId,
      address: token,
      abi: erc20Abi,
      functionName: "allowance",
      args: [account, spender],
    })) >= amount;
  if (await isAllowed()) return;

  onStep("allow");
  const { request, result } = await simulateContract(config, {
    account,
    chainId,
    address: token,
    abi: erc20Abi,
    functionName: "approve",
    args: [spender, amount],
  });
  if (!result) throw new Error("Approval refused");
  await switchTo(config, chainId);
  const hash = await writeContract(config, request);
  onStep("allowing");
  await confirmTransaction(config, { chainId, hash }, () => {});
  // The next endpoint asked can be a block behind. Some wallets also let people lower the amount.
  for (let reads = 1; !(await isAllowed()); reads += 1) {
    if (reads === READS) throw new Error("Not enough was approved");
    await wait(2_000);
  }
}
