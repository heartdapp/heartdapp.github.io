import {
  type Address,
  concat,
  encodeFunctionData,
  getAddress,
  type Hex,
  numberToHex,
  pad,
  parseAbi,
} from "viem";
import { describe, expect, it } from "vitest";
import {
  BRIDGE,
  BRIDGE_ROUTES,
  feeOn,
  type HistoryItem,
  isCopied,
  isHardToSell,
  isOpen,
  losesStaking,
  minutesLeft,
  packSignatures,
  receiverIn,
  routeFrom,
  toTransfer,
} from "../src/lib/bridge";
import { isListed, parseSent } from "../src/lib/bridge-query";
import { DEMO_ACCOUNT, DEMO_RECIPIENT } from "../src/lib/demo";
import { planSend, receiverOf } from "../src/lib/send";
import type { ChainId, TokenBalance } from "../src/lib/transfer";
import { tokensOn } from "../src/lib/valuation";

const WALLET = getAddress(`0x${"a1".repeat(20)}`);
const OTHER = getAddress(`0x${"b2".repeat(20)}`);
const HASH = `0x${"12".repeat(32)}` as const;

describe("the bridge's routes", () => {
  it("each lead to a token on the other chain", () => {
    for (const { from, symbol, arrives, tokenAcross } of BRIDGE_ROUTES) {
      const there = from === 1 ? 369 : 1;
      expect(tokensOn(there).map(({ address }) => address)).toContain(
        tokenAcross,
      );
      expect(routeFrom(from, symbol)?.arrives).toBe(arrives);
    }
  });

  it("lead back to where they came from", () => {
    // Wrapped, because nothing arrives as PLS or ETH on a chain that isn't theirs.
    const plain = (symbol: string) => symbol.replace(/^W(?=ETH|PLS)/, "");
    for (const { from, symbol, arrives } of BRIDGE_ROUTES) {
      const back = routeFrom(from === 1 ? 369 : 1, arrives);
      expect(plain(back?.arrives ?? ""), `${symbol} from ${from}`).toBe(
        plain(symbol),
      );
    }
  });

  it("send PLS through its own token bridge", () => {
    for (const { from, symbol, bridge } of BRIDGE_ROUTES)
      expect(bridge === BRIDGE[from].pls).toBe(/PLS$/.test(symbol));
  });

  it("take every listed token across, except TEAM and WATER from PulseChain", () => {
    const stuck = ([1, 369] as const).flatMap((from) =>
      tokensOn(from).flatMap(({ symbol }) =>
        routeFrom(from, symbol) ? [] : `${symbol} ${from}`,
      ),
    );
    expect(stuck).toEqual(["TEAM 369", "WATER 369"]);
  });

  it("say what is lost on the way", () => {
    const from = (chainId: ChainId, symbol: string) => {
      const route = routeFrom(chainId, symbol);
      if (!route) throw new Error(`No way across for ${symbol}`);
      return [isCopied(route), losesStaking(route), isHardToSell(route)];
    };
    expect(from(1, "HEX")).toEqual([true, true, false]);
    expect(from(369, "HEX")).toEqual([true, true, true]);
    expect(from(1, "POLY")).toEqual([true, false, true]);
    expect(from(369, "PLSX")).toEqual([false, false, true]);
    for (const symbol of ["ETH", "WETH", "USDC", "WPLS"])
      expect(from(1, symbol)).toEqual([false, false, false]);
    // Back to the real one.
    expect(from(369, "eHDRN")).toEqual([false, false, false]);
  });
});

it("takes the bridge's fee off what arrives", () => {
  const terms = { min: 0n, max: 0n, fee: 3n * 10n ** 15n };
  expect(feeOn(1_000_000n, terms)).toBe(3_000n);
  expect(feeOn(1_000_000n, { ...terms, fee: 0n })).toBe(0n);
});

describe("how long it takes", () => {
  it("counts down with the blocks", () => {
    expect(minutesLeft(1)).toBe(15);
    expect(minutesLeft(369)).toBe(13);
    expect(minutesLeft(1, { stage: "confirming", done: 60, needed: 65 })).toBe(
      3,
    );
    expect(minutesLeft(1, { stage: "signing", done: 2, needed: 5 })).toBe(2);
  });

  it("is over once it arrived or never left", () => {
    expect(isOpen({ stage: "ready" })).toBe(true);
    expect(isOpen({ stage: "arrived" })).toBe(false);
    expect(isOpen({ stage: "unsent" })).toBe(false);
  });
});

describe("claiming", () => {
  const signature = (r: number, s: number, v: number) =>
    concat([
      numberToHex(r, { size: 32 }),
      numberToHex(s, { size: 32 }),
      numberToHex(v, { size: 1 }),
    ]);

  it("packs the signatures as the bridge reads them", () => {
    expect(packSignatures([signature(1, 2, 27), signature(3, 4, 28)])).toBe(
      concat([
        "0x02",
        "0x1b1c",
        numberToHex(1, { size: 32 }),
        numberToHex(3, { size: 32 }),
        numberToHex(2, { size: 32 }),
        numberToHex(4, { size: 32 }),
      ]),
    );
  });

  it("refuses anything that isn't a signature", () => {
    expect(() => packSignatures(["0x1234"])).toThrow();
  });
});

/** A message between the chains: a header, both chain IDs, and a call. */
const message = (from: ChainId, call: Hex): Hex =>
  concat([
    HASH,
    WALLET,
    OTHER,
    numberToHex(2_000_000, { size: 4 }),
    from === 1 ? "0x0102" : "0x0201",
    "0x00",
    from === 1 ? "0x010171" : "0x017101",
    call,
  ]);
const TOKEN = pad("0x01", { size: 20 });
const deliver = (recipient: Address, data?: Hex) =>
  encodeFunctionData({
    abi: parseAbi([
      "function handleNativeTokensAndCall(address token, address recipient, uint256 value, bytes data)",
      "function handleBridgedTokens(address token, address recipient, uint256 value)",
    ]),
    ...(data
      ? {
          functionName: "handleNativeTokensAndCall" as const,
          args: [TOKEN, recipient, 5n, data] as const,
        }
      : {
          functionName: "handleBridgedTokens" as const,
          args: [TOKEN, recipient, 5n] as const,
        }),
  });

describe("who a message pays", () => {
  it("is in the call it carries", () => {
    expect(receiverIn(message(1, deliver(OTHER)))).toBe(OTHER);
    expect(receiverIn(message(369, deliver(OTHER)))).toBe(OTHER);
  });

  it("is behind the router when it unwraps ETH or PLS", () => {
    for (const { router } of Object.values(BRIDGE))
      expect(receiverIn(message(369, deliver(router, WALLET)))).toBe(WALLET);
  });

  it("is unknown in other messages", () => {
    expect(receiverIn(message(1, "0x12345678"))).toBeUndefined();
    expect(receiverIn("0x")).toBeUndefined();
  });
});

describe("the bridge's history", () => {
  const item = (changes: Partial<HistoryItem>): HistoryItem => ({
    to: null,
    token: routeFrom(369, "WETH")?.token ?? TOKEN,
    symbol: "WETH",
    decimals: 18,
    amount: "1500000000000000000",
    timestamp: "1798000000",
    txHash: HASH,
    messageId: HASH,
    encodedData: message(369, deliver(OTHER)),
    ...changes,
  });

  it("knows ETH that is unwrapped on the way from WETH that isn't", () => {
    const { router } = BRIDGE[1];
    expect(
      toTransfer(
        369,
        item({ encodedData: message(369, deliver(router, WALLET)) }),
      ),
    ).toMatchObject({
      symbol: "WETH",
      arrives: "ETH",
      amount: 1.5,
      to: WALLET,
    });
    expect(toTransfer(369, item({}))).toMatchObject({
      arrives: "WETH",
      to: OTHER,
    });
  });

  it("knows ETH that was wrapped on the way out", () => {
    const token = routeFrom(1, "WETH")?.token ?? TOKEN;
    const { router } = BRIDGE[1];
    expect(toTransfer(1, item({ token, to: router })).symbol).toBe("ETH");
    expect(toTransfer(1, item({ token })).symbol).toBe("WETH");
  });

  it("keeps the name of a token that isn't listed", () => {
    expect(toTransfer(1, item({ token: TOKEN, symbol: "SHIB" }))).toMatchObject(
      { symbol: "SHIB", arrives: "SHIB" },
    );
  });
});

describe("the list of transfers", () => {
  const now = 1_800_000_000_000;
  const HOUR = 3_600_000;
  const listed = (stage: string | undefined, hoursAgo: number) =>
    isListed(
      {
        transfer: { sentAt: now - hoursAgo * HOUR },
        status: stage && { stage },
      } as never,
      now,
    );

  it("has what is on its way or waits to be claimed, however old", () => {
    for (const stage of ["sending", "confirming", "signing", "ready"])
      expect(listed(stage, 100), stage).toBe(true);
  });

  it("leaves out what is in a balance", () => {
    expect(listed("arrived", 0)).toBe(false);
    expect(listed("unsent", 0)).toBe(false);
  });

  it("has what failed, or isn't known yet, for a day", () => {
    for (const stage of ["failed", undefined]) {
      expect(listed(stage, 23)).toBe(true);
      expect(listed(stage, 25)).toBe(false);
    }
  });
});

describe("transfers kept in the browser", () => {
  const now = 1_798_000_000_000;
  const sent = {
    account: WALLET,
    hash: HASH,
    from: 1,
    symbol: "HEX",
    arrives: "eHEX",
    amount: 12.5,
    to: OTHER,
    sentAt: now - 1_000,
  };
  const read = (...items: unknown[]) => parseSent(JSON.stringify(items), now);

  it("are read back", () => {
    expect(read(sent)).toEqual([{ ...sent, key: HASH }]);
  });

  it("are dropped once the index has had time to catch up", () => {
    expect(read({ ...sent, sentAt: now - 3 * 86_400_000 })).toEqual([]);
  });

  it("are left out when something else is stored", () => {
    expect(parseSent("nonsense", now)).toEqual([]);
    expect(parseSent('{"a":1}', now)).toEqual([]);
    expect(
      read(
        null,
        { ...sent, hash: "0x12" },
        { ...sent, from: 56 },
        { ...sent, account: "me" },
        { ...sent, amount: "12" },
      ),
    ).toEqual([]);
  });
});

describe("where Send goes", () => {
  const on = (chainId: ChainId, symbol: string): TokenBalance => ({
    chainId,
    symbol,
    decimals: 8,
    balance: 5n,
  });
  const plan = (symbol: string, from?: ChainId, to?: ChainId) => {
    const found = planSend([on(1, symbol), on(369, symbol)], {
      recipient: "",
      from: from && { chainId: from, symbol },
      to,
    });
    if (!found) throw new Error("No plan");
    return found;
  };

  it("stays on its chain until another is chosen", () => {
    expect(plan("HEX")).toMatchObject({ to: 1, route: undefined });
    expect(plan("HEX", 369)).toMatchObject({ to: 369, route: undefined });
    expect(plan("HEX", 369, 369).route).toBeUndefined();
  });

  it("never moves to the other chain by itself", () => {
    const only = [on(369, "HEX")];
    const from = { chainId: 1, symbol: "HEX" } as const;
    expect(planSend(only, { recipient: "", from })).toBeUndefined();
    expect(planSend(only, { recipient: "" })?.held.chainId).toBe(369);
  });

  it("sends the contract that was chosen when a chain has two of an asset", () => {
    const held = [on(369, "HEX"), on(369, "eHEX")];
    const chosen = (symbol: string) =>
      planSend(held, {
        recipient: "",
        from: { chainId: 369, symbol },
        to: 1,
      });
    expect(chosen("HEX")).toMatchObject({
      held: held[0],
      route: { arrives: "pHEX", by: "approval" },
    });
    expect(chosen("eHEX")).toMatchObject({
      held: held[1],
      route: { arrives: "HEX", by: "transfer" },
    });
    // Once it is gone, the other one doesn't take its place.
    expect(
      planSend([on(369, "HEX")], {
        recipient: "",
        from: { chainId: 369, symbol: "eHEX" },
      }),
    ).toBeUndefined();
  });

  it("crosses the bridge when another chain is chosen", () => {
    expect(plan("HEX", 1, 369).route?.arrives).toBe("eHEX");
    expect(plan("HEX", 369, 1).route?.arrives).toBe("pHEX");
  });

  it("stays when the bridge isn't offered for the token", () => {
    expect(plan("TEAM", 369, 1)).toMatchObject({ to: 369, route: undefined });
  });

  it("goes to the same wallet on another chain unless an address is given", () => {
    const empty = { text: " ", address: undefined };
    expect(receiverOf(plan("HEX", 1, 369), WALLET, empty)).toBe(WALLET);
    expect(receiverOf(plan("HEX", 1, 1), WALLET, empty)).toBeUndefined();
    expect(receiverOf(plan("HEX", 1, 1), DEMO_ACCOUNT, empty)).toBe(
      DEMO_RECIPIENT,
    );
    const typed = { text: OTHER, address: OTHER };
    expect(receiverOf(plan("HEX", 1, 369), WALLET, typed)).toBe(OTHER);
    // Never to the wallet itself while what was typed isn't an address.
    const wrong = { text: "0x12", address: undefined };
    expect(receiverOf(plan("HEX", 1, 369), WALLET, wrong)).toBeUndefined();
  });
});
