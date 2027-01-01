import { readFileSync } from "node:fs";
import { type Call, show } from "@heartdapp/clear-signing";
import { connect } from "@wagmi/core";
import { type Address, type Hash, type Hex, hexToBigInt } from "viem";
import { type ChainId, type Lab, openLab } from "../../mock-chains/lab";
import { DEMO_ACCOUNT } from "../../src/lib/demo";
import { type SavedChain, savedSource } from "../../src/mock/chain";
import { createMockConfig } from "../../src/mock/config";

const read = (path: string) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

interface Sent {
  from: Address;
  to: Address;
  data?: Hex;
  value?: Hex;
}

/**
 * Both mock chains as the page starts them, a list of all they were asked for that isn't in the copies, and what
 * the wallet was asked to sign.
 */
export async function openCopies() {
  const missing: string[] = [];
  const sent: Call[] = [];
  const open = (chainId: ChainId) => {
    const saved: SavedChain = read(`../../src/mock/state/${chainId}.json`);
    const empty: Record<Address, Hash[]> = read(
      `../../mock-chains/empty-${chainId}.json`,
    );
    const emptySets: Partial<Record<Address, Set<Hash>>> = {};
    for (const [address, slots] of Object.entries(empty) as [Address, Hash[]][])
      emptySets[address] = new Set(slots);
    return openLab(
      chainId,
      savedSource(
        saved,
        (address, slot) => {
          if (!slot || !emptySets[address]?.has(slot))
            missing.push([chainId, address, slot].join(" "));
        },
        empty,
      ),
    );
  };
  const [ethereum, pulsechain] = await Promise.all([open(1), open(369)]);
  const labs = { 1: ethereum, 369: pulsechain };
  const listen =
    (chainId: ChainId): Lab["chain"]["request"] =>
    (request) => {
      if (request.method === "eth_sendTransaction") {
        const [{ value, ...call }] = request.params as [Sent];
        sent.push({
          ...call,
          chainId,
          value: value ? hexToBigInt(value) : 0n,
        });
      }
      return labs[chainId].chain.request(request);
    };
  const config = createMockConfig(DEMO_ACCOUNT, {
    1: listen(1),
    369: listen(369),
  });
  const [connector] = config.connectors;
  if (!connector) throw new Error("No wallet");
  await connect(config, { connector });
  return { labs, config, missing, sent };
}

/** What a wallet couldn't show of the transactions it was asked to sign, with the files of packages/clear-signing. */
export async function unclear(sent: Call[]): Promise<string[]> {
  if (!sent.length) return ["Nothing was sent"];
  const shown = await Promise.all(sent.map(show));
  return [...new Set(shown.flatMap(({ problems }) => problems))];
}
