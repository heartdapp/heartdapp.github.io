import { mkdirSync, writeFileSync } from "node:fs";
import { contracts } from "@heartican/contracts";
import { connect } from "@wagmi/core";
import { type Address, type Hash, type Hex, numberToHex } from "viem";
import { DEMO_ACCOUNT } from "../src/lib/demo";
import {
  HEX_ADDRESS,
  hexDaySlots,
  type SavedAccount,
  type SavedChain,
  word,
} from "../src/mock/chain";
import { createMockConfig } from "../src/mock/config";
import type { SentTransaction } from "../src/mock/sent";
import { PARTS, tryEverything } from "./everything";
import { type ChainId, type Lab, openLab } from "./lab";
import { type Recorder, record } from "./recorder";
import { fillWallet } from "./wallet";

/*
 * Makes the copies that Demo starts from. Run it with `bun run mock:build`, which takes a few minutes. It
 * reads the real chains, fills the demo wallet, and then tries everything the site can do, so that every
 * piece of storage any of it touches ends up in the copy.
 */

const OUT = new URL("../src/mock/state/", import.meta.url);
const blocks = process.argv.slice(2).map(BigInt);
const chainIds = [1, 369] as const;

const recorders = Object.fromEntries(
  await Promise.all(
    chainIds.map(async (id, index) => [id, await record(id, blocks[index])]),
  ),
) as Record<ChainId, Recorder>;
const save = () => {
  for (const id of chainIds) recorders[id].save();
};
process.on("exit", save);

const labs = Object.fromEntries(
  await Promise.all(
    chainIds.map(async (id) => [id, await openLab(id, recorders[id].source)]),
  ),
) as Record<ChainId, Lab>;
const config = createMockConfig(DEMO_ACCOUNT, {
  1: labs[1].chain.request,
  369: labs[369].chain.request,
});
const [connector] = config.connectors;
if (!connector) throw new Error("No wallet");
await connect(config, { connector });

console.log("Filling the wallet");
const sent = await fillWallet(labs, config);
save();

// What every contract in the list is made of, whether or not anything here calls it.
for (const id of chainIds)
  for (const { address } of contracts.filter(({ chainId }) => chainId === id))
    await recorders[id].source.code(address);

const changes = {
  1: await labs[1].changes(),
  369: await labs[369].changes(),
};
const starts = {
  1: await labs[1].ask("eth_getBlockByNumber", "latest", false),
  369: await labs[369].ask("eth_getBlockByNumber", "latest", false),
} as Record<ChainId, SavedChain["block"]>;

console.log("Trying everything");
const problems: string[] = [];
for (const part of PARTS)
  problems.push(...(await tryEverything(part, labs, config, console.log)));
save();
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}

mkdirSync(OUT, { recursive: true });
for (const id of chainIds) {
  const { codes, accounts, slots, hexDays } = recorders[id];
  const changed = changes[id];
  const known: Hex[] = [];
  const place = (code: Hex) => {
    if (!known.includes(code)) known.push(code);
    return known.indexOf(code);
  };
  const days = hexDaySlots(hexDays);
  const saved: Record<Address, SavedAccount> = {};
  /** Read, and empty. Only the tests need these, to tell them from what was never read. */
  const empty: Record<Address, Hex[]> = {};
  const addresses = new Set([
    ...Object.keys(codes),
    ...Object.keys(accounts),
    ...Object.keys(changed),
  ] as Address[]);
  for (const address of [...addresses].sort()) {
    const after = changed[address];
    const code = after?.code ?? codes[address] ?? "0x";
    const balance = after?.balance ?? accounts[address]?.balance ?? "0x0";
    const nonce = after ? numberToHex(after.nonce) : accounts[address]?.nonce;
    const storage: Record<Hex, Hex> = {};
    const all = { ...slots[address], ...after?.storage };
    for (const [slot, value] of Object.entries(all).sort() as [Hash, Hex][]) {
      if (address === HEX_ADDRESS && days[slot] === word(value)) continue;
      if (BigInt(value) === 0n) {
        empty[address] ??= [];
        empty[address].push(slot);
      } else storage[slot] = numberToHex(BigInt(value));
    }
    saved[address] = {
      ...(BigInt(balance) > 0n && { balance }),
      ...(nonce && BigInt(nonce) > 0n && { nonce }),
      ...(code !== "0x" && { code: place(code) }),
      ...(Object.keys(storage).length > 0 && { storage }),
    };
  }
  const { ask } = labs[id];
  const history = sent[id].map(async (hash): Promise<SentTransaction> => {
    const [transaction, receipt] = (await Promise.all([
      ask("eth_getTransactionByHash", hash),
      ask("eth_getTransactionReceipt", hash),
    ])) as SentTransaction["receipt"][];
    if (!transaction || !receipt) throw new Error(`${hash} is gone`);
    const block = await ask("eth_getBlockByNumber", receipt.blockNumber, false);
    return { hash, transaction, receipt, block: block as SavedChain["block"] };
  });
  const copy: SavedChain = {
    chainId: id,
    block: starts[id],
    codes: known,
    accounts: saved,
    hexDays,
    sent: await Promise.all(history),
  };
  const text = JSON.stringify(copy);
  writeFileSync(new URL(`${id}.json`, OUT), text);
  writeFileSync(
    new URL(`empty-${id}.json`, import.meta.url),
    JSON.stringify(empty),
  );
  console.log(
    id,
    `${(text.length / 1e6).toFixed(2)} MB`,
    addresses.size,
    "accounts",
  );
}
process.exit(0);
