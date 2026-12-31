import {
  type Abi,
  type AbiFunction,
  ContractFunctionExecutionError,
  createPublicClient,
  http,
  type PublicClient,
  parseAbi,
} from "viem";
import {
  type Address,
  type ChainId,
  type Contract,
  chains,
  getContract,
  getToken,
} from "../src/index.js";
import { MULTICALL3, rpcUrls } from "./onchain.js";

/*
 * Verified source shows what a contract does, not whose it is: anyone can deploy a verified token called HEX. This
 * finds out whether each one is the project's own. It starts from the tokens on CoinGecko's lists and on the projects'
 * own pages, and follows what those contracts say about others.
 */

/** Kept by CoinGecko, whose people review each token. Each is one file, without an API key. */
const LIST_URLS: Record<ChainId, string> = {
  1: "https://tokens.coingecko.com/ethereum/all.json",
  369: "https://tokens.coingecko.com/pulsechain/all.json",
};
const TIMEOUT_MS = 15_000;
const TRIES = 3;

/** The symbols on a list, by lowercase address. */
export type Listed = Map<string, string>;

/** What the contracts on one chain say about each other. */
export interface Links {
  /** The contracts that each one names, in its code or through a function. */
  names: Map<Address, Set<Address>>;
  /** Each bridge's other half, on the other chain. */
  partners: Map<Address, Address>;
  /** For each of the bridge's copies, the original on the other chain, and the bridge that says so. */
  copies: Map<Address, { original: Address; bridge: Address }>;
}

export interface Sources {
  listed: Partial<Record<ChainId, Listed>>;
  /** What is on each page that a contract is `listedOn`, in lowercase. */
  pages: Map<string, string>;
  links: Partial<Record<ChainId, Links>>;
}

const otherChain = (chainId: ChainId): ChainId => (chainId === 1 ? 369 : 1);
const keyOf = ({ chainId, address }: Pick<Contract, "chainId" | "address">) =>
  `${chainId}_${address}`;
/** What has a badge in the README. */
export const isToken = ({ type }: Contract) =>
  type === "erc20" || type === "erc721";
const isBridged = ({ chainId, address }: Contract) =>
  !!getToken(chainId, address)?.tags.includes("bridged");

/** PulseChain started as a copy of Ethereum, so what was on both then is one contract. */
const isSameCode = (a: Contract, b: Contract) =>
  a.codeHash === b.codeHash &&
  a.implementation === b.implementation &&
  a.implementationCodeHash === b.implementationCodeHash;

/** What confirms each contract that is known to be the project's own, by chain and address. */
export function findOrigins(
  contracts: Contract[],
  { listed, pages, links }: Sources,
): Map<string, string> {
  const origins = new Map<string, string>();
  const queue: Contract[] = [];
  const confirm = (contract: Contract | undefined, by: string) => {
    if (!contract || origins.has(keyOf(contract))) return;
    origins.set(keyOf(contract), by);
    queue.push(contract);
  };

  for (const contract of contracts.filter(isToken)) {
    const { chainId, address, listedOn } = contract;
    const symbol = contract.symbol ?? getToken(chainId, address)?.symbol;
    if (symbol && listed[chainId]?.get(address) === symbol.toUpperCase())
      confirm(contract, "on CoinGecko's list");
    if (listedOn && pages.get(listedOn)?.includes(address))
      confirm(contract, `on ${new URL(listedOn).host}`);
  }

  const byKey = new Map(contracts.map((one) => [keyOf(one), one]));
  // Each one that is confirmed can confirm others.
  for (const contract of queue) {
    const { chainId, address, name, type } = contract;
    const other = otherChain(chainId);
    const twin = byKey.get(keyOf({ chainId: other, address }));
    if (twin && isSameCode(contract, twin))
      confirm(twin, `the same contract as on ${chains[chainId].slug}`);
    // Anyone can make a pool, of any tokens.
    if (type === "pool") continue;
    for (const named of links[chainId]?.names.get(address) ?? [])
      confirm(
        byKey.get(keyOf({ chainId, address: named })),
        `${name} names it`,
      );
    const partner = links[chainId]?.partners.get(address);
    if (partner)
      confirm(
        byKey.get(keyOf({ chainId: other, address: partner })),
        `${name} on ${chains[chainId].slug} names it`,
      );
    // Its copies need the bridge and the original, whichever is confirmed last.
    for (const [id, vouches] of [
      [chainId, "bridge"],
      [other, "original"],
    ] as const) {
      for (const [copy, record] of links[id]?.copies ?? []) {
        if (record[vouches] !== address) continue;
        const bridge = { chainId: id, address: record.bridge };
        const original = {
          chainId: otherChain(id),
          address: record.original,
        };
        if (origins.has(keyOf(bridge)) && origins.has(keyOf(original)))
          confirm(
            byKey.get(keyOf({ chainId: id, address: copy })),
            "the bridge's copy",
          );
      }
    }
  }
  return origins;
}

/** Whether a token is the project's own, as far as the index knows. */
export function compareOrigin(
  contract: Contract,
  origin: string | undefined,
  links: Links | undefined,
): string[] {
  const problems: string[] = [];
  const { chainId, address, name } = contract;
  if (isBridged(contract) && links) {
    const record = links.copies.get(address);
    const original =
      record && getContract(otherChain(chainId), record.original);
    const expected = `${original?.name} from `;
    if (!record) problems.push("the bridge has no record of it");
    else if (!original || !name.startsWith(expected))
      problems.push(
        `the bridge says it is a copy of ${original?.name ?? record.original}`,
      );
  }
  if (!origin) problems.push("nothing confirms that it is the project's own");
  return problems;
}

/** Takes a few tries, because one that fails leaves tokens unchecked. */
async function read<T>(
  url: string,
  parse: (response: Response) => Promise<T>,
): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await parse(response);
    } catch (error) {
      if (tries === TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, tries * 1_000));
    }
  }
}

export const readList = (chainId: ChainId): Promise<Listed> =>
  read(LIST_URLS[chainId], async (response) =>
    parseList(chainId, await response.json()),
  );

export const readPage = (url: string): Promise<string> =>
  read(url, async (response) => (await response.text()).toLowerCase());

export function parseList(chainId: ChainId, answer: unknown): Listed {
  const { tokens } = answer as {
    tokens?: { chainId: number; address: string; symbol: string }[];
  };
  if (!tokens?.length) throw new Error("unexpected answer");
  return new Map(
    tokens
      .filter((token) => token.chainId === chainId)
      .map(({ address, symbol }) => [
        address.toLowerCase(),
        symbol.toUpperCase(),
      ]),
  );
}

const bridgeAbi = parseAbi([
  "function mediatorContractOnOtherSide() view returns (address)",
  "function nativeTokenAddress(address) view returns (address)",
]);
const lower = (value: unknown) => String(value ?? "").toLowerCase() as Address;
const isZero = (address: string) => /^(0x0*)?$/.test(address);

/** What to call to have a contract name others. TEAM and the reward buckets look tokens up by ticker. */
const questionsOf = (abi: Abi, tickers: string[]) =>
  abi
    .filter(
      (item): item is AbiFunction =>
        item.type === "function" &&
        item.outputs.length === 1 &&
        item.outputs[0]?.type === "address" &&
        (item.stateMutability === "view" || item.stateMutability === "pure") &&
        // That one is on the other chain.
        item.name !== "mediatorContractOnOtherSide",
    )
    .flatMap((item) => {
      const [input, ...rest] = item.inputs;
      if (!input) return [{ item, args: [] as string[] }];
      if (input.type !== "string" || rest.length > 0) return [];
      return tickers.map((ticker) => ({ item, args: [ticker] }));
    });

/** A call that failed is no answer. When the endpoint failed instead, nothing in the batch is. */
function answersOf(results: { result?: unknown; error?: Error }[]): unknown[] {
  return results.map(({ result, error }) => {
    if (
      error instanceof ContractFunctionExecutionError &&
      error.functionName.startsWith("aggregate")
    )
      throw error;
    return result;
  });
}

async function readLinksFrom(
  client: PublicClient,
  contracts: Contract[],
  abiOf: (contract: Contract) => Abi,
): Promise<Links> {
  const speakers = contracts.filter(({ type }) => type !== "pool");
  const bridges = speakers.filter(({ abi }) => /omnibridge$/i.test(abi));
  const copies = contracts.filter(isBridged);
  const tickers = contracts.flatMap(
    ({ chainId, address }) => getToken(chainId, address)?.symbol ?? [],
  );
  const questions = speakers.flatMap((contract) =>
    questionsOf(abiOf(contract), tickers).map((question) => ({
      contract,
      ...question,
    })),
  );
  const records = bridges.flatMap((bridge) =>
    copies.map((copy) => ({ bridge, copy })),
  );
  const options = { multicallAddress: MULTICALL3 } as const;
  const [named, partners, originals, codes] = await Promise.all([
    client
      .multicall({
        ...options,
        contracts: questions.map(({ contract, item, args }) => ({
          address: contract.address,
          abi: [item] as Abi,
          functionName: item.name,
          args,
        })),
      })
      .then(answersOf),
    client
      .multicall({
        ...options,
        contracts: bridges.map(({ address }) => ({
          address,
          abi: bridgeAbi,
          functionName: "mediatorContractOnOtherSide",
        })),
      })
      .then(answersOf),
    client
      .multicall({
        ...options,
        contracts: records.map(({ bridge, copy }) => ({
          address: bridge.address,
          abi: bridgeAbi,
          functionName: "nativeTokenAddress",
          args: [copy.address],
        })),
      })
      .then(answersOf),
    Promise.all(
      speakers.map(({ address, implementation }) =>
        client.getCode({ address: implementation ?? address }),
      ),
    ),
  ]);

  const names: Links["names"] = new Map(
    speakers.map(({ address }, index) => [
      address,
      new Set(
        contracts
          .map((one) => one.address)
          .filter(
            (one) => one !== address && codes[index]?.includes(one.slice(2)),
          ),
      ),
    ]),
  );
  named.forEach((answer, index) => {
    const by = questions[index]?.contract.address;
    const address = lower(answer);
    if (by && by !== address) names.get(by)?.add(address);
  });
  return {
    names,
    partners: new Map(
      bridges.flatMap(({ address }, index) => {
        const partner = lower(partners[index]);
        return isZero(partner) ? [] : [[address, partner] as const];
      }),
    ),
    copies: new Map(
      records.flatMap(({ bridge, copy }, index) => {
        const original = lower(originals[index]);
        return isZero(original)
          ? []
          : [[copy.address, { original, bridge: bridge.address }] as const];
      }),
    ),
  };
}

/** From the first endpoint that answers. The code itself is compared on both. */
export async function readLinks(
  chainId: ChainId,
  contracts: Contract[],
  abiOf: (contract: Contract) => Abi,
): Promise<Links> {
  let failure: unknown;
  for (const url of rpcUrls[chainId]) {
    const client = createPublicClient({
      transport: http(url, {
        batch: { batchSize: 20 },
        retryCount: 4,
        timeout: 8_000,
      }),
    });
    try {
      return await readLinksFrom(client, contracts, abiOf);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}
