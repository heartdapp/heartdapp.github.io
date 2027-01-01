import { getTransactionReceipt, sendTransaction } from "@wagmi/core";
import type { Hash } from "viem";
import { expect, it } from "vitest";
import { openCopies } from "./setup";

it("puts everything sent since the last block in the next one", async () => {
  const { labs, config } = await openCopies();
  await Promise.all(
    ([1, 369] as const).map(async (chainId) => {
      const { ask, client } = labs[chainId];
      await ask("evm_setAutomine", false);
      const before = await client.getBlockNumber();
      const hashes: Hash[] = [];
      for (const value of [1n, 2n, 3n])
        hashes.push(
          await sendTransaction(config, {
            chainId,
            to: "0x000000000000000000000000000000000000dEaD",
            value,
          }),
        );
      expect(await client.getBlockNumber()).toBe(before);
      await ask("evm_mine");
      for (const hash of hashes)
        expect(
          await getTransactionReceipt(config, { chainId, hash }),
        ).toMatchObject({ status: "success", blockNumber: before + 1n });
    }),
  );
}, 60_000);
