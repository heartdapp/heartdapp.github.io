import { beforeAll, expect, it } from "vitest";
import { readEverything } from "../../mock-chains/everything";
import { type HsiAction, hsiActions } from "../../src/lib/stake-actions";
import {
  contentsOf,
  loanDeadline,
  STAKEABLE,
  type Stake,
  stakedAmounts,
  stakedHoldings,
} from "../../src/lib/stakes";
import {
  type ChainSnapshot,
  priceBySymbol,
  tokensOn,
  valuePortfolio,
} from "../../src/lib/valuation";
import { openCopies } from "./setup";

let snapshots: ChainSnapshot[];
let stakes: Stake[];

beforeAll(async () => {
  const { config } = await openCopies();
  const all = await Promise.all([
    readEverything(config, 1),
    readEverything(config, 369),
  ]);
  snapshots = all.map(({ snapshot }) => snapshot);
  stakes = all.flatMap((one) => one.stakes);
  // The other files' chains start at the same time.
}, 60_000);

const portfolio = () => valuePortfolio(snapshots, stakedAmounts(stakes));

it("is worth about $20,000", () => {
  const { total } = portfolio();
  expect(total).toBeGreaterThan(19_500);
  expect(total).toBeLessThan(20_500);
});

it("splits into liquid assets and stakes without counting anything twice", () => {
  const priceOf = priceBySymbol(snapshots);
  const liquid = valuePortfolio(snapshots);
  const staked = stakedHoldings(stakes, priceOf);
  const incompleteChains = new Set(
    staked.flatMap(({ symbol, chains }) =>
      chains
        .filter(({ usd }) => usd === undefined)
        .map(({ chainId }) => `${chainId}:${symbol}`),
    ),
  );
  const omittedStakeUsd = stakes.reduce((sum, stake) => {
    if (
      stake.isLoaned ||
      stake.kind === "pool" ||
      !incompleteChains.has(`${stake.chainId}:${stake.asset}`)
    )
      return sum;
    return (
      sum +
      contentsOf(stake).reduce(
        (acc, { symbol, amount }) =>
          acc + amount * (priceOf(stake.chainId, symbol) ?? 0),
        0,
      )
    );
  }, 0);
  const both = staked.reduce(
    (sum, { usd = 0 }) => sum + usd,
    liquid.total + omittedStakeUsd,
  );
  expect(both).toBeCloseTo(portfolio().total, 6);
});

it("holds every token on both chains, but copies nobody trades", () => {
  for (const snapshot of snapshots) {
    const { chainId, native, balances } = snapshot;
    const priceOf = priceBySymbol([snapshot]);
    expect(native.balance).toBeGreaterThan(0n);
    for (const { symbol, address, tags } of tokensOn(chainId)) {
      const traded = priceOf(chainId, symbol) !== undefined;
      if (tags.includes("bridged") && !traded) continue;
      expect(balances.get(address), `${symbol} on ${chainId}`).toBeGreaterThan(
        0n,
      );
    }
  }
});

it("prices every asset but the ones with no pool", () => {
  const unpriced = snapshots.flatMap((snapshot) => {
    const { chainId } = snapshot;
    const priceOf = priceBySymbol([snapshot]);
    return tokensOn(chainId).flatMap(({ symbol, tags }) =>
      tags.includes("bridged") || priceOf(chainId, symbol) !== undefined
        ? []
        : `${symbol} ${chainId}`,
    );
  });
  expect(unpriced.sort()).toEqual([
    "BASE 1",
    "POLY 1",
    "POLY 369",
    "TEAM 1",
    "WATER 1",
    "WATER 369",
  ]);
});

it.each([1, 369])("has every kind of stake in every state on %i", (chainId) => {
  const here = stakes.filter((stake) => stake.chainId === chainId);
  const kinds = new Set(here.map(({ kind }) => kind));
  expect(kinds).toEqual(
    new Set(["hex", "hsi", "icosa", "nft", "locked", "communis"]),
  );
  expect(new Set(here.map(({ status }) => status))).toEqual(
    new Set(["pending", "active", "ended", "free"]),
  );
  const assets = new Set(here.map(({ asset }) => asset));
  for (const symbol of [...STAKEABLE, "COM"])
    expect(assets, symbol).toContain(symbol);
  expect(here.some(({ latePenalty }) => latePenalty)).toBe(true);
});

it("can do everything there is to do with a stake Hedron holds", () => {
  const possible = new Set<HsiAction>();
  const deadlines: number[] = [];
  for (const stake of stakes) {
    for (const action of hsiActions(stake)) possible.add(action);
    const deadline = stake.kind === "hsi" && loanDeadline(stake.raw);
    if (deadline) deadlines.push(deadline);
  }
  expect([...possible].sort()).toEqual([
    "borrow",
    "pay",
    "repay",
    "sell",
    "tokenize",
    "unwrap",
  ]);
  // One loan is on time, and one is so late that anyone could take the stake.
  expect(deadlines).toHaveLength(2);
});
