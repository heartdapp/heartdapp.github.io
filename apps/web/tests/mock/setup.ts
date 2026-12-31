import { readFileSync } from "node:fs";
import { connect } from "@wagmi/core";
import type { Address, Hash } from "viem";
import { type ChainId, openLab } from "../../mock-chains/lab";
import { DEMO_ACCOUNT } from "../../src/lib/demo";
import { type SavedChain, savedSource } from "../../src/mock/chain";
import { createMockConfig } from "../../src/mock/config";

const read = (path: string) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

/** Both mock chains as the page starts them, and a list of all they were asked for that isn't in the copies. */
export async function openCopies() {
  const missing: string[] = [];
  const open = (chainId: ChainId) => {
    const saved: SavedChain = read(`../../src/mock/state/${chainId}.json`);
    const empty: Record<Address, Hash[]> = read(
      `../../mock-chains/empty-${chainId}.json`,
    );
    return openLab(
      chainId,
      savedSource(saved, (address, slot) => {
        if (!slot || !empty[address]?.includes(slot))
          missing.push([chainId, address, slot].join(" "));
      }),
    );
  };
  const labs = { 1: await open(1), 369: await open(369) };
  const config = createMockConfig(DEMO_ACCOUNT, {
    1: labs[1].chain.request,
    369: labs[369].chain.request,
  });
  const [connector] = config.connectors;
  if (!connector) throw new Error("No wallet");
  await connect(config, { connector });
  return { labs, config, missing };
}
