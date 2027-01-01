import { readFileSync } from "node:fs";
import {
  type Abi,
  type Address,
  type ContractFunctionArgs,
  type ContractFunctionName,
  createPublicClient,
  createWalletClient,
  custom,
  type Hash,
  type Hex,
  keccak256,
  numberToHex,
  type TransactionReceipt,
} from "viem";
import { BLOCK_SECONDS } from "../src/lib/bridge";
import {
  type MockChain,
  type StateSource,
  startChain,
  word,
} from "../src/mock/chain";

export type ChainId = 1 | 369;

let engine: WebAssembly.Module | undefined;

export const loadEngine = (): WebAssembly.Module => {
  engine ??= new WebAssembly.Module(
    readFileSync(new URL(import.meta.resolve("@heartdapp/mock-evm/zevm.wasm"))),
  );
  return engine;
};

/** A mock chain, with what it takes to prepare and check one. */
export async function openLab(chainId: ChainId, source: StateSource) {
  const chain: MockChain = await startChain(chainId, source, loadEngine());
  const transport = custom(chain, { retryCount: 0 });
  const client = createPublicClient({ transport, cacheTime: 0 });
  const wallet = createWalletClient({ transport });
  const ask = (method: string, ...params: unknown[]) =>
    chain.request({ method, params });

  return {
    chainId,
    chain,
    client,
    ask,
    async read(address: Address, slot: bigint) {
      return BigInt(
        (await ask("eth_getStorageAt", address, word(slot), "latest")) as Hex,
      );
    },
    write: (address: Address, slot: bigint, value: bigint) =>
      ask("anvil_setStorageAt", address, word(slot), word(value)),
    /** Calls a contract as anyone, such as the owner of an NFT. */
    async send<
      const abi extends Abi,
      name extends ContractFunctionName<abi, "nonpayable" | "payable">,
    >(
      from: Address,
      address: Address,
      abi: abi,
      functionName: name,
      args: ContractFunctionArgs<abi, "nonpayable" | "payable", name>,
    ): Promise<TransactionReceipt> {
      await ask("anvil_setBalance", from, numberToHex(10n ** 24n));
      const call = { account: from, address, abi, functionName, args };
      // Says why a call would fail, which a transaction doesn't.
      await client.simulateContract(call as never);
      // A contract, such as a pool with tokens to give, can't send one. It isn't one for a moment.
      const code = await client.getCode({ address: from });
      if (code) await ask("anvil_setCode", from, "0x");
      let hash: Hash;
      try {
        hash = await wallet.writeContract({
          ...call,
          chain: null,
        } as never);
      } finally {
        if (code) await ask("anvil_setCode", from, code);
      }
      const receipt = await client.getTransactionReceipt({ hash });
      if (receipt.status !== "success")
        throw new Error(`${functionName} failed`);
      return receipt;
    },
    /** At the pace of the real chain, or with a custom block interval in seconds. */
    mine: (blocks: number, interval = BLOCK_SECONDS[chainId]) =>
      ask("anvil_mine", numberToHex(blocks), numberToHex(interval)),
    async skipDays(days: number) {
      const { timestamp } = await client.getBlock();
      await ask(
        "evm_setNextBlockTimestamp",
        numberToHex(timestamp + BigInt(days) * 86_400n),
      );
      await ask("anvil_mine", "0x1");
    },
    /** Runs something, and then undoes it. */
    async trying<Result>(run: () => Promise<Result>) {
      const id = await ask("evm_snapshot");
      try {
        return await run();
      } finally {
        await ask("evm_revert", id);
      }
    },
    /** Everything that is different here from the chain it started from. */
    async changes() {
      const dump = (await ask("anvil_dumpState")) as Hex;
      const { accounts } = JSON.parse(
        Buffer.from(dump.slice(2), "hex").toString(),
      );
      return accounts as Record<
        Address,
        { balance: Hex; nonce: number; code: Hex; storage: Record<Hash, Hex> }
      >;
    },
  };
}

export type Lab = Awaited<ReturnType<typeof openLab>>;

/** Where Solidity keeps the items of a list. */
export const listStart = (slot: Hash) => BigInt(keccak256(slot));
