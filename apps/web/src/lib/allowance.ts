import { type Config, readContract, simulateContract } from "@wagmi/core";
import { type Address, erc20Abi, type Hash, parseAbi } from "viem";
import { syncChainHead } from "./rescan";
import { type ChainId, confirmTransaction } from "./transfer";
import { switchTo, writeContract } from "./wallet";

/** What the wallet is asked for before a contract can take a token. */
export type AllowStep = "allow" | "allowing";

/** An amount of a token, or one NFT. */
export type Taken = { token: Address } & (
  | { amount: bigint }
  | { tokenId: bigint }
);

export type Allowance = Taken & {
  chainId: ChainId;
  /** The contract that takes it. */
  spender: Address;
};

export const nftAbi = parseAbi([
  "function getApproved(uint256 tokenId) view returns (address)",
  "function approve(address to, uint256 tokenId)",
]);

const READS = 6;
const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      done();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** Whether a contract may take it already, and how to ask for that. */
function approval(config: Config, account: Address, allowance: Allowance) {
  const { chainId, token, spender } = allowance;
  if ("tokenId" in allowance) {
    const nft = { chainId, address: token, abi: nftAbi } as const;
    const { tokenId } = allowance;
    return {
      isAllowed: async () =>
        (
          await readContract(config, {
            ...nft,
            functionName: "getApproved",
            args: [tokenId],
          })
        ).toLowerCase() === spender.toLowerCase(),
      approve: async (): Promise<() => Promise<Hash>> => {
        const { request } = await simulateContract(config, {
          ...nft,
          account,
          functionName: "approve",
          args: [spender, tokenId],
        });
        return () => writeContract(config, request);
      },
    };
  }
  const erc20 = { chainId, address: token, abi: erc20Abi } as const;
  const { amount } = allowance;
  return {
    isAllowed: async () =>
      (await readContract(config, {
        ...erc20,
        functionName: "allowance",
        args: [account, spender],
      })) >= amount,
    approve: async (): Promise<() => Promise<Hash>> => {
      const { request, result } = await simulateContract(config, {
        ...erc20,
        account,
        functionName: "approve",
        args: [spender, amount],
      });
      if (!result) throw new Error("Approval refused");
      return () => writeContract(config, request);
    },
  };
}

/**
 * Lets a contract take one amount of a token or one NFT and no more, unless it already may.
 * Returns `true` when an approval transaction was sent and confirmed, or `false` when already allowed.
 */
export async function allow(
  config: Config,
  account: Address,
  allowance: Allowance,
  onStep: (step: AllowStep) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  const { chainId } = allowance;
  const { isAllowed, approve } = approval(config, account, allowance);
  signal?.throwIfAborted();
  if (await isAllowed()) return false;

  signal?.throwIfAborted();
  onStep("allow");
  const send = await approve();
  signal?.throwIfAborted();
  await switchTo(config, chainId, account);
  signal?.throwIfAborted();
  const hash = await send();
  onStep("allowing");
  const confirmed = await confirmTransaction(
    config,
    { chainId, hash },
    () => {},
    {
      signal,
    },
  );
  await syncChainHead(config, chainId, confirmed.blockNumber, { signal });
  // Some wallets let people lower the amount, or an endpoint can still lag briefly.
  for (let reads = 1; ; reads += 1) {
    signal?.throwIfAborted();
    let allowed = false;
    let lastError: unknown;
    try {
      allowed = await isAllowed();
    } catch (error) {
      lastError = error;
    }
    if (allowed) return true;
    if (reads === READS) {
      throw lastError instanceof Error
        ? lastError
        : new Error("Not enough was approved");
    }
    await wait(2_000, signal);
  }
}
