import { describe, expect, it } from "vitest";
import {
  type Address,
  type ChainId,
  type Contract,
  contracts,
  getToken,
} from "../src/index.js";
import {
  compareOrigin,
  findOrigins,
  type Links,
  parseList,
  type Sources,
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
        { original: hexOnPulse.address, bridge: bridge.address },
      ] as const,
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
});

describe("compareOrigin", () => {
  it("wants every token confirmed", () => {
    expect(compareOrigin(hex, "on CoinGecko's list", linksOf())).toEqual([]);
    expect(compareOrigin(hex, undefined, linksOf())).toEqual([
      "nothing confirms that it is the project's own",
    ]);
  });

  it("compares a copy with the bridge's record", () => {
    const record = (original: Address) =>
      linksOf({
        copies: new Map([[copy.address, { original, bridge: bridge.address }]]),
      });
    const by = "the bridge's copy";
    expect(compareOrigin(copy, by, record(hexOnPulse.address))).toEqual([]);
    expect(
      compareOrigin(copy, by, record(find(369, "Hedron").address)),
    ).toEqual(["the bridge says it is a copy of Hedron"]);
    expect(compareOrigin(copy, by, linksOf())).toEqual([
      "the bridge has no record of it",
    ]);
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

  it("does not mistake a broken answer for an empty list", () => {
    expect(() => parseList(1, {})).toThrow("unexpected answer");
    expect(() => parseList(1, { tokens: [] })).toThrow("unexpected answer");
  });
});
