import { type Address, erc20Abi, formatUnits, parseUnits } from "viem";
import type { Config } from "wagmi";
import { allow } from "../src/lib/allowance";
import {
  BRIDGE_ROUTES,
  type BridgeRoute,
  claimBridge,
  feeOn,
  otherChain,
  readBridgeStatus,
  readBridgeTerms,
  sendBridge,
} from "../src/lib/bridge";
import { readCommunisMints } from "../src/lib/communis";
import { DEMO_ACCOUNT, DEMO_RECIPIENT } from "../src/lib/demo";
import { pairAbi, portfolioChains, readSnapshot } from "../src/lib/snapshot";
import {
  endQuote,
  hsiActions,
  isFree,
  isHexStake,
  loanOffer,
  readLoan,
  readMintable,
  renewal,
  type StakeAction,
  salePrice,
  sendAction,
} from "../src/lib/stake-actions";
import {
  HEX,
  lockContract,
  readChainStaking,
  readStakes,
  stakeAbis,
} from "../src/lib/stake-reads";
import {
  type ChainStaking,
  listStakes,
  nextPeriod,
  STAKEABLE,
  type Stake,
  type StakeAmount,
} from "../src/lib/stakes";
import {
  canSwap,
  EXCHANGES,
  encodePath,
  isExhausted,
  isRevert,
  outOf,
  poolsOf,
  readSwapQuote,
  type SwapHop,
  type SwapQuote,
  sendSwap,
  swapAbis,
} from "../src/lib/swap";
import { sendToken, type TokenBalance, tokensIn } from "../src/lib/transfer";
import { type PriceOf, priceBySymbol, tokensOn } from "../src/lib/valuation";
import { signBridge } from "../src/mock/bridge";
import { slotOf } from "../src/mock/chain";
import { storeDay } from "../src/mock/days";
import { readMockHistory } from "../src/mock/history";
import type { ChainId, Lab } from "./lab";

/*
 * Does everything the site can do with the demo wallet, through the site's own code, and compares what each
 * contract paid with what the page would have said. Every attempt is undone before the next.
 */

const ME = DEMO_ACCOUNT;
type Labs = Record<ChainId, Lab>;

const wholeOf = (chainId: ChainId, symbol: string, amount: bigint) =>
  Number(
    formatUnits(
      amount,
      tokensOn(chainId).find((one) => one.symbol === symbol)?.decimals ?? 18,
    ),
  );

/** What a wallet has of a token, or of ETH or PLS, in its smallest unit. */
function balanceOf(
  { chainId, client }: Lab,
  symbol: string,
  owner: Address = ME,
): Promise<bigint> {
  const token = tokensOn(chainId).find((one) => one.symbol === symbol);
  return token
    ? client.readContract({
        address: token.address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [owner],
      })
    : client.getBalance({ address: owner });
}

export async function readEverything(config: Config, chainId: ChainId) {
  const chain = portfolioChains.find(({ id }) => id === chainId);
  if (!chain) throw new Error(`No chain ${chainId}`);
  const [snapshot, wallet, staking] = await Promise.all([
    readSnapshot(config, chain, ME),
    readStakes(config, chainId, ME),
    readChainStaking(config, chainId),
  ]);
  return {
    snapshot,
    wallet,
    staking,
    stakes: listStakes([wallet], staking),
  };
}

/** They don't depend on each other, so they can run side by side. */
export const PARTS = [1, 369, "bridge", "swaps"] as const;

/** All that was in these pools has been bought, so they only take the other token now. */
const SOLD_OUT = ["1 Uniswap V3 MAXI to USDC", "1 swap TEAM for USDC"];
class NoPrice extends Error {}

/** Default V3 probe headroom matching shipped snapshots (covers the full ~$20k Demo wallet). */
const DEFAULT_V3_PROBE_USD = 25_000;

export async function tryEverything(
  part: (typeof PARTS)[number],
  labs: Labs,
  config: Config,
  say: (text: string) => void = () => {},
  { v3ProbeUsd = DEFAULT_V3_PROBE_USD }: { v3ProbeUsd?: number } = {},
): Promise<string[]> {
  const problems: string[] = [];
  let tried = 0;

  /** Does one thing, and undoes it. */
  const attempt = (lab: Lab, name: string, run: () => Promise<void>) =>
    lab.trying(async () => {
      tried += 1;
      try {
        await run();
      } catch (error) {
        if (
          error instanceof NoPrice &&
          SOLD_OUT.includes(`${lab.chainId} ${name}`)
        )
          return;
        const { shortMessage, message, details } = error as Error & {
          shortMessage?: string;
          details?: string;
        };
        problems.push(
          `${lab.chainId} ${name}: ${shortMessage ?? message} ${details ?? ""}`,
        );
      }
    });
  const same = (what: string, got: number, said: number, orMore = false) => {
    // Numbers on the page have less precision than the contracts'.
    const least = Math.max(1e-6, Math.abs(said) * 2e-6);
    if (got - said < -least || (!orMore && got - said > least))
      throw new Error(`${what} is ${got}, and the page said ${said}`);
  };
  const act = async (lab: Lab, action: StakeAction) => {
    const hash = await sendAction(config, ME, action);
    const { status } = await lab.client.getTransactionReceipt({ hash });
    if (status !== "success") throw new Error("Reverted");
  };
  /** Compares what an action changes with what was said. */
  const pays = async (
    lab: Lab,
    amounts: StakeAmount[],
    run: () => Promise<void>,
    orMore = false,
  ) => {
    const read = () =>
      Promise.all(amounts.map(({ symbol }) => balanceOf(lab, symbol)));
    const before = await read();
    await run();
    const after = await read();
    for (const [index, { symbol, amount }] of amounts.entries())
      same(
        symbol,
        wholeOf(
          lab.chainId,
          symbol,
          (after[index] ?? 0n) - (before[index] ?? 0n),
        ),
        amount,
        orMore,
      );
  };

  const tryStake = async (
    lab: Lab,
    stake: Stake,
    chain: ChainStaking,
    all: Stake[],
  ) => {
    const { chainId } = lab;
    const { kind, asset, status, key } = stake;
    const name = `${kind} ${asset} ${status} ${key}`;
    const again = async () => {
      const { stakes, staking } = await readEverything(config, chainId);
      return { stake: stakes.find((one) => one.key === key), staking };
    };
    /**
     * What the page can't know yet is left out of what it says: Icosa adds a day's earnings once someone uses
     * it, and on a HEX stake's first day its penalty depends on what that day pays.
     */
    const orMore = (one: Stake, { hexDay }: ChainStaking) =>
      one.kind === "icosa" ||
      one.kind === "nft" ||
      (isHexStake(one) && one.raw.lockedDay === hexDay);
    const end = (one: Stake, on: ChainStaking, part?: bigint, whole?: number) =>
      pays(
        lab,
        endQuote(one, on, whole).returned,
        () => act(lab, { type: "end", chainId, stake: one, amount: part }),
        orMore(one, on),
      );
    const canEnd =
      (!isHexStake(stake) || isFree(stake)) &&
      (kind !== "locked" || !!stake.staked);

    if (canEnd)
      await attempt(lab, `end ${name}`, async () => {
        await end(stake, chain);
        const left = (await again()).stake;
        if (left?.staked) throw new Error("It is still there");
      });
    if ((kind === "locked" || kind === "communis") && stake.staked) {
      const whole = kind === "locked" ? stake.raw.amount : stake.raw.staked;
      await attempt(lab, `end part of ${name}`, async () => {
        const part = whole / 3n;
        await end(stake, chain, part, wholeOf(chainId, asset, part));
        await end(stake, chain, part, wholeOf(chainId, asset, part));
      });
    }

    const how = renewal(stake, chain);
    if (how)
      await attempt(lab, `${how} ${name}`, async () => {
        await act(lab, { type: "renew", chainId, stake, how });
        // Locking again can add it to another lock, so this looks at all of them.
        const next = (await readEverything(config, chainId)).stakes;
        const until = (list: Stake[], period: number) =>
          list.reduce(
            (sum, one) =>
              one.kind === "locked" &&
              one.asset === asset &&
              one.raw.expiryPeriod >= period
                ? sum + one.raw.amount
                : sum,
            0n,
          );
        if (stake.kind !== "locked") return;
        const { pool, amount } = stake.raw;
        const period = nextPeriod(chain.pools[pool]?.period ?? 0);
        if (until(next, period) !== until(all, period) + amount)
          throw new Error("It isn't locked for the next period");
      });

    if (isHexStake(stake) && isFree(stake) && status !== "pending")
      await attempt(lab, `mint HDRN for ${name}`, async () => {
        const amount = await readMintable(config, ME, stake);
        if (amount === 0) return;
        await pays(lab, [{ symbol: "HDRN", amount }], () =>
          act(lab, { type: "hedron", chainId, stake }),
        );
        const next = (await again()).stake;
        if (!next || !isHexStake(next)) throw new Error("It is gone");
        same("What is left", await readMintable(config, ME, next), 0);
      });

    if (stake.kind !== "hsi") return;
    const rate = async () =>
      (
        await lab.client.readContract({
          address: HEX,
          abi: stakeAbis.hex,
          functionName: "globalInfo",
        })
      )[2];
    for (const type of hsiActions(stake))
      await attempt(lab, `${type} ${name}`, async () => {
        const run = () => act(lab, { type, chainId, stake });
        const hdrn = (amount: number) =>
          pays(lab, [{ symbol: "HDRN", amount }], run);
        if (type === "borrow") await hdrn(loanOffer(stake.raw));
        else if (type === "pay" || type === "repay")
          await hdrn(-(await readLoan(config, ME, stake, type)));
        else if (type === "sell")
          await pays(
            lab,
            [{ symbol: "ICSA", amount: salePrice(stake.raw, await rate()) }],
            run,
          );
        else await run();

        const next = await again();
        if (type === "sell") {
          if (next.stake) throw new Error("It is still there");
          return;
        }
        if (next.stake?.kind !== "hsi") throw new Error("It is gone");
        if ((type === "tokenize") !== (next.stake.tokenId !== undefined))
          throw new Error("The NFT is wrong");
        if (["borrow", "pay"].includes(type) !== !!next.stake.isLoaned)
          throw new Error("The loan is wrong");
        // And everything that is possible after it.
        for (const then of hsiActions(next.stake))
          if (next.stake.kind === "hsi")
            await attempt(lab, `${type}, ${then} ${name}`, () =>
              act(lab, {
                type: then,
                chainId,
                stake: next.stake as typeof stake,
              }),
            );
        if (isFree(next.stake))
          await attempt(lab, `${type}, end ${name}`, () =>
            end(next.stake as typeof stake, next.staking),
          );
      });
  };

  const tryChain = async (lab: Lab, note: string) => {
    const { chainId } = lab;
    const { snapshot, wallet, staking, stakes } = await readEverything(
      config,
      chainId,
    );
    say(`${chainId}${note}: ${stakes.length} stakes`);
    for (const symbol of ["DECI", "LUCKY", "TRIO", "BASE"] as const) {
      const recorded = await lab.read(
        lockContract(symbol),
        BigInt(slotOf(ME, 6n)),
      );
      const sum = stakes.reduce(
        (total, one) =>
          one.kind === "locked" && one.asset === symbol
            ? total + one.raw.amount
            : total,
        0n,
      );
      if (recorded !== sum)
        problems.push(
          `${chainId}${note} ${symbol} USER_AMOUNT_STAKED (${recorded}) !== sum of locks (${sum})`,
        );
    }
    for (const stake of stakes) await tryStake(lab, stake, staking, stakes);

    const mints = await readCommunisMints(
      config,
      ME,
      chainId,
      stakes,
      wallet.communis,
    );
    for (const [key, mint] of mints)
      for (const staking of [mint.staking, mint.amount])
        await attempt(lab, `mint COM for ${key}`, async () => {
          const stake = stakes.find((one) => one.key === key);
          if (!stake || !isHexStake(stake)) throw new Error("No stake");
          const due = stakes.find(({ kind }) => kind === "communis")?.earned[0];
          await pays(
            lab,
            [
              {
                symbol: "COM",
                // Communis pays the bonus that is due along with any mint.
                amount:
                  wholeOf(chainId, "COM", mint.amount - staking) +
                  (due?.amount ?? 0),
              },
            ],
            () => act(lab, { type: "communis", chainId, stake, mint, staking }),
          );
        });

    const bonus = stakes.find(({ kind }) => kind === "communis")?.earned;
    if (bonus?.length)
      await attempt(lab, "claim the COM bonus", () =>
        pays(lab, bonus, () => act(lab, { type: "bonus", chainId })),
      );
    for (const reward of wallet.rewards)
      await attempt(
        lab,
        `claim ${reward.ticker} for ${reward.symbol} ${reward.stakeId}`,
        () =>
          pays(lab, [{ symbol: reward.ticker, amount: reward.amount }], () =>
            act(lab, { type: "reward", chainId, reward }),
          ),
      );

    const [coin, ...tokens] = tokensIn([snapshot]);
    if (!coin) throw new Error("No tokens");
    for (const held of [coin, ...tokens].filter(({ balance }) => balance > 0n))
      await attempt(lab, `send ${held.symbol}`, async () => {
        const value = held.token ? held.balance : held.balance / 2n;
        await sendToken(config, { from: ME, to: DEMO_RECIPIENT, value, held });
        const got = await balanceOf(lab, held.symbol, DEMO_RECIPIENT);
        if (got < value) throw new Error(`Only ${got} arrived`);
      });

    for (const { symbol, decimals, balance } of tokens) {
      if (!STAKEABLE.has(symbol)) continue;
      const amount = balance / 4n;
      const adding = wallet.icosa.some(
        ({ kind }) => kind === symbol.toLowerCase(),
      );
      const kinds =
        symbol === "HEX"
          ? [
              { days: 1 },
              { days: 5555 },
              { days: 365, hsi: true },
              { days: 5555, hsi: true },
            ]
          : [adding ? { adding } : {}];
      for (const more of kinds)
        await attempt(
          lab,
          `stake ${symbol} ${JSON.stringify(more)}`,
          async () => {
            await pays(
              lab,
              [{ symbol, amount: -Number(formatUnits(amount, decimals)) }],
              () =>
                act(lab, { type: "stake", chainId, symbol, amount, ...more }),
            );
            const next = await readEverything(config, chainId);
            const added = next.stakes.filter(
              ({ key }) => !stakes.some((one) => one.key === key),
            );
            for (const stake of added)
              await tryStake(lab, stake, next.staking, next.stakes);
          },
        );
      // Icosa starts one over when there is none.
      if (adding)
        await attempt(lab, `end and restart ${symbol}`, async () => {
          const stake = stakes.find(
            (one) => one.kind === "icosa" && one.asset === symbol,
          );
          if (!stake) throw new Error("No stake");
          await act(lab, { type: "end", chainId, stake });
          await act(lab, { type: "stake", chainId, symbol, amount });
          const next = await readEverything(config, chainId);
          for (const one of next.stakes)
            if (one.key === stake.key)
              await tryStake(lab, one, next.staking, next.stakes);
        });
    }

    const wrapped = `W${coin.symbol}`;
    await attempt(lab, `wrap ${coin.symbol}`, async () => {
      const amount = coin.balance / 10n;
      const whole = Number(formatUnits(amount, 18));
      await pays(lab, [{ symbol: wrapped, amount: whole }], () =>
        act(lab, { type: "wrap", chainId, amount }),
      );
      await pays(lab, [{ symbol: wrapped, amount: -whole }], () =>
        act(lab, { type: "wrap", chainId, amount, back: true }),
      );
    });
  };

  const tryRoute = async (route: BridgeRoute) => {
    const { from, symbol, arrives } = route;
    const lab = labs[from];
    const there = labs[otherChain(from)];
    const name = `bridge ${symbol}`;
    const balance = await balanceOf(lab, symbol);
    if (balance === 0n) return;
    await there.trying(() =>
      attempt(lab, name, async () => {
        const terms = await readBridgeTerms(config, route);
        // Some ETH or PLS has to stay for the fee.
        const all = route.by === "router" ? balance / 2n : balance;
        const value = all > terms.max ? terms.max : all;
        if (value < terms.min)
          throw new Error(`The bridge takes no less than ${terms.min}`);
        const before = await balanceOf(there, arrives, DEMO_RECIPIENT);
        const hash = await sendBridge(
          config,
          { from: ME, to: DEMO_RECIPIENT, value, route },
          () => {},
        );
        const transfer = (await readMockHistory(config, ME, from)).find(
          (one) => one.hash === hash,
        );
        if (!transfer) throw new Error("It isn't in the history");
        if (transfer.symbol !== symbol || transfer.arrives !== arrives)
          throw new Error(
            `It is listed as ${transfer.symbol} to ${transfer.arrives}`,
          );
        const stage = async () =>
          (await readBridgeStatus(config, transfer)).stage;
        if ((await stage()) !== "confirming") throw new Error("No waiting");
        await lab.mine(70);
        if ((await stage()) !== "signing") throw new Error("Nobody to sign");
        for (;;)
          if (!(await signBridge(labs[369].chain, from, transfer))) break;
        if (from === 369) {
          if ((await stage()) !== "ready") throw new Error("Not ready");
          await claimBridge(config, ME, transfer);
        }
        const last = await stage();
        if (last !== "arrived") throw new Error(`It ended as ${last}`);
        const got = (await balanceOf(there, arrives, DEMO_RECIPIENT)) - before;
        if (got !== value - feeOn(value, terms))
          throw new Error(`${got} of ${value} arrived`);
      }),
    );
  };

  /** Swaps, and checks that it takes and pays what was said, to the last digit. */
  const swap = async (lab: Lab, quote: SwapQuote) => {
    const { chainId, exchange, from, to, amountIn, amountOut } = quote;
    // Before the balances are read, so nothing but the swap costs gas in between.
    if (from.token)
      await allow(
        config,
        ME,
        {
          chainId,
          token: from.token,
          spender: exchange.router,
          amount: amountIn,
        },
        () => {},
      );
    const read = () =>
      Promise.all([balanceOf(lab, from.symbol), balanceOf(lab, to.symbol)]);
    const before = await read();
    const hash = await sendSwap(config, ME, { quote, minimum: amountOut });
    const receipt = await lab.client.getTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error("Reverted");
    const after = await read();
    const gas = receipt.gasUsed * receipt.effectiveGasPrice;
    const took = before[0] - after[0] - (from.token ? 0n : gas);
    const paid = after[1] - before[1] + (to.token ? 0n : gas);
    if (took !== amountIn) throw new Error(`It took ${took} of ${amountIn}`);
    if (paid !== amountOut)
      throw new Error(`It paid ${paid}, and the page said ${amountOut}`);
    if ((await balanceOf(lab, to.symbol, exchange.router)) > 0n)
      throw new Error("Some was left behind");
  };

  /** Goes through every pool both ways, so that Demo has all of what it takes. */
  const tryPools = async (
    lab: Lab,
    tokens: TokenBalance[],
    prices: PriceOf,
  ) => {
    const { chainId, client } = lab;
    const at = (address: Address) => {
      const token = tokens.find((one) => one.token === address);
      if (!token) throw new Error(`${address} isn't listed`);
      return token;
    };
    for (const exchange of EXCHANGES.filter((one) => one.chainId === chainId))
      for (const pool of poolsOf(exchange))
        for (const [from, to] of [
          pool.tokens,
          [pool.tokens[1], pool.tokens[0]] as const,
        ]) {
          const hops: SwapHop[] = [{ pool, from, to }];
          const held = at(from);
          const wanted = at(to);
          const pays = async (amount: bigint) => {
            if (exchange.quoter) {
              const quoted = await client
                .simulateContract({
                  address: exchange.quoter,
                  abi: swapAbis.quoter,
                  functionName: "quoteExactInput",
                  args: [encodePath(hops), amount],
                })
                .catch((error: unknown) => {
                  if (isRevert(error)) return undefined;
                  throw error;
                });
              return !quoted || quoted.result[1].some(isExhausted)
                ? 0n
                : quoted.result[0];
            }
            const [reserve0, reserve1] = await client.readContract({
              address: pool.address,
              abi: pairAbi,
              functionName: "getReserves",
            });
            return outOf(
              amount,
              from === pool.tokens[0]
                ? [reserve0, reserve1]
                : [reserve1, reserve0],
              pool.fee,
            );
          };
          await attempt(
            lab,
            `${exchange.name} ${pool.version} ${held.symbol} to ${wanted.symbol}`,
            async () => {
              // More than the wallet is worth, so nothing it can try goes further than this.
              const price = prices(chainId, held.symbol);
              if (pool.version === "V3")
                await pays(
                  price
                    ? parseUnits(
                        (v3ProbeUsd / price).toFixed(held.decimals),
                        held.decimals,
                      )
                    : held.balance * 4n,
                );
              // As much as the pool can take.
              for (let amount = held.balance; amount > 0n; amount /= 4n) {
                const amountOut = await pays(amount);
                if (amountOut === 0n) continue;
                await swap(lab, {
                  chainId,
                  exchange,
                  hops,
                  from: held,
                  to: wanted,
                  amountIn: amount,
                  amountOut,
                  fee: 0,
                  impact: 0,
                });
                return;
              }
              if (held.balance > 0n) throw new NoPrice("It takes nothing");
            },
          );
        }
  };

  /** Swaps every token for the main ones and back, the way the page does. */
  const trySwaps = async (lab: Lab) => {
    const { chainId } = lab;
    const { snapshot } = await readEverything(config, chainId);
    const tokens = tokensIn([snapshot]);
    say(`${chainId}: swaps of ${tokens.length} tokens`);
    await tryPools(lab, tokens, priceBySymbol([snapshot]));
    const main = tokens.filter(({ symbol, token }) =>
      token ? ["HEX", chainId === 1 ? "USDC" : "DAI"].includes(symbol) : true,
    );
    for (const from of tokens.filter(({ balance }) => balance > 0n))
      for (const to of tokens) {
        if (!canSwap(from, to)) continue;
        if (!main.includes(to) && from.token) continue;
        await attempt(lab, `swap ${from.symbol} for ${to.symbol}`, async () => {
          let amount = from.token ? from.balance : from.balance / 2n;
          for (; amount > 0n; amount /= 4n) {
            const quote = await readSwapQuote(config, { from, to, amount });
            if (quote) return swap(lab, quote);
          }
          throw new NoPrice("No price");
        });
      }
  };

  if (part === "swaps") {
    for (const lab of Object.values(labs)) await trySwaps(lab);
  } else if (part === "bridge") {
    say(`The bridge: ${BRIDGE_ROUTES.length} ways across`);
    for (const route of BRIDGE_ROUTES) await tryRoute(route);
  } else {
    const lab = labs[part];
    await tryChain(lab, "");
    // The page can stay open past midnight.
    await lab.trying(async () => {
      await lab.skipDays(1);
      await storeDay(lab.chain);
      await tryChain(lab, " a day later");
    });
  }
  say(`Tried ${tried} things, ${problems.length} went wrong`);
  return problems;
}
