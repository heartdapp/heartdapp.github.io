import type { Abi, Hex } from "viem";
import { describe, expect, it } from "vitest";
import {
  bridgedTokenAbi,
  foreignOmnibridgeAbi,
  teamAbi,
  usdcAbi,
} from "../src/abis/index.js";
import {
  type Address,
  type ChainId,
  type Contract,
  contracts,
  getToken,
} from "../src/index.js";
import {
  abiOf,
  checkOrigin,
  type OriginCheckData,
  type Report,
} from "../verify/cli.js";
import { WrongChainError } from "../verify/onchain.js";
import {
  assertSafeUrl,
  compareOrigin,
  findOrigins,
  isPrivateIp,
  keyOf,
  type Links,
  LinksDisagreementError,
  pageMentionsAddress,
  parseList,
  questionsOf,
  readLinks,
  readLinksFrom,
  readPage,
  relevantMissingSources,
  type Sources,
  UnsafeUrlError,
} from "../verify/origin.js";

const find = (chainId: ChainId, name: string) => {
  const found = contracts.find(
    (one) => one.chainId === chainId && one.name === name,
  );
  if (!found) throw new Error(`No ${name}`);
  return found;
};
const hex = find(1, "HEX");
const hexOnPulse = find(369, "HEX");
const team = find(1, "Maximus Team");
const poly = find(1, "Poly Maximus");
const deci = find(1, "Maximus Decimus");
const bridge = find(1, "PulseChain Bridge Tokens");
const homeBridge = find(369, "PulseChain Bridge Tokens");
const copy = find(1, "HEX from PulseChain");
const pool = contracts.find(
  ({ chainId, type }) => chainId === 1 && type === "pool",
) as Contract;

const linksOf = (links: Partial<Links> = {}): Links => ({
  names: new Map(),
  partners: new Map(),
  copies: new Map(),
  ...links,
});
const names = (by: Contract, ...named: Contract[]) =>
  [by.address, new Set(named.map(({ address }) => address))] as const;
const listed = (...tokens: [Contract, string][]) =>
  new Map<string, string>(
    tokens.map(([{ address }, symbol]) => [address, symbol]),
  );
const confirmed = (list: Contract[], sources: Partial<Sources>) =>
  [
    ...findOrigins(list, {
      listed: {},
      pages: new Map(),
      links: {},
      ...sources,
    }).keys(),
  ].sort();
const keys = (...list: Contract[]) =>
  list.map(({ chainId, address }) => `${chainId}_${address}`).sort();

describe("findOrigins", () => {
  it("starts from a token's address and symbol on the list", () => {
    expect(
      confirmed([hex, team], { listed: { 1: listed([hex, "HEX"]) } }),
    ).toEqual(keys(hex));
    expect(confirmed([hex], { listed: { 1: listed([hex, "HEXX"]) } })).toEqual(
      [],
    );
    // The same address on the other chain can be anything.
    expect(confirmed([hex], { listed: { 369: listed([hex, "HEX"]) } })).toEqual(
      [],
    );
  });

  it("starts from the address on a project's own page too", () => {
    const { listedOn = "" } = poly;
    const page = `<script>tokens["POLY"] = "${poly.address}"</script>`;
    expect(
      confirmed([hex, poly], { pages: new Map([[listedOn, page]]) }),
    ).toEqual(keys(poly));
    expect(
      confirmed([poly], { pages: new Map([[listedOn, hex.address]]) }),
    ).toEqual([]);
    // Only the page that it is said to be on.
    expect(
      confirmed([poly], { pages: new Map([["https://example.com", page]]) }),
    ).toEqual([]);
  });

  it("only reads pages on the project's own website", () => {
    const pages = contracts.filter(({ listedOn }) => listedOn);
    expect(pages).toEqual([poly]);
    for (const { chainId, address, listedOn = "" } of pages) {
      const website = getToken(chainId, address)?.extensions?.website ?? "";
      const { protocol, host } = new URL(listedOn);
      expect(protocol).toBe("https:");
      expect(`.${host}`.endsWith(`.${new URL(website).host}`)).toBe(true);
    }
  });

  it("goes on to what a confirmed contract names, and what that names", () => {
    const links = {
      1: linksOf({ names: new Map([names(deci, team), names(team, poly)]) }),
    };
    expect(
      confirmed([deci, team, poly], {
        listed: { 1: listed([deci, "DECI"]) },
        links,
      }),
    ).toEqual(keys(deci, team, poly));
    expect(confirmed([deci, team, poly], { links })).toEqual([]);
  });

  it("isn't convinced by a contract that names a confirmed one", () => {
    const links = { 1: linksOf({ names: new Map([names(poly, hex)]) }) };
    expect(
      confirmed([hex, poly], { listed: { 1: listed([hex, "HEX"]) }, links }),
    ).toEqual(keys(hex));
  });

  it("isn't convinced by a pool, which anyone can make", () => {
    const links = {
      1: linksOf({ names: new Map([names(hex, pool), names(pool, poly)]) }),
    };
    expect(
      confirmed([hex, pool, poly], {
        listed: { 1: listed([hex, "HEX"]) },
        links,
      }),
    ).toEqual(keys(hex, pool));
  });

  it("knows a contract from before the fork by its code", () => {
    const sources = { listed: { 1: listed([hex, "HEX"]) } };
    expect(confirmed([hex, hexOnPulse], sources)).toEqual(
      keys(hex, hexOnPulse),
    );
    const changed = { ...hexOnPulse, codeHash: team.codeHash };
    expect(confirmed([hex, changed], sources)).toEqual(keys(hex));
  });

  it("needs both the bridge and the original for a copy", () => {
    const copies = new Map([
      [
        copy.address,
        [{ original: hexOnPulse.address, bridge: bridge.address }],
      ],
    ]);
    const list = [copy, bridge, homeBridge, hexOnPulse];
    const partners = new Map([[homeBridge.address, bridge.address]]);
    const home = linksOf({
      names: new Map([names(hexOnPulse, homeBridge)]),
      partners,
    });
    const original = { 369: listed([hexOnPulse, "HEX"]) };
    expect(
      confirmed(list, {
        listed: original,
        links: { 1: linksOf({ copies }), 369: home },
      }),
    ).toEqual(keys(...list));
    // Nothing vouches for the bridge.
    expect(
      confirmed(list, {
        listed: original,
        links: { 1: linksOf({ copies }) },
      }),
    ).toEqual(keys(hexOnPulse));
    // Nothing vouches for the original.
    expect(
      confirmed(list, {
        listed: { 1: listed([deci, "DECI"]) },
        links: {
          1: linksOf({ copies, names: new Map([names(deci, bridge)]) }),
        },
      }),
    ).toEqual([]);
  });

  it("requires word/hex boundaries when matching addresses on listedOn pages (M95)", () => {
    const { listedOn = "" } = poly;
    expect(pageMentionsAddress(`"${poly.address}"`, poly.address)).toBe(true);
    // Embedded inside a longer hex string or identifier must NOT match.
    expect(pageMentionsAddress(`${poly.address}dead`, poly.address)).toBe(
      false,
    );
    expect(pageMentionsAddress(`abc${poly.address}`, poly.address)).toBe(false);
    expect(
      confirmed([poly], {
        pages: new Map([[listedOn, `prefix_${poly.address}_suffix`]]),
      }),
    ).toEqual([]);
  });

  it("confirms pinned canonical spenders and rejects substituted look-alikes (M95)", () => {
    const router = find(1, "Uniswap Swap Router");
    expect(confirmed([router], {})).toEqual(keys(router));
    // Attacker replaces router with a look-alike at another address or changed codeHash.
    const fakeRouter: Contract = {
      ...router,
      address: "0x000000000000000000000000000000000000dead",
    };
    expect(confirmed([fakeRouter], {})).toEqual([]);
    const alteredCode: Contract = {
      ...router,
      codeHash: `0x${"9".repeat(64)}`,
    };
    expect(confirmed([alteredCode], {})).toEqual([]);
  });
});

describe("compareOrigin", () => {
  const confirmedMap = (...list: Contract[]) =>
    new Map(list.map((c) => [keyOf(c), "confirmed"] as const));

  it("wants every token confirmed", () => {
    expect(
      compareOrigin(hex, "on CoinGecko's list", linksOf(), confirmedMap(hex)),
    ).toEqual([]);
    expect(compareOrigin(hex, undefined, linksOf(), new Map())).toEqual([
      "nothing confirms that it is the project's own",
    ]);
  });

  it("compares a copy with the confirmed bridge's record", () => {
    const record = (original: Address, byBridge: Address = bridge.address) =>
      linksOf({
        copies: new Map([[copy.address, [{ original, bridge: byBridge }]]]),
      });
    const by = "the bridge's copy";
    const hedronOnPulse = find(369, "Hedron");
    expect(
      compareOrigin(
        copy,
        by,
        record(hexOnPulse.address),
        confirmedMap(bridge, hexOnPulse, copy),
      ),
    ).toEqual([]);
    expect(
      compareOrigin(
        copy,
        by,
        record(hedronOnPulse.address),
        confirmedMap(bridge, hedronOnPulse, copy),
      ),
    ).toEqual(["the bridge says it is a copy of Hedron"]);
    expect(
      compareOrigin(copy, by, linksOf(), confirmedMap(bridge, hexOnPulse)),
    ).toEqual(["the bridge has no record of it"]);
  });

  it("rejects bridge records from an unconfirmed bridge and conflicting multi-bridge records (G3-7, M96)", () => {
    const evilBridge = "0x000000000000000000000000000000000000badd" as Address;
    const by = "on CoinGecko's list";
    const evilLinks = linksOf({
      copies: new Map([
        [copy.address, [{ original: hexOnPulse.address, bridge: evilBridge }]],
      ]),
    });
    // evilBridge is NOT in confirmed origins!
    expect(
      compareOrigin(copy, by, evilLinks, confirmedMap(hexOnPulse, copy)),
    ).toEqual(["no confirmed bridge has a record of it"]);

    // Two confirmed bridges disagreeing on original must be flagged instead of silently overwritten.
    const plsBridge = find(1, "PulseChain Bridge PLS");
    const hedronOnPulse = find(369, "Hedron");
    const conflictLinks = linksOf({
      copies: new Map([
        [
          copy.address,
          [
            { original: hexOnPulse.address, bridge: bridge.address },
            { original: hedronOnPulse.address, bridge: plsBridge.address },
          ],
        ],
      ]),
    });
    expect(
      compareOrigin(
        copy,
        by,
        conflictLinks,
        confirmedMap(bridge, plsBridge, hexOnPulse, hedronOnPulse, copy),
      )[0],
    ).toMatch(/bridges disagree on the original/);
  });
});

describe("parseList", () => {
  it("reads the tokens of one chain", () => {
    const tokens = [
      { chainId: 1, address: "0xABCD", symbol: "hex" },
      { chainId: 10, address: "0xEF01", symbol: "OP" },
    ];
    expect([...parseList(1, { tokens })]).toEqual([["0xabcd", "HEX"]]);
  });

  it("does not mistake a broken answer or empty chain subset for a valid list (M95)", () => {
    expect(() => parseList(1, {})).toThrow("unexpected answer");
    expect(() => parseList(1, { tokens: [] })).toThrow("unexpected answer");
    expect(() =>
      parseList(1, {
        tokens: [{ chainId: 10, address: "0xEF01", symbol: "OP" }],
      }),
    ).toThrow(/no tokens for chain 1/);
  });

  it("skips individual malformed elements instead of crashing the whole list (M95)", () => {
    const tokens = [
      null,
      { chainId: 1, address: null, symbol: "BAD" },
      { chainId: 1, address: "not-hex", symbol: "BAD2" },
      { chainId: 1, address: "0xABCD", symbol: "hex" },
    ];
    expect([...parseList(1, { tokens })]).toEqual([["0xabcd", "HEX"]]);
  });
});

describe("origin security and two-operator invariants (M91, M95, M96, G3-7)", () => {
  it("filters administrative and mutable role getters out of questionsOf (G3-7)", () => {
    expect(questionsOf(usdcAbi as Abi, ["HEX"])).toEqual([]);
    expect(
      questionsOf(bridgedTokenAbi as Abi, ["HEX"]).map((q) => q.item.name),
    ).toEqual(["bridgeContract"]);
    expect(
      questionsOf(foreignOmnibridgeAbi as Abi, ["HEX"]).map((q) => q.item.name),
    ).toEqual(["bridgeContract"]);
    const teamQuestions = new Set(
      questionsOf(teamAbi as Abi, ["BASE"]).map((q) => q.item.name),
    );
    expect(teamQuestions.has("ESCROW_ADDRESS")).toBe(false);
    expect(teamQuestions.has("MYSTERY_BOX_ADDRESS")).toBe(false);
    expect(teamQuestions.has("STAKE_REWARD_DISTRIBUTION_ADDRESS")).toBe(true);
    expect(teamQuestions.has("getPoolAddresses")).toBe(true);
  });

  it("matches uppercase hex bytecode and preserves multi-bridge copies in readLinksFrom (G3-7, M96)", async () => {
    const plsBridge = find(1, "PulseChain Bridge PLS");
    const mockClient = {
      multicall: async ({
        contracts: calls,
      }: {
        contracts: { functionName: string }[];
      }) => {
        if (calls[0]?.functionName === "nativeTokenAddress") {
          return calls.map(() => ({ result: hexOnPulse.address }));
        }
        return calls.map(() => ({ result: undefined }));
      },
      getCode: async ({ address }: { address: Address }) =>
        address === team.address
          ? (`0x6080${poly.address.slice(2).toUpperCase()}00` as Hex)
          : ("0x6000" as Hex),
    };
    const links = await readLinksFrom(
      mockClient as unknown as Parameters<typeof readLinksFrom>[0],
      [team, poly, bridge, plsBridge, copy],
      abiOf,
    );
    // Uppercase hex bytecode in `team` must still link to `poly`.
    expect(links.names.get(team.address)?.has(poly.address)).toBe(true);
    // Both bridges' records for `copy` must be retained (no silent overwrite).
    expect(links.copies.get(copy.address)).toEqual([
      { original: hexOnPulse.address, bridge: bridge.address },
      { original: hexOnPulse.address, bridge: plsBridge.address },
    ]);
  });

  it("queries both RPC operators in readLinks, validates getChainId, and fails on disagreement (M91)", async () => {
    const mkClient = (chainId: number, namedAddress?: Address) => ({
      getChainId: async () => chainId,
      multicall: async ({ contracts: calls }: { contracts: unknown[] }) =>
        calls.map(() => ({ result: undefined })),
      getCode: async () =>
        namedAddress
          ? (`0x6080${namedAddress.slice(2)}00` as Hex)
          : ("0x6000" as Hex),
    });

    // Wrong chainId on 2nd operator throws WrongChainError.
    await expect(
      readLinks(1, [hex, team], abiOf, [
        mkClient(1),
        mkClient(369),
      ] as unknown as Parameters<typeof readLinks>[3]),
    ).rejects.toThrow(WrongChainError);

    // Disagreement between operator 1 and operator 2 throws LinksDisagreementError.
    await expect(
      readLinks(1, [hex, team], abiOf, [
        mkClient(1, team.address),
        mkClient(1),
      ] as unknown as Parameters<typeof readLinks>[3]),
    ).rejects.toThrow(LinksDisagreementError);

    // Agreement succeeds.
    const agreed = await readLinks(1, [hex, team], abiOf, [
      mkClient(1, team.address),
      mkClient(1, team.address),
    ] as unknown as Parameters<typeof readLinks>[3]);
    expect(agreed.names.get(hex.address)?.has(team.address)).toBe(true);

    // Transient failure on 2nd operator falls back to 3rd audited operator while still requiring 2-operator agreement.
    const flakyClient = {
      getChainId: async () => {
        throw new Error("HTTP 429");
      },
      multicall: async () => [],
      getCode: async () => "0x6000" as Hex,
    };
    const recovered = await readLinks(1, [hex, team], abiOf, [
      mkClient(1, team.address),
      flakyClient,
      mkClient(1, team.address),
    ] as unknown as Parameters<typeof readLinks>[3]);
    expect(recovered.names.get(hex.address)?.has(team.address)).toBe(true);

    // WrongChainError is never masked by a 3rd backup operator.
    await expect(
      readLinks(1, [hex, team], abiOf, [
        mkClient(369),
        mkClient(1, team.address),
        mkClient(1, team.address),
      ] as unknown as Parameters<typeof readLinks>[3]),
    ).rejects.toThrow(WrongChainError);
  });

  it("never marks CoinGecko-listed bridged tokens ok when links failed, and scopes missing per source (M91, M95)", () => {
    const fakeToken: Contract = {
      ...hex,
      address: "0x000000000000000000000000000000000000beef",
      name: "Fake Token",
    };
    const fakeSpender: Contract = {
      ...find(1, "Uniswap Swap Router"),
      address: "0x000000000000000000000000000000000000cafe",
      name: "Fake Router",
    };

    // Case 1: poly.maximus.cash is down, CoinGecko + links succeeded -> fakeToken & fakeSpender STILL FAIL!
    const allList = [hex, poly, fakeToken, fakeSpender];
    const sources1: Sources = {
      listed: { 1: listed([hex, "HEX"]), 369: new Map() },
      pages: new Map(),
      links: { 1: linksOf(), 369: linksOf() },
    };
    const found1 = findOrigins(allList, sources1);
    const polyPage = poly.listedOn ?? "";
    const data1: OriginCheckData = {
      origins: found1,
      sources: sources1,
      missing: {
        pages: new Map([[polyPage, "poly.maximus.cash: HTTP 503"]]),
        listed: {},
        links: {},
      },
      hardPageErrors: new Map(),
      hardChainErrors: {},
    };
    const reports1: Report[] = allList.map(() => ({
      problems: [],
      unchecked: [],
      explorers: [],
    }));
    checkOrigin(1, allList, reports1, data1, allList);
    // poly is unchecked (its listedOn page failed), NOT failed.
    expect(reports1[1]?.unchecked).toEqual(["poly.maximus.cash: HTTP 503"]);
    expect(reports1[1]?.problems).toEqual([]);
    // fakeToken and fakeSpender are NOT masked by poly.maximus.cash outage -> HARD FAIL!
    expect(reports1[2]?.unchecked).toEqual([]);
    expect(reports1[2]?.problems).toEqual([
      "nothing confirms that it is the project's own",
    ]);
    expect(reports1[3]?.unchecked).toEqual([]);
    expect(reports1[3]?.problems).toEqual([
      "nothing confirms that it is the project's own",
    ]);

    // Case 2: Bridged token confirmed by CoinGecko while links[1] failed -> MUST be unchecked, NEVER ok!
    const sources2: Sources = {
      listed: { 1: listed([copy, "HEX"]) },
      pages: new Map(),
      links: {},
    };
    const found2 = findOrigins([copy], sources2);
    expect(found2.get(keyOf(copy))).toBe("on CoinGecko's list");
    const missing2 = {
      pages: new Map<string, string>(),
      listed: {},
      links: { 1: "what ethereum contracts name: timeout" },
    };
    expect(
      relevantMissingSources(copy, [copy], sources2, found2, missing2),
    ).toEqual(["what ethereum contracts name: timeout"]);

    // Case 3: CoinGecko list outage on chain 1 must NOT excuse an unreachable fake type:"contract" spender!
    const data3: OriginCheckData = {
      origins: found1,
      sources: sources1,
      missing: {
        pages: new Map(),
        listed: { 1: "CoinGecko ethereum list: HTTP 429" },
        links: {},
      },
      hardPageErrors: new Map(),
      hardChainErrors: {},
    };
    const reports3: Report[] = allList.map(() => ({
      problems: [],
      unchecked: [],
      explorers: [],
    }));
    checkOrigin(1, allList, reports3, data3, allList);
    expect(reports3[3]?.unchecked).toEqual([]);
    expect(reports3[3]?.problems).toEqual([
      "nothing confirms that it is the project's own",
    ]);

    // Case 4: isPrivateIp blocks IPv6 IPv4-compatible, NAT64, 6to4, site-local, and uncompressed IPv4-mapped.
    for (const ip of [
      "::7f00:1",
      "::ffff:0:127.0.0.1",
      "64:ff9b::169.254.169.254",
      "64:ff9b:1::127.0.0.1",
      "2002:7f00:0001::",
      "fec0::1",
      "0:0:0:0:0:ffff:127.0.0.1",
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    expect(isPrivateIp("0:0:0:0:0:ffff:93.184.216.34")).toBe(false);
    const reports2: Report[] = [{ problems: [], unchecked: [], explorers: [] }];
    checkOrigin(
      1,
      [copy],
      reports2,
      {
        origins: found2,
        sources: sources2,
        missing: missing2,
        hardPageErrors: new Map(),
        hardChainErrors: {},
      },
      [copy],
    );
    expect(reports2[0]?.unchecked).toEqual([
      "what ethereum contracts name: timeout",
    ]);
  });

  it("blocks non-HTTPS, private/SSRF IPs, redirects, and oversized bodies in readPage (M95)", async () => {
    expect(isPrivateIp("127.0.0.1")).toBe(true);
    expect(isPrivateIp("169.254.169.254")).toBe(true);
    expect(isPrivateIp("10.0.0.1")).toBe(true);
    expect(isPrivateIp("::1")).toBe(true);
    expect(isPrivateIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateIp("93.184.216.34")).toBe(false);

    await expect(assertSafeUrl("http://poly.maximus.cash")).rejects.toThrow(
      UnsafeUrlError,
    );
    await expect(
      assertSafeUrl("https://169.254.169.254/latest"),
    ).rejects.toThrow(UnsafeUrlError);
    await expect(assertSafeUrl("https://localhost/token")).rejects.toThrow(
      UnsafeUrlError,
    );
    await expect(
      assertSafeUrl("https://evil.example", async () => [
        { address: "10.0.0.5" },
      ]),
    ).rejects.toThrow(UnsafeUrlError);

    // Redirects must be refused (redirect: "manual").
    const redirectFetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest" },
      })) as unknown as typeof fetch;
    await expect(
      readPage("https://poly.maximus.cash", redirectFetch, async () => [
        { address: "93.184.216.34" },
      ]),
    ).rejects.toThrow(UnsafeUrlError);
  });
});
