import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { contracts } from "@heartdapp/contracts";
import { connect } from "@wagmi/core";
import { type Address, type Hash, type Hex, numberToHex } from "viem";
import { DEMO_ACCOUNT } from "../src/lib/demo";
import {
  HEX_ADDRESS,
  hexDaySlots,
  type SavedAccount,
  type SavedChain,
  type SimilarCode,
  word,
} from "../src/mock/chain";
import { createMockConfig } from "../src/mock/config";
import type { SentTransaction } from "../src/mock/sent";
import { PARTS, tryEverything } from "./everything";
import { type ChainId, type Lab, openLab } from "./lab";
import { type Recorder, readAhead, record } from "./recorder";
import { fillWallet } from "./wallet";

/*
 * Makes the copies that Demo starts from. Run it with `bun run mock:build`, which takes a while. It reads the
 * real chains, fills the demo wallet, and then tries everything the site can do, so that every piece of storage
 * any of it touches ends up in the copy. It starts itself once more for each part of everything, so that they
 * run at the same time.
 */

const OUT = new URL("../src/mock/state/", import.meta.url);
const {
  values: { part: only },
  positionals,
} = parseArgs({
  args: process.argv.slice(2),
  options: { part: { type: "string" } },
  allowPositionals: true,
});
const blocks = positionals.map(BigInt);
const chainIds = [1, 369] as const;

const recorders = Object.fromEntries(
  await Promise.all(
    chainIds.map(async (id, index) => [id, await record(id, blocks[index])]),
  ),
) as Record<ChainId, Recorder>;
const save = () => {
  for (const id of chainIds) recorders[id].save();
};

if (!only) {
  console.log("Reading what the last copies needed");
  await Promise.all(
    chainIds.map((id) => {
      const stateUrl = new URL(`../src/mock/state/${id}.json`, import.meta.url);
      const emptyUrl = new URL(`empty-${id}.json`, import.meta.url);
      if (!existsSync(stateUrl) || !existsSync(emptyUrl))
        return Promise.resolve();
      return readAhead(
        recorders[id],
        JSON.parse(readFileSync(stateUrl, "utf8")) as SavedChain,
        JSON.parse(readFileSync(emptyUrl, "utf8")),
      );
    }),
  );
  save();
}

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

if (!only) console.log("Filling the wallet");
const sent = await fillWallet(labs, config);

if (only) {
  const part = PARTS.find((one) => String(one) === only);
  if (!part) throw new Error(`No part ${only}`);
  // Record extra V3 tick headroom during snapshot builds so large post-unstake swaps stay covered.
  const problems = await tryEverything(part, labs, config, console.log, {
    v3ProbeUsd: 50_000,
  });
  const finish = () => {
    if (problems.length > 0) console.error(problems.join("\n"));
    process.exit(problems.length > 0 ? 1 : 0);
  };
  if (!process.send) finish();
  const read = chainIds.map((id) => {
    const { codes, accounts, slots } = recorders[id];
    return [id, { codes, accounts, slots }];
  });
  process.send?.(Object.fromEntries(read), finish);
  // Until it is sent.
  await new Promise(() => {});
}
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
const numbers = chainIds.map((id) =>
  String(BigInt(recorders[id].block.number as Hex)),
);
const went = await Promise.all(
  PARTS.map(async (part) => {
    const run = fork(fileURLToPath(import.meta.url), [
      ...numbers,
      `--part=${part}`,
    ]);
    run.on("message", (read) => {
      for (const id of chainIds)
        recorders[id].add((read as Record<ChainId, Recorder>)[id]);
    });
    const [code] = await once(run, "close");
    return code === 0;
  }),
);
save();
if (went.includes(false)) process.exit(1);

/** Pools of one kind only differ in the few numbers that each was made with. */
function shorten(codes: Hex[]): (Hex | SimilarCode)[] {
  return codes.map((code, index) => {
    for (const [like, other] of codes.slice(0, index).entries()) {
      if (other.length !== code.length) continue;
      const parts: SimilarCode["parts"] = [];
      let last = -1;
      for (let at = 0; at < code.length; at += 1) {
        const digit = code.charAt(at);
        if (digit === other.charAt(at)) continue;
        const part = parts.at(-1);
        // A few that are the same in between take less space than another part.
        if (part && at - last < 8) part[1] += code.slice(last + 1, at + 1);
        else parts.push([at, digit]);
        last = at;
      }
      if (JSON.stringify(parts).length < code.length / 10)
        return { like, parts };
    }
    return code;
  });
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
    codes: shorten(known),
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
