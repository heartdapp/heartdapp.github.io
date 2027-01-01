import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import {
  type Abi,
  type AbiFunction,
  ContractFunctionExecutionError,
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
  type Hash,
} from "../src/index.js";
import { readBoundedText } from "./explorers.js";
import {
  createRpcClient,
  MULTICALL3,
  mapInChunks,
  REQUIRED_ONCHAIN_OPERATORS,
  rpcUrls,
  WrongChainError,
} from "./onchain.js";

/*
 * Verified source shows what a contract does, not whose it is: anyone can deploy a verified token called HEX. This
 * finds out whether each one is the project's own. It starts from the tokens on CoinGecko's lists, the projects'
 * own pages, and pinned canonical infrastructure contracts, and follows what those contracts say about others.
 */

/** Kept by CoinGecko, whose people review each token. Each is one file, without an API key. */
const LIST_URLS: Record<ChainId, string> = {
  1: "https://tokens.coingecko.com/ethereum/all.json",
  369: "https://tokens.coingecko.com/pulsechain/all.json",
};
const TIMEOUT_MS = 15_000;
const TRIES = 3;
/** Maximum CoinGecko token list response size (25 MB). */
export const MAX_LIST_BYTES = 25 * 1024 * 1024;
/** Maximum project HTML page response size (5 MB). */
export const MAX_PAGE_BYTES = 5 * 1024 * 1024;

/** Thrown when a `listedOn` URL fails safety checks (non-HTTPS, redirect, private/SSRF IP). Always a hard failure. */
export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

/** Thrown when the two RPC operators disagree on contract links for a chain. Always a hard failure. */
export class LinksDisagreementError extends Error {
  readonly chainId: ChainId;
  readonly differences: string[];

  constructor(chainId: ChainId, differences: string[]) {
    super(
      `RPC operators disagree on ${chains[chainId].slug} links: ${differences[0] ?? "mismatch"}`,
    );
    this.name = "LinksDisagreementError";
    this.chainId = chainId;
    this.differences = differences;
  }
}

/**
 * Canonical root `type: "contract"` spenders/infrastructure not referenced by any public getter/bytecode on-chain.
 * All other `type: "contract"` entries (bridges, AMBs, fee managers, PulseChain HSI impl twin, TEAM distributor,
 * PulseChain DHCs, all 8 Reward Buckets, all 8 unverified Reward Distributors) MUST be confirmed
 * dynamically via on-chain links or pre-fork identical-codeHash twins.
 */
export const PINNED_CONTRACTS: Readonly<
  Record<string, { codeHash: Hash; by: string }>
> = {
  // Multicall3 (PulseChain twin confirmed by identical codeHash)
  "1_0xca11bde05977b3631167028862be2a173976ca11": {
    codeHash:
      "0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891",
    by: "pinned canonical Multicall3",
  },
  // Hedron HEXStakeInstance EIP-1167 implementation (private slot 0x0f in HEXStakeInstanceManager; PulseChain twin confirmed by identical codeHash)
  "1_0x64de999ce2fcbcf4f37ab16341de78ddf8722ad2": {
    codeHash:
      "0xeca79c396becff1109101261d9d697e5ce49d5b1616dc262b832edae2370a5c8",
    by: "pinned Hedron HEXStakeInstance implementation",
  },
  // Maximus Diamond Hands Clubs on Ethereum (PulseChain twins + all 8 Reward Buckets & 8 unverified Reward Distributors follow via on-chain links)
  "1_0x992678ad242230dd795107fee8b572e27083002a": {
    codeHash:
      "0x758090c187526fd5127eae1de755346057a87e19b75fdc96d14fcfad0b972ead",
    by: "pinned Maximus BASE Diamond Hands Club",
  },
  "1_0x7f343c25a6fd8ce5fac441cff22be3758ebe1e04": {
    codeHash:
      "0x758090c187526fd5127eae1de755346057a87e19b75fdc96d14fcfad0b972ead",
    by: "pinned Maximus TRIO Diamond Hands Club",
  },
  "1_0x4497f24bc4096053c3a5687a051732731b3f631b": {
    codeHash:
      "0x758090c187526fd5127eae1de755346057a87e19b75fdc96d14fcfad0b972ead",
    by: "pinned Maximus LUCKY Diamond Hands Club",
  },
  "1_0x196e5f240d26969cfef464e80c6e423620cc7e40": {
    codeHash:
      "0x758090c187526fd5127eae1de755346057a87e19b75fdc96d14fcfad0b972ead",
    by: "pinned Maximus DECI Diamond Hands Club",
  },
  // Canonical bridge routers & DEX routers / quoters
  "1_0x8ac4ae65b3656e26dc4e0e69108b392283350f55": {
    codeHash:
      "0x9acd4852ff84564e8b563f9e05814c4dc0ae1dafb2a3abdda0e7ddc4e0a74c3a",
    by: "pinned PulseChain Bridge ETH Router",
  },
  "1_0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45": {
    codeHash:
      "0x6ec798e80f3a19de650826338677604e54d6664f44a33b53a20b22b1939f402e",
    by: "pinned Uniswap SwapRouter02",
  },
  "1_0x84e44095eebfec7793cd7d5b57b7e401d7f1ca2e": {
    codeHash:
      "0x1631d366bbf992522e2d9bae2d39a4d8df2ed9fd78bfef861601cf716553501a",
    by: "pinned Uniswap MixedRouteQuoterV1",
  },
  "369_0xf868da5a5d5f799cee2205d8fd1f5ad2c4a28499": {
    codeHash:
      "0xf6e0823c33f51c5f8b6ecb575ca0783b6a3669cecd980c93b6b75a325ad96b45",
    by: "pinned PulseChain Bridge PLS Router",
  },
  "369_0xda9aba4eacf54e0273f56dffee6b8f1e20b23bba": {
    codeHash:
      "0x6f33bd076c2ad28ab552236a92938cb88106855165e171f7ad3e9c4a2117c95a",
    by: "pinned PulseX Swap Router",
  },
  "369_0xa9444246d80d6e3496c9242395213b4f22226a59": {
    codeHash:
      "0x65641578def1860a9a841d73488b68c86766f280f04e5facb38dccf7536b5759",
    by: "pinned 9mm SmartRouter",
  },
  "369_0x500260dd7c27ece20b89ea0808d05a13cf867279": {
    codeHash:
      "0xb38ef642bacce0503e791f2e1439fde15905c735e2e8f8e9efd8ff40422f83db",
    by: "pinned 9mm Quoter",
  },
};

/** The symbols on a list, by lowercase address. */
export type Listed = Map<string, string>;

export interface CopyRecord {
  original: Address;
  bridge: Address;
}

/** What the contracts on one chain say about each other. */
export interface Links {
  /** The contracts that each one names, in its code or through a function. */
  names: Map<Address, Set<Address>>;
  /** Each bridge's other half, on the other chain. */
  partners: Map<Address, Address>;
  /** For each bridged copy, every bridge record mapping it to an original on the other chain. */
  copies: Map<Address, CopyRecord[]>;
}

export interface Sources {
  listed: Partial<Record<ChainId, Listed>>;
  /** What is on each page that a contract is `listedOn`, in lowercase. */
  pages: Map<string, string>;
  links: Partial<Record<ChainId, Links>>;
}

export interface MissingSources {
  pages: Map<string, string>;
  listed: Partial<Record<ChainId, string>>;
  links: Partial<Record<ChainId, string>>;
}

const otherChain = (chainId: ChainId): ChainId => (chainId === 1 ? 369 : 1);
export const keyOf = ({
  chainId,
  address,
}: Pick<Contract, "chainId" | "address">) => `${chainId}_${address}`;
/** What the docs list as a token. */
export const isToken = ({ type }: Contract) =>
  type === "erc20" || type === "erc721";
/** Every token and protocol spender contract requires confirmed provenance (pools are permissionless). */
export const needsOrigin = ({ type }: Contract) => type !== "pool";
export const isBridged = ({ chainId, address }: Contract) =>
  !!getToken(chainId, address)?.tags.includes("bridged");

/** PulseChain started as a copy of Ethereum, so what was on both then is one contract. */
const isSameCode = (a: Contract, b: Contract) =>
  a.codeHash === b.codeHash &&
  a.implementation === b.implementation &&
  a.implementationCodeHash === b.implementationCodeHash;

/** Builds a contract map by `(chainId, address)`, throwing on duplicate entries. */
function indexContracts(contracts: readonly Contract[]): Map<string, Contract> {
  const byKey = new Map<string, Contract>();
  for (const contract of contracts) {
    const k = keyOf(contract);
    if (byKey.has(k)) {
      throw new Error(`Duplicate contract in origin check: ${k}`);
    }
    byKey.set(k, contract);
  }
  return byKey;
}

/** Verifies `listedOn` uses HTTPS and stays within the token's own `extensions.website` domain. */
export function isAllowedListedOn(contract: Contract): boolean {
  if (!contract.listedOn) return false;
  const website = getToken(contract.chainId, contract.address)?.extensions
    ?.website;
  if (!website) return false;
  try {
    const pageUrl = new URL(contract.listedOn);
    const siteUrl = new URL(website);
    if (pageUrl.protocol !== "https:" || siteUrl.protocol !== "https:") {
      return false;
    }
    return `.${pageUrl.host.toLowerCase()}`.endsWith(
      `.${siteUrl.host.toLowerCase()}`,
    );
  } catch {
    return false;
  }
}

/** Matches a 20-byte hex address only on non-alphanumeric/underscore boundaries (rejects embedded substrings). */
export function pageMentionsAddress(page: string, address: Address): boolean {
  if (!/^0x[0-9a-f]{40}$/i.test(address)) return false;
  const pattern = new RegExp(
    `(?<![0-9a-zA-Z_])${address.toLowerCase()}(?![0-9a-zA-Z_])`,
    "i",
  );
  return pattern.test(page);
}

/** What confirms each contract that is known to be the project's own, by chain and address. */
export function findOrigins(
  contracts: Contract[],
  { listed, pages, links }: Sources,
): Map<string, string> {
  const byKey = indexContracts(contracts);
  const origins = new Map<string, string>();
  const queue: Contract[] = [];
  const confirm = (contract: Contract | undefined, by: string) => {
    if (!contract || origins.has(keyOf(contract))) return;
    origins.set(keyOf(contract), by);
    queue.push(contract);
  };

  for (const contract of contracts) {
    const { chainId, address, listedOn, type } = contract;
    if (isToken(contract)) {
      const symbol = contract.symbol ?? getToken(chainId, address)?.symbol;
      if (symbol && listed[chainId]?.get(address) === symbol.toUpperCase())
        confirm(contract, "on CoinGecko's list");
      const page = listedOn ? pages.get(listedOn) : undefined;
      if (
        listedOn &&
        page &&
        isAllowedListedOn(contract) &&
        pageMentionsAddress(page, address)
      ) {
        confirm(contract, `on ${new URL(listedOn).host}`);
      }
    } else if (type === "contract") {
      const pinned = PINNED_CONTRACTS[keyOf(contract)];
      if (
        pinned &&
        pinned.codeHash === contract.codeHash &&
        !contract.implementation
      ) {
        confirm(contract, pinned.by);
      }
    }
  }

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
      for (const [copy, records] of links[id]?.copies ?? []) {
        for (const record of records) {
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
  }
  return origins;
}

/** Computes all contract keys reachable from `seeds` via known `links` and `isSameCode` twins. */
function reachableFrom(
  seeds: Contract[],
  contracts: readonly Contract[],
  links: Sources["links"],
): Set<string> {
  const byKey = indexContracts(contracts);
  const visited = new Set<string>();
  const queue: Contract[] = [];
  const visit = (contract: Contract | undefined) => {
    if (!contract) return;
    const k = keyOf(contract);
    if (visited.has(k)) return;
    visited.add(k);
    queue.push(contract);
  };
  for (const seed of seeds) visit(seed);
  for (const contract of queue) {
    const { chainId, address, type } = contract;
    const other = otherChain(chainId);
    const twin = byKey.get(keyOf({ chainId: other, address }));
    if (twin && isSameCode(contract, twin)) visit(twin);
    if (type === "pool") continue;
    for (const named of links[chainId]?.names.get(address) ?? []) {
      visit(byKey.get(keyOf({ chainId, address: named })));
    }
    const partner = links[chainId]?.partners.get(address);
    if (partner) visit(byKey.get(keyOf({ chainId: other, address: partner })));
    for (const [id, vouches] of [
      [chainId, "bridge"],
      [other, "original"],
    ] as const) {
      for (const [copy, records] of links[id]?.copies ?? []) {
        if (records.some((record) => record[vouches] === address)) {
          visit(byKey.get(keyOf({ chainId: id, address: copy })));
        }
      }
    }
  }
  return visited;
}

/**
 * Returns ONLY the missing origin sources that could affect this specific contract, so an outage on an
 * unrelated `listedOn` page or chain never downgrades unconfirmed contracts to `unchecked`.
 */
export function relevantMissingSources(
  contract: Contract,
  allContracts: readonly Contract[],
  sources: Sources,
  origins: ReadonlyMap<string, string>,
  missing: MissingSources,
): string[] {
  const reasons = new Set<string>();
  const { chainId } = contract;
  const other = otherChain(chainId);
  const contractKey = keyOf(contract);

  // Bridged tokens can NEVER be marked ok when bridge link provenance on their chain failed to load.
  if (isBridged(contract) && !sources.links[chainId]) {
    reasons.add(
      missing.links[chainId] ??
        `what ${chains[chainId].slug} contracts name: unavailable`,
    );
  }

  // If the contract already has a confirmed origin, no additional missing sources apply.
  if (origins.has(contractKey)) return [...reasons];

  // Only excuse an unconfirmed contract on a CoinGecko list outage if it is a token, link provenance
  // failed to load, or it is reachable from same-chain tokens via loaded contract links.
  if (missing.links[chainId]) reasons.add(missing.links[chainId]);
  if (missing.listed[chainId]) {
    const sameChainTokens = allContracts.filter(
      (c) => c.chainId === chainId && isToken(c),
    );
    const sameChainTokenDependent =
      isToken(contract) ||
      Boolean(missing.links[chainId]) ||
      reachableFrom(sameChainTokens, allContracts, sources.links).has(
        contractKey,
      );
    if (sameChainTokenDependent) reasons.add(missing.listed[chainId]);
  }

  // Cross-chain outages only excuse contracts that can actually be reached from the other chain.
  const otherChainContracts = allContracts.filter((c) => c.chainId === other);
  const reachableFromOther = reachableFrom(
    otherChainContracts,
    allContracts,
    sources.links,
  );
  const crossChainDependent =
    isBridged(contract) ||
    reachableFromOther.has(contractKey) ||
    /omnibridge$/i.test(contract.abi);
  if (crossChainDependent) {
    if (missing.listed[other]) reasons.add(missing.listed[other]);
    if (missing.links[other]) reasons.add(missing.links[other]);
  }

  // An unavailable `listedOn` page only excuses contracts listing that URL or reachable from them.
  for (const [url, error] of missing.pages) {
    const seeded = allContracts.filter((c) => c.listedOn === url);
    if (
      seeded.length &&
      reachableFrom(seeded, allContracts, sources.links).has(contractKey)
    ) {
      reasons.add(error);
    }
  }

  return [...reasons];
}

/** Whether a token or protocol contract is the project's own, as far as the index knows. */
export function compareOrigin(
  contract: Contract,
  origin: string | undefined,
  links: Links | undefined,
  origins: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  const { chainId, address, name } = contract;
  if (isBridged(contract) && links) {
    const records = links.copies.get(address) ?? [];
    const confirmed = records.filter((record) =>
      origins.has(keyOf({ chainId, address: record.bridge })),
    );
    if (!records.length) {
      problems.push("the bridge has no record of it");
    } else if (!confirmed.length) {
      problems.push("no confirmed bridge has a record of it");
    } else {
      const uniqueOriginals = [
        ...new Set(confirmed.map((record) => record.original)),
      ];
      if (uniqueOriginals.length > 1) {
        problems.push(
          `bridges disagree on the original: ${uniqueOriginals.join(", ")}`,
        );
      } else {
        const originalAddress = uniqueOriginals[0] as Address;
        const original = getContract(otherChain(chainId), originalAddress);
        const expected = `${original?.name} from `;
        if (!original || !name.startsWith(expected)) {
          problems.push(
            `the bridge says it is a copy of ${original?.name ?? originalAddress}`,
          );
        } else if (
          !origins.has(
            keyOf({ chainId: otherChain(chainId), address: originalAddress }),
          )
        ) {
          problems.push(
            `the bridge's original ${original.name} is not confirmed`,
          );
        }
      }
    }
  }
  if (!origin) problems.push("nothing confirms that it is the project's own");
  return problems;
}

const PRIVATE_IP_BLOCKLIST = new BlockList();
// IPv4 private, loopback, link-local (cloud metadata 169.254.169.254), CGNAT, multicast, reserved.
PRIVATE_IP_BLOCKLIST.addSubnet("0.0.0.0", 8, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("10.0.0.0", 8, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("100.64.0.0", 10, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("127.0.0.0", 8, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("169.254.0.0", 16, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("172.16.0.0", 12, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("192.0.0.0", 24, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("192.0.2.0", 24, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("192.168.0.0", 16, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("198.18.0.0", 15, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("198.51.100.0", 24, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("203.0.113.0", 24, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("224.0.0.0", 4, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("240.0.0.0", 4, "ipv4");
// IPv6 unspecified, loopback, unique-local, link-local, site-local, multicast,
// IPv4-compatible (::/96), IPv4-mapped (::ffff:0:0/96), IPv4-translated (::ffff:0:0:0/96),
// NAT64 (64:ff9b::/96, 64:ff9b:1::/48), and 6to4 (2002::/16).
PRIVATE_IP_BLOCKLIST.addAddress("::", "ipv6");
PRIVATE_IP_BLOCKLIST.addAddress("::1", "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("::", 96, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("::ffff:0:0:0", 96, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("64:ff9b::", 96, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("64:ff9b:1::", 48, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("2002::", 16, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("fc00::", 7, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("fe80::", 10, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("fec0::", 10, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("ff00::", 8, "ipv6");

/** Expands an IPv6 literal into eight 16-bit hextets so uncompressed IPv4-mapped forms cannot evade checks. */
function expandIpv6(ip: string): number[] | undefined {
  let normalized = ip.toLowerCase();
  const v4Tail = normalized.match(/:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Tail?.[1]) {
    const octets = v4Tail[1].split(".").map(Number);
    if (
      octets.length !== 4 ||
      octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
    ) {
      return undefined;
    }
    const hi = ((octets[0] ?? 0) << 8) | (octets[1] ?? 0);
    const lo = ((octets[2] ?? 0) << 8) | (octets[3] ?? 0);
    normalized = normalized.replace(
      /:(\d+\.\d+\.\d+\.\d+)$/,
      `:${hi.toString(16)}:${lo.toString(16)}`,
    );
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8))
    return undefined;
  const parts = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (parts.length !== 8) return undefined;
  const nums = parts.map((p) => Number.parseInt(p, 16));
  return nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff)
    ? nums
    : undefined;
}

/** Returns true if `ip` belongs to a loopback, private, link-local, multicast, or reserved address range. */
export function isPrivateIp(ip: string): boolean {
  const cleaned = ip.replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  const family = isIP(cleaned);
  if (family === 4) return PRIVATE_IP_BLOCKLIST.check(cleaned, "ipv4");
  if (family === 6) {
    if (PRIVATE_IP_BLOCKLIST.check(cleaned, "ipv6")) return true;
    const hextets = expandIpv6(cleaned);
    if (!hextets) return true;
    // Check IPv4-mapped (0:0:0:0:0:ffff:a.b.c.d) in any compressed or uncompressed representation.
    if (
      hextets[0] === 0 &&
      hextets[1] === 0 &&
      hextets[2] === 0 &&
      hextets[3] === 0 &&
      hextets[4] === 0 &&
      hextets[5] === 0xffff
    ) {
      const hi = hextets[6] ?? 0;
      const lo = hextets[7] ?? 0;
      const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return PRIVATE_IP_BLOCKLIST.check(ipv4, "ipv4");
    }
    return false;
  }
  return true;
}

export type HostLookup = (hostname: string) => Promise<{ address: string }[]>;
const defaultHostLookup: HostLookup = (hostname) =>
  lookup(hostname, { all: true, verbatim: true });

/** Enforces HTTPS-only, no credentials, and blocks loopback/private/link-local IPs via DNS lookup. */
export async function assertSafeUrl(
  url: string,
  resolveHost: HostLookup = defaultHostLookup,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UnsafeUrlError(`invalid URL: ${url}`);
  }
  if (parsed.protocol !== "https:") {
    throw new UnsafeUrlError(`URL must use https: (${url})`);
  }
  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError(`URL must not include credentials (${url})`);
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!hostname || hostname.toLowerCase() === "localhost") {
    throw new UnsafeUrlError(`blocked hostname: ${hostname}`);
  }
  if (isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new UnsafeUrlError(`blocked private IP: ${hostname}`);
    }
    return parsed;
  }
  const resolved = await resolveHost(hostname);
  if (!resolved.length) {
    throw new Error(`DNS returned no addresses for ${hostname}`);
  }
  for (const { address } of resolved) {
    if (isPrivateIp(address)) {
      throw new UnsafeUrlError(
        `hostname ${hostname} resolved to private IP ${address}`,
      );
    }
  }
  return parsed;
}

/** Takes a few tries, because one that fails leaves tokens unchecked. Never follows redirects or retries UnsafeUrlError. */
async function read<T>(
  url: string,
  parse: (response: Response) => Promise<T>,
  fetchImpl: typeof fetch = fetch,
  resolveHost: HostLookup = defaultHostLookup,
): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    // Re-validate DNS on every attempt so transient retry delays cannot rebind onto private IPs.
    await assertSafeUrl(url, resolveHost);
    try {
      const response = await fetchImpl(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (
        response.type === "opaqueredirect" ||
        (response.status >= 300 && response.status < 400)
      ) {
        await response.body?.cancel();
        throw new UnsafeUrlError(`redirect refused (HTTP ${response.status})`);
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await parse(response);
    } catch (error) {
      if (error instanceof UnsafeUrlError || tries === TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, tries * 1_000));
    }
  }
}

export const readList = (
  chainId: ChainId,
  fetchImpl: typeof fetch = fetch,
  resolveHost: HostLookup = defaultHostLookup,
): Promise<Listed> =>
  read(
    LIST_URLS[chainId],
    async (response) =>
      parseList(
        chainId,
        JSON.parse(await readBoundedText(response, MAX_LIST_BYTES)),
      ),
    fetchImpl,
    resolveHost,
  );

export const readPage = (
  url: string,
  fetchImpl: typeof fetch = fetch,
  resolveHost: HostLookup = defaultHostLookup,
): Promise<string> =>
  read(
    url,
    async (response) =>
      (await readBoundedText(response, MAX_PAGE_BYTES)).toLowerCase(),
    fetchImpl,
    resolveHost,
  );

export function parseList(chainId: ChainId, answer: unknown): Listed {
  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) {
    throw new Error("unexpected answer");
  }
  const { tokens } = answer as { tokens?: unknown };
  if (!Array.isArray(tokens) || tokens.length === 0) {
    throw new Error("unexpected answer");
  }
  const listed: Listed = new Map();
  for (const item of tokens) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      continue;
    }
    const {
      chainId: itemChainId,
      address,
      symbol,
    } = item as Record<string, unknown>;
    if (itemChainId !== chainId) continue;
    if (typeof address !== "string" || !/^0x[0-9a-fA-F]+$/.test(address)) {
      continue;
    }
    if (typeof symbol !== "string" || !symbol) continue;
    listed.set(address.toLowerCase(), symbol.toUpperCase());
  }
  if (listed.size === 0) {
    throw new Error(`unexpected answer: no tokens for chain ${chainId}`);
  }
  return listed;
}

const bridgeAbi = parseAbi([
  "function mediatorContractOnOtherSide() view returns (address)",
  "function nativeTokenAddress(address) view returns (address)",
]);
const lower = (value: unknown) => String(value ?? "").toLowerCase() as Address;
const isZero = (address: string) => /^(0x0*)?$/.test(address);

/**
 * Administrative, mutable role, and block-context getters that must NEVER be trusted to confer
 * protocol origin provenance (stored lowercase for case-insensitive matching).
 */
export const EXCLUDED_LINK_GETTERS: ReadonlySet<string> = new Set([
  "mediatorcontractonotherside",
  "owner",
  "pendingowner",
  "admin",
  "guardian",
  "pauser",
  "blacklister",
  "masterminter",
  "rescuer",
  "tokenfactory",
  "escrow_address",
  "mystery_box_address",
  "validatorcontract",
  "messagesender",
  "forwardingrulesmanager",
  "gaslimitmanager",
  "getcurrentblockcoinbase",
  "executor_aux",
  "executor_main",
  "executor",
  "last_active_hsi",
  "thank_you_team",
  "end_staker",
  "getendstaker",
  "deployer",
  "lmpool",
]);

/** What to call to have a contract name others. TEAM and the reward buckets look tokens up by ticker. */
export const questionsOf = (abi: Abi, tickers: string[]) =>
  abi
    .filter(
      (item): item is AbiFunction =>
        item.type === "function" &&
        item.outputs.length === 1 &&
        item.outputs[0]?.type === "address" &&
        (item.stateMutability === "view" || item.stateMutability === "pure") &&
        !EXCLUDED_LINK_GETTERS.has(item.name.toLowerCase()),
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

export async function readLinksFrom(
  client: Pick<PublicClient, "multicall" | "getCode">,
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
    mapInChunks(speakers, 10, ({ address, implementation }) =>
      client.getCode({ address: implementation ?? address }),
    ),
  ]);

  const names: Links["names"] = new Map(
    speakers.map(({ address }, index) => {
      const code = codes[index]?.toLowerCase();
      return [
        address,
        new Set(
          contracts
            .map((one) => one.address)
            .filter(
              (one) => one !== address && Boolean(code?.includes(one.slice(2))),
            ),
        ),
      ];
    }),
  );
  named.forEach((answer, index) => {
    const by = questions[index]?.contract.address;
    const address = lower(answer);
    if (by && by !== address && !isZero(address)) names.get(by)?.add(address);
  });

  const copiesMap: Links["copies"] = new Map();
  records.forEach(({ bridge, copy }, index) => {
    const original = lower(originals[index]);
    if (isZero(original)) return;
    let list = copiesMap.get(copy.address);
    if (!list) {
      list = [];
      copiesMap.set(copy.address, list);
    }
    list.push({ original, bridge: bridge.address });
  });

  return {
    names,
    partners: new Map(
      bridges.flatMap(({ address }, index) => {
        const partner = lower(partners[index]);
        return isZero(partner) ? [] : [[address, partner] as const];
      }),
    ),
    copies: copiesMap,
  };
}

/** Compares `Links` produced by two RPC operators and returns any differences. */
export function compareLinks(a: Links, b: Links): string[] {
  const diffs: string[] = [];

  const allSpeakers = new Set([...a.names.keys(), ...b.names.keys()]);
  for (const speaker of [...allSpeakers].sort()) {
    const setA = [...(a.names.get(speaker) ?? [])].sort().join(",");
    const setB = [...(b.names.get(speaker) ?? [])].sort().join(",");
    if (setA !== setB) {
      diffs.push(`names(${speaker}): [${setA}] vs [${setB}]`);
    }
  }

  const allBridges = new Set([...a.partners.keys(), ...b.partners.keys()]);
  for (const bridge of [...allBridges].sort()) {
    const pA = a.partners.get(bridge);
    const pB = b.partners.get(bridge);
    if (pA !== pB) {
      diffs.push(
        `partner(${bridge}): ${pA ?? "nothing"} vs ${pB ?? "nothing"}`,
      );
    }
  }

  const allCopies = new Set([...a.copies.keys(), ...b.copies.keys()]);
  const formatCopies = (records: CopyRecord[] | undefined) =>
    (records ?? [])
      .map(({ bridge, original }) => `${bridge}->${original}`)
      .sort()
      .join(",");
  for (const copy of [...allCopies].sort()) {
    const cA = formatCopies(a.copies.get(copy));
    const cB = formatCopies(b.copies.get(copy));
    if (cA !== cB) {
      diffs.push(`copies(${copy}): [${cA}] vs [${cB}]`);
    }
  }

  return diffs;
}

/**
 * Queries at least `requiredOperators` (default 2) independent audited RPC operators for `chainId`,
 * verifies `getChainId() === chainId` on every queried operator, falls back across the audited pool
 * only on transient transport outages, and throws `LinksDisagreementError` on any disagreement.
 */
export async function readLinks(
  chainId: ChainId,
  contracts: Contract[],
  abiOf: (contract: Contract) => Abi,
  clients: Pick<
    PublicClient,
    "getChainId" | "multicall" | "getCode"
  >[] = rpcUrls[chainId].map(createRpcClient),
  requiredOperators: number = REQUIRED_ONCHAIN_OPERATORS,
): Promise<Links> {
  if (clients.length < requiredOperators) {
    throw new Error(
      `readLinks requires at least ${requiredOperators} RPC operators for chain ${chainId}`,
    );
  }
  const results: Links[] = [];
  let nextIndex = 0;
  let lastTransientError: unknown;
  let hardError: WrongChainError | undefined;

  const worker = async () => {
    while (nextIndex < clients.length && !hardError) {
      const client = clients[nextIndex++];
      if (!client) break;
      try {
        const servedChain = await client.getChainId();
        if (servedChain !== chainId) {
          hardError = new WrongChainError(chainId, servedChain);
          return;
        }
        results.push(await readLinksFrom(client, contracts, abiOf));
        return;
      } catch (error) {
        if (error instanceof WrongChainError) {
          hardError = error;
          return;
        }
        lastTransientError = error;
      }
    }
  };

  await Promise.all(Array.from({ length: requiredOperators }, worker));
  if (hardError) throw hardError;
  if (results.length < requiredOperators) {
    throw (
      lastTransientError ??
      new Error(
        `readLinks only got ${results.length}/${requiredOperators} RPC operators for chain ${chainId}`,
      )
    );
  }
  const [first, ...rest] = results;
  if (!first) throw new Error(`no RPC operators queried for chain ${chainId}`);
  for (const other of rest) {
    const diffs = compareLinks(first, other);
    if (diffs.length) throw new LinksDisagreementError(chainId, diffs);
  }
  return first;
}
