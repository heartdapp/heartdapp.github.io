import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type BridgeStatus,
  type BridgeTransfer,
  feeOn,
  routeFrom,
} from "../src/lib/bridge";
import {
  confirmDemo,
  DEMO_ACCOUNT,
  DEMO_RECIPIENT,
  demoAction,
  demoBridge,
  demoBridgeStatus,
  demoBridgeTerms,
  demoBridgeTransfers,
  demoChainStaking,
  demoClaimBridge,
  demoCommunisMints,
  demoHex,
  demoLoan,
  demoMintable,
  demoSend,
  demoSnapshot,
  demoStakes,
  isDemoHash,
} from "../src/lib/demo";
import { portfolioChains } from "../src/lib/snapshot";
import {
  endQuote,
  isFree,
  isHexStake,
  newTShares,
  renewal,
  type StakeAction,
} from "../src/lib/stake-actions";
import {
  listStakes,
  STAKEABLE,
  type Stake,
  stakedAmounts,
  stakedHoldings,
} from "../src/lib/stakes";
import { balancesOf, type Transfer } from "../src/lib/transfer";
import {
  assetOf,
  priceBySymbol,
  tokensOn,
  valuePortfolio,
} from "../src/lib/valuation";

const chainIds = portfolioChains.map(({ id }) => id);
const snapshots = () => chainIds.map(demoSnapshot);
const stakesOn = (chainId: 1 | 369) =>
  listStakes([demoStakes(chainId)], demoChainStaking(chainId));
const allStakes = () => chainIds.flatMap(stakesOn);
const portfolio = () => valuePortfolio(snapshots(), stakedAmounts(allStakes()));
const held = (symbol: string, chainId: number) => {
  const found = balancesOf(snapshots(), assetOf(symbol)).find(
    (one) => one.chainId === chainId && one.symbol === symbol,
  );
  if (!found) throw new Error(`The demo has no ${symbol} on ${chainId}`);
  return found;
};
/** What the wallet has of a token, in whole ones. */
const amountOf = (symbol: string, chainId: 1 | 369) => {
  const token = tokensOn(chainId).find((one) => one.symbol === symbol);
  if (!token) throw new Error(`No ${symbol} on ${chainId}`);
  const { balances } = demoSnapshot(chainId);
  return Number(balances.get(token.address) ?? 0n) / 10 ** token.decimals;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** Approves and confirms, as the wallet and the network would. */
async function finish(sending: Promise<`0x${string}`>) {
  await vi.runAllTimersAsync();
  const hash = await sending;
  expect(isDemoHash(hash)).toBe(true);
  const confirming = confirmDemo(hash);
  await vi.runAllTimersAsync();
  await confirming;
}
const act = (action: StakeAction) => finish(demoAction(action));
const send = (transfer: Omit<Transfer, "from" | "to">) =>
  finish(demoSend({ from: DEMO_RECIPIENT, to: DEMO_RECIPIENT, ...transfer }));

// Each test leaves the wallet changed, so what it starts with is checked first.
describe("the demo wallet", () => {
  it("is worth about $20,000", () => {
    const { total } = portfolio();
    expect(total).toBeGreaterThan(19_500);
    expect(total).toBeLessThan(20_500);
  });

  it("holds every token on every chain, but copies nobody trades", () => {
    for (const snapshot of snapshots()) {
      const { chainId, native, balances } = snapshot;
      const priceOf = priceBySymbol([snapshot]);
      expect(native.balance).toBeGreaterThan(0n);
      for (const { symbol, address, tags } of tokensOn(chainId)) {
        const traded = priceOf(chainId, symbol) !== undefined;
        if (tags.includes("bridged") && !traded) continue;
        expect(
          balances.get(address),
          `${symbol} on ${chainId}`,
        ).toBeGreaterThan(0n);
      }
    }
  });

  it("splits into liquid assets and stakes without counting anything twice", () => {
    const priceOf = priceBySymbol(snapshots());
    const liquid = valuePortfolio(snapshots());
    const staked = stakedHoldings(allStakes(), priceOf);
    const both = staked.reduce((sum, { usd = 0 }) => sum + usd, liquid.total);
    expect(both).toBeCloseTo(portfolio().total, 6);
  });

  it("prices every asset but the ones with no pool", () => {
    const unpriced = portfolio().holdings.flatMap(({ symbol, chains }) =>
      chains.flatMap(({ usd, chainId }) =>
        usd === undefined ? `${symbol} ${chainId}` : [],
      ),
    );
    expect(unpriced.sort()).toEqual(["BASE 1", "POLY 1", "POLY 369", "TEAM 1"]);
  });

  it("has every kind of stake, in every state", () => {
    const stakes = allStakes();
    for (const symbol of [...STAKEABLE, "COM"])
      if (!["LUCKY", "TRIO"].includes(symbol))
        expect(stakes.map(({ asset }) => asset)).toContain(symbol);
    expect(new Set(stakes.map(({ kind }) => kind))).toEqual(
      new Set(["hex", "hsi", "icosa", "nft", "locked", "communis"]),
    );
    expect(new Set(stakes.map(({ status }) => status))).toEqual(
      new Set(["pending", "active", "ended", "free"]),
    );
    expect(stakes.some(({ latePenalty }) => latePenalty)).toBe(true);
    expect(stakes.some(({ isLoaned }) => isLoaned)).toBe(true);
    expect(stakes.some(({ kind, tokenId }) => kind === "hsi" && tokenId)).toBe(
      true,
    );
  });

  it("has something to do for every action", () => {
    expect(allStakes().some((one) => minted(one) > 0)).toBe(true);
    for (const id of chainIds)
      expect(demoCommunisMints(id, stakesOn(id)).size).toBeGreaterThan(0);
    expect(chainIds.some((id) => demoStakes(id).rewards.length > 0)).toBe(true);
    const renewals = chainIds.flatMap((id) =>
      stakesOn(id).map((one) => renewal(one, demoChainStaking(id))),
    );
    expect(renewals).toContain("extend");
    expect(renewals).toContain("restake");
    expect(
      allStakes().some(
        ({ kind, earned }) => kind === "communis" && earned.length > 0,
      ),
    ).toBe(true);
  });
});

const minted = (one: Stake) =>
  isHexStake(one) && isFree(one) ? demoMintable(one) : 0;
/** Finds a stake again after something changed it. */
const again = ({ key, chainId }: Stake) =>
  stakesOn(chainId).find((one) => one.key === key);
const hexStakes = () =>
  allStakes().flatMap((one) => (isHexStake(one) ? one : []));

describe("demo actions", () => {
  it("send tokens, ETH and PLS", async () => {
    for (const [symbol, chainId] of [
      ["USDC", 1],
      ["ETH", 1],
      ["PLS", 369],
      ["POLY", 369],
    ] as const) {
      const before = held(symbol, chainId);
      await send({ value: before.balance / 4n, held: before });
      expect(held(symbol, chainId).balance).toBe(
        before.balance - before.balance / 4n,
      );
    }
  });

  it("change nothing until they are confirmed", async () => {
    const before = held("DAI", 1);
    const sending = demoSend({
      from: DEMO_RECIPIENT,
      to: DEMO_RECIPIENT,
      value: before.balance,
      held: before,
    });
    await vi.runAllTimersAsync();
    await sending;
    expect(held("DAI", 1).balance).toBe(before.balance);
  });

  it("start a HEX stake, in the wallet or with Hedron", async () => {
    for (const hsi of [false, true]) {
      const before = held("HEX", 369).balance;
      const amount = 100_000n * 10n ** 8n;
      const count = stakesOn(369).length;
      await act({
        type: "stake",
        chainId: 369,
        symbol: "HEX",
        amount,
        days: 90,
        hsi,
      });
      expect(held("HEX", 369).balance).toBe(before - amount);
      const stakes = stakesOn(369);
      expect(stakes).toHaveLength(count + 1);
      const { hexDay } = demoChainStaking(369);
      const raw = expect.objectContaining({
        hearts: amount,
        stakedDays: 90,
        lockedDay: hexDay + 1,
        // As the form says before it is staked.
        shares: BigInt(
          Math.round(newTShares(amount, 90, demoHex().shareRate) * 1e12),
        ),
      });
      expect(stakes).toContainEqual(
        expect.objectContaining({ kind: hsi ? "hsi" : "hex", raw }),
      );
    }
  });

  it("stake every other token, twice into the same stake", async () => {
    for (const symbol of STAKEABLE) {
      if (symbol === "HEX") continue;
      const staked = () =>
        stakesOn(369).reduce(
          (sum, one) =>
            sum + (one.asset === symbol ? (one.staked?.amount ?? 0) : 0),
          0,
        );
      const { balance, decimals } = held(symbol, 369);
      const amount = balance / 4n;
      const whole = Number(amount) / 10 ** decimals;
      const before = staked();
      await act({ type: "stake", chainId: 369, symbol, amount });
      const count = stakesOn(369).length;
      await act({ type: "stake", chainId: 369, symbol, amount });
      expect(stakesOn(369), symbol).toHaveLength(count);
      expect(staked()).toBeCloseTo(before + 2 * whole, 3);
      expect(held(symbol, 369).balance).toBe(balance - 2n * amount);
    }
  });

  it("mint a stake's Hedron once", async () => {
    const ready = hexStakes().filter((one) => minted(one) > 0);
    expect(ready.length).toBeGreaterThan(0);
    for (const stake of ready) {
      const { chainId } = stake;
      const amount = minted(stake);
      const before = amountOf("HDRN", chainId);
      await act({ type: "hedron", chainId, stake });
      expect(amountOf("HDRN", chainId) - before).toBeCloseTo(amount, 2);
      expect(minted(stake)).toBe(0);
    }
  });

  it("mint a stake's Communis once, and stake as much of it as was asked", async () => {
    for (const chainId of chainIds) {
      const comStaked = () => demoStakes(chainId).communis.staked;
      const [[key, mint] = []] = demoCommunisMints(chainId, stakesOn(chainId));
      const stake = hexStakes().find((one) => one.key === key);
      if (!mint || !stake) throw new Error("Nothing to mint");
      const staking = mint.amount / 2n + mint.staking;
      const before = held("COM", chainId).balance;
      const staked = comStaked();
      await act({ type: "communis", chainId, stake, mint, staking });
      expect(comStaked() - staked).toBe(staking);
      expect(held("COM", chainId).balance - before).toBe(mint.amount - staking);
      const left = demoCommunisMints(chainId, stakesOn(chainId)).get(stake.key);
      expect(left?.bonus).not.toBe(mint.bonus);
    }
  });

  it("claim rewards and staked COM's bonus once", async () => {
    for (const chainId of chainIds) {
      for (const reward of demoStakes(chainId).rewards) {
        const before = amountOf(reward.ticker, chainId);
        await act({ type: "reward", chainId, reward });
        expect(amountOf(reward.ticker, chainId) - before).toBeCloseTo(
          reward.amount,
          3,
        );
      }
      expect(demoStakes(chainId).rewards).toEqual([]);
      const bonus = () =>
        stakesOn(chainId).find(({ kind }) => kind === "communis")?.earned[0];
      const due = bonus();
      if (!due) continue;
      const before = amountOf("COM", chainId);
      await act({ type: "bonus", chainId });
      expect((amountOf("COM", chainId) - before) / due.amount).toBeCloseTo(1);
      expect(bonus()).toBeUndefined();
    }
  });

  it("keep locked tokens in for the next stake", async () => {
    for (const chainId of chainIds) {
      const chain = demoChainStaking(chainId);
      for (const stake of stakesOn(chainId)) {
        const how = renewal(stake, chain);
        if (!how) continue;
        const total = () =>
          stakesOn(chainId).reduce(
            (sum, { asset, staked }) =>
              sum + (asset === stake.asset ? (staked?.amount ?? 0) : 0),
            0,
          );
        const before = total();
        await act({ type: "renew", chainId, stake, how });
        expect(total()).toBeCloseTo(before);
      }
      for (const stake of stakesOn(chainId))
        expect(renewal(stake, chain)).toBeUndefined();
    }
  });

  it("free HSIs that are NFTs or back a loan", async () => {
    for (const stake of hexStakes().filter((one) => !isFree(one))) {
      const { chainId } = stake;
      if (stake.isLoaned) {
        const loan = demoLoan(stake);
        const before = amountOf("HDRN", chainId);
        await act({ type: "repay", chainId, stake });
        expect(before - amountOf("HDRN", chainId)).toBeCloseTo(loan, 2);
      } else await act({ type: "unwrap", chainId, stake });
      const now = again(stake);
      expect(now && isFree(now)).toBe(true);
    }
  });

  it("end part of a lock and of staked COM", async () => {
    for (const kind of ["locked", "communis"] as const) {
      const stake = stakesOn(1).find((one) => one.kind === kind);
      if (!stake?.staked) throw new Error(`No ${kind} stake`);
      const decimals = kind === "locked" ? 8 : 12;
      const whole = Math.floor(stake.staked.amount / 4);
      const amount = BigInt(whole) * 10n ** BigInt(decimals);
      await act({ type: "end", chainId: 1, stake, amount });
      // Trillions of COM leave a floating-point number few decimals.
      const left = (again(stake)?.staked?.amount ?? 0) + whole;
      expect(left / stake.staked.amount).toBeCloseTo(1, 9);
    }
  });

  it("end each stake and pay what the screen says", async () => {
    for (const chainId of chainIds) {
      for (const stake of stakesOn(chainId)) {
        const { returned } = endQuote(stake, demoChainStaking(chainId));
        const before = returned.map(({ symbol }) => amountOf(symbol, chainId));
        await act({ type: "end", chainId, stake });
        returned.forEach(({ symbol, amount }, index) => {
          const paid = amountOf(symbol, chainId) - (before[index] ?? 0);
          expect(
            Math.abs(paid - amount),
            `${stake.key} ${symbol}`,
          ).toBeLessThan(0.01 + amount * 1e-9);
        });
        expect(again(stake)).toBeUndefined();
      }
      expect(stakesOn(chainId)).toEqual([]);
    }
  });
});

describe("the demo's bridge", () => {
  const statuses = (from: 1 | 369) =>
    demoBridgeTransfers(from).map(({ hash }) => demoBridgeStatus(hash).stage);
  /** What a transfer goes through, looking every second. */
  async function follow({ hash }: BridgeTransfer) {
    const stages: BridgeStatus["stage"][] = [];
    const start = Date.now();
    const now = vi.spyOn(Date, "now");
    for (let second = 0; second < 60; second += 1) {
      now.mockReturnValue(start + second * 1_000);
      const { stage } = demoBridgeStatus(hash);
      if (stages.at(-1) !== stage) stages.push(stage);
    }
    now.mockRestore();
    return stages;
  }
  async function cross(symbol: string, from: 1 | 369, to = DEMO_ACCOUNT) {
    const before = held(symbol, from);
    const route = routeFrom(from, symbol);
    if (!route) throw new Error(`No way across for ${symbol}`);
    const value = before.balance / 2n;
    const known = demoBridgeTransfers(from).length;
    await finish(demoBridge({ from: DEMO_ACCOUNT, to, value, route }));
    expect(held(symbol, from).balance).toBe(before.balance - value);
    const transfer = demoBridgeTransfers(from).at(-1);
    expect(demoBridgeTransfers(from)).toHaveLength(known + 1);
    if (!transfer) throw new Error("Nothing was sent");
    return { transfer, arriving: value - feeOn(value, demoBridgeTerms(route)) };
  }

  it("starts with one on its way and one to claim", () => {
    expect(statuses(1)).toEqual(["confirming"]);
    expect(statuses(369)).toEqual(["ready"]);
    for (const { hash } of demoBridgeTransfers(1))
      expect(isDemoHash(hash)).toBe(true);
  });

  it("brings what goes to PulseChain there by itself", async () => {
    const before = held("eHEX", 369).balance;
    const { transfer, arriving } = await cross("HEX", 1);
    expect(held("eHEX", 369).balance).toBe(before);
    expect(await follow(transfer)).toEqual([
      "confirming",
      "signing",
      "arrived",
    ]);
    expect(held("eHEX", 369).balance).toBe(before + arriving);
  });

  it("lets what goes to Ethereum be claimed once", async () => {
    const before = held("ETH", 1).balance;
    const { transfer, arriving } = await cross("WETH", 369);
    expect(await follow(transfer)).toEqual(["confirming", "signing", "ready"]);
    expect(held("ETH", 1).balance).toBe(before);
    await finish(demoClaimBridge(transfer));
    await finish(demoClaimBridge(transfer));
    expect(held("ETH", 1).balance).toBe(before + arriving);
    expect(demoBridgeStatus(transfer.hash)).toEqual({ stage: "arrived" });
  });

  it("doesn't add what went to someone else", async () => {
    const before = held("USDC", 369).balance;
    const { transfer } = await cross("USDC", 1, DEMO_RECIPIENT);
    await follow(transfer);
    expect(held("USDC", 369).balance).toBe(before);
  });
});
