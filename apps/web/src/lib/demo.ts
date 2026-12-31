import {
  type Address,
  formatUnits,
  getAddress,
  type Hash,
  numberToHex,
  parseUnits,
} from "viem";
import {
  arrivesByItself,
  type BridgeRoute,
  type BridgeSend,
  type BridgeStatus,
  type BridgeTerms,
  type BridgeTransfer,
  feeOn,
  otherChain,
} from "./bridge";
import {
  type CommunisMint,
  type CommunisPaid,
  type CommunisWallet,
  communisMint,
} from "./communis";
import { portfolioChains } from "./snapshot";
import {
  endQuote,
  type HexKind,
  newTShares,
  type StakeAction,
} from "./stake-actions";
import {
  type AccountStakes,
  type ChainStaking,
  communisBonus,
  HEDRON_FIRST_DAY,
  type HsiStake,
  hexDate,
  type IcosaStake,
  icosaTerm,
  type LockedStake,
  type LockReward,
  lockOf,
  mintableHdrn,
  nextPeriod,
  type PoolStake,
  type Stake,
} from "./stakes";
import type { ChainId, Transfer } from "./transfer";
import { type ChainSnapshot, poolsOn, tokensOn } from "./valuation";

/*
 * Demo mode's wallet. It holds every token with a price and every kind of stake, about $20,000 in all, and
 * lives in memory: nothing here reads a chain or asks a wallet, and reloading the page starts it over.
 */

/** Made up, so nobody has its key. */
export const DEMO_ACCOUNT = getAddress(
  "0xde30de30de30de30de30de30de30de30de30de30",
);
/** Fills in Send, so it can be shown without an address at hand. */
export const DEMO_RECIPIENT = getAddress(
  "0x1234567890123456789012345678901234567890",
);
export const isDemo = (account: Address | undefined) =>
  account === DEMO_ACCOUNT;

/**
 * Set by hand from December 2026's market. A token without one has no pool to price it live either. Most
 * copies of a token on the other chain are like that, so the wallet starts without them.
 */
const PRICES: Record<ChainId, Record<string, number>> = {
  1: {
    WETH: 1644,
    USDC: 1,
    DAI: 1,
    HEX: 0.000382,
    HDRN: 2.865e-9,
    ICSA: 0.002237,
    COM: 2.88e-13,
    MAXI: 0.000456,
    DECI: 0.000407,
    LUCKY: 0.000442,
    TRIO: 0.000481,
    pHEX: 0.0011,
    WPLS: 4.8e-6,
  },
  369: {
    WPLS: 4.8e-6,
    DAI: 1,
    HEX: 0.0011084,
    HDRN: 3.115e-9,
    ICSA: 0.003536,
    COM: 1.11e-12,
    MAXI: 0.001639,
    DECI: 0.001225,
    LUCKY: 0.001575,
    TRIO: 0.00161,
    BASE: 0.001917,
    TEAM: 0.0003575,
    PLSX: 3.211e-6,
    INC: 0.1929,
    eHEX: 0.000382,
    USDC: 1,
    WETH: 1644,
  },
};

const BALANCES: Record<ChainId, Record<string, number>> = {
  1: {
    ETH: 1.8842,
    WETH: 0.42,
    USDC: 1_850.25,
    DAI: 640.5,
    HEX: 1_482_350.42,
    HDRN: 42_500_000_000,
    ICSA: 68_400,
    COM: 95_000_000_000_000,
    MAXI: 512_300,
    DECI: 348_000,
    LUCKY: 221_500,
    TRIO: 164_200,
    BASE: 98_750,
    TEAM: 41_000,
    POLY: 12_500,
    pHEX: 21_000,
    WPLS: 3_600_000,
  },
  369: {
    PLS: 118_400_000,
    WPLS: 22_750_000,
    DAI: 1_275.8,
    HEX: 1_236_900.75,
    HDRN: 61_000_000_000,
    ICSA: 84_250,
    COM: 73_000_000_000_000,
    MAXI: 405_600,
    DECI: 296_500,
    LUCKY: 187_300,
    TRIO: 142_800,
    BASE: 131_400,
    TEAM: 385_000,
    POLY: 27_800,
    PLSX: 141_600_000,
    INC: 2_460,
    eHEX: 96_000,
    USDC: 45.5,
    WETH: 0.021,
  },
};

/** Close to what HEX pays and charges now, the same on both chains. */
const HEARTS_PER_SHARE_PER_DAY = 2e-4;
const SHARE_RATE = 485_000;
/** Close to all there is of each, which Icosa's terms depend on. */
const SUPPLIES: Record<string, number> = { HDRN: 2e13, ICSA: 2e8 };
const DAY_MS = 86_400_000;

const hexToday = () => Math.floor((Date.now() - hexDate(0)) / DAY_MS);
const hedronToday = () => hexToday() - HEDRON_FIRST_DAY;
const toUnits = (amount: number, decimals: number) =>
  parseUnits(amount.toFixed(decimals), decimals);

interface DemoWallet {
  native: bigint;
  tokens: Map<string, bigint>;
  /** Like HSIs, these keep count of the days claimed from Hedron. */
  hex: HsiStake[];
  hsis: HsiStake[];
  icosa: IcosaStake[];
  locked: LockedStake[];
  rewards: LockReward[];
  communis: CommunisWallet;
  /** The COM that HEX stakes have minted, by their ID. */
  minted: Map<number, CommunisPaid>;
}

let lastStakeId = 912_000;

/** A HEX stake that locked `served` days ago. Shares were cheaper then. */
function hexStake(
  hearts: bigint,
  stakedDays: number,
  served: number,
  hedron: Partial<HsiStake> = {},
): HsiStake {
  const today = hexToday();
  const lockedDay = today - served;
  const shareRate = Math.round(
    (SHARE_RATE * Math.min(lockedDay, today)) / today,
  );
  lastStakeId += 1;
  return {
    id: lastStakeId,
    index: 0,
    hearts,
    shares: BigInt(
      Math.round(newTShares(hearts, stakedDays, BigInt(shareRate)) * 1e12),
    ),
    lockedDay,
    stakedDays,
    unlockedDay: 0,
    address: numberToHex(lastStakeId, { size: 20 }),
    mintedDays: 0,
    launchBonus: 0,
    isLoaned: false,
    ...hedron,
  };
}

function icosaStake(
  kind: IcosaStake["kind"],
  served: number,
  { amount = 0, icsa = 0, hdrn = 0, tokenId }: Record<string, number>,
): IcosaStake {
  const day = hedronToday() - served;
  return {
    kind,
    tokenId: tokenId === undefined ? undefined : BigInt(tokenId),
    amount: toUnits(amount, 9),
    startDay: day,
    termDay: day,
    minDays: kind === "nft" ? 0 : 180,
    earnedIcsa: toUnits(icsa, 9),
    earnedHdrn: toUnits(hdrn, 9),
  };
}

const lockedStake = (
  symbol: string,
  amount: number,
  expiryPeriod: number,
  id = expiryPeriod,
): LockedStake => ({
  id,
  symbol,
  pool: lockOf(symbol)?.pool ?? symbol,
  amount: toUnits(amount, 8),
  expiryPeriod,
});

/** The pools' real sizes and terms, as if each had served as long as it has now. */
const POOL_STAKES = {
  MAXI: { hex: 294_323_604, supply: 274_546_065, served: 1704, period: 1 },
  DECI: { hex: 565_991_988, supply: 565_991_988, served: 1555, period: 1 },
  LUCKY: { hex: 74_985_502, supply: 74_985_502, served: 1555, period: 1 },
  TRIO: { hex: 57_780_808, supply: 40_379_471, served: 435, period: 3 },
  BASE: { hex: 57_397_512, supply: 43_540_547, served: 43, period: 9 },
};
const MAXI_DAYS = 5555;

const hearts = (hex: number) => toUnits(hex, 8);

/** COM staked, half of it as Communis asks, with its next bonus due in some days. */
const communisStake = (staked: number, dueIn: number): CommunisWallet => ({
  staked: toUnits(staked, 12),
  needed: toUnits(staked / 2, 12),
  bonusDay: hexToday() + dueIn,
  ended: { stakedDays: 0, day: 0, shares: 0n },
});

const startingStakes = (): Record<
  ChainId,
  Omit<DemoWallet, "native" | "tokens">
> => ({
  1: {
    hex: [
      hexStake(hearts(1_250_000), 5555, 1420),
      hexStake(hearts(400_000), 365, 120),
    ],
    hsis: [
      hexStake(hearts(600_000), 3333, 900, { mintedDays: 640 }),
      hexStake(hearts(350_000), 5555, 1100, {
        mintedDays: 1100,
        tokenId: 4821n,
      }),
    ],
    icosa: [
      icosaStake("hdrn", 210, { amount: 18_000_000_000, icsa: 3_150 }),
      icosaStake("nft", 900, { tokenId: 1187, icsa: 6_400 }),
    ],
    locked: [lockedStake("DECI", 120_000, 1), lockedStake("BASE", 45_000, 9)],
    rewards: [],
    communis: communisStake(40_000_000_000_000, 38),
    minted: new Map(),
  },
  369: {
    hex: [
      hexStake(hearts(900_000), 5555, 1500),
      // Over, and still in HEX's two weeks of grace.
      hexStake(hearts(250_000), 1000, 1005),
      // Late enough to lose some.
      hexStake(hearts(180_000), 365, 425),
      // Locks at the start of the next day.
      hexStake(hearts(150_000), 730, -1),
    ],
    hsis: [
      hexStake(hearts(500_000), 5555, 800, { mintedDays: 520 }),
      hexStake(hearts(300_000), 2500, 1200, {
        mintedDays: 1000,
        tokenId: 7302n,
      }),
      hexStake(hearts(200_000), 5555, 700, { mintedDays: 700, isLoaned: true }),
    ],
    icosa: [
      icosaStake("icsa", 400, {
        amount: 52_000,
        icsa: 8_730,
        hdrn: 1_900_000_000,
      }),
      icosaStake("hdrn", 95, { amount: 24_000_000_000, icsa: 1_480 }),
      icosaStake("nft", 640, { tokenId: 2046, icsa: 5_120 }),
    ],
    locked: [
      lockedStake("DECI", 150_000, 1),
      lockedStake("LUCKY", 95_000, 1),
      lockedStake("TRIO", 80_000, 3),
      // Committed to the pool's next stake as well.
      lockedStake("BASE", 60_000, 11, 7),
      // Its last period is over, so it can leave.
      lockedStake("TEAM", 140_000, 7),
    ],
    rewards: [
      { symbol: "BASE", stakeId: 7, period: 7, ticker: "BASE", amount: 1_240 },
      { symbol: "TEAM", stakeId: 7, period: 7, ticker: "HEX", amount: 5_310 },
      { symbol: "TEAM", stakeId: 7, period: 7, ticker: "MAXI", amount: 860 },
    ],
    communis: communisStake(55_000_000_000_000, -12),
    minted: new Map(),
  },
});

let wallets: Record<ChainId, DemoWallet> | undefined;

/** What the wallet has on a chain now. Set up on first use, so the dates count from then. */
function walletOn(chainId: number): DemoWallet {
  if (!wallets) {
    const stakes = startingStakes();
    const start = (id: ChainId, native: string): DemoWallet => ({
      ...stakes[id],
      native: toUnits(BALANCES[id][native] ?? 0, 18),
      tokens: new Map(
        tokensOn(id).map(({ symbol, address, decimals }) => [
          address,
          toUnits(BALANCES[id][symbol] ?? 0, decimals),
        ]),
      ),
    });
    wallets = { 1: start(1, "ETH"), 369: start(369, "PLS") };
  }
  return wallets[chainId as ChainId];
}

/** The demo wallet's balances, with pools whose reserves give the demo's prices. */
export function demoSnapshot(chainId: ChainId): ChainSnapshot {
  const { native, tokens } = walletOn(chainId);
  const chain = portfolioChains.find(({ id }) => id === chainId);
  const listed = new Map(
    tokensOn(chainId).map((token) => [
      token.address as string,
      { price: PRICES[chainId][token.symbol], decimals: token.decimals },
    ]),
  );
  // A million dollars on each side.
  const reserve = (address: string) => {
    const { price, decimals } = listed.get(address) ?? {};
    return price && decimals !== undefined && toUnits(1e6 / price, decimals);
  };
  return {
    chainId,
    native: {
      symbol: chain?.symbol ?? "",
      wrapped: chain?.wrapped ?? "",
      balance: native,
    },
    balances: new Map(tokens),
    pools: new Map(
      poolsOn(chainId).flatMap(({ address, tokens: pair }) => {
        const sides = pair?.map(reserve);
        return sides?.[0] && sides[1]
          ? [[address, { reserves: [sides[0], sides[1]] }]]
          : [];
      }),
    ),
  };
}

export function demoStakes(chainId: ChainId): AccountStakes {
  const { hex, hsis, icosa, locked, rewards, communis } = walletOn(chainId);
  const inOrder = (stakes: HsiStake[]) =>
    stakes.map((stake, index) => ({ ...stake, index }));
  return {
    chainId,
    hedronDay: hedronToday(),
    hex: inOrder(hex),
    hsis: inOrder(hsis),
    icosa,
    locked,
    rewards,
    communis,
  };
}

export function demoChainStaking(chainId: ChainId): ChainStaking {
  const hexDay = hexToday();
  const pools = Object.entries(POOL_STAKES).map(
    ([symbol, { hex, supply, served, period }]): [string, PoolStake] => {
      return [
        symbol,
        {
          stake: hexStake(
            hearts(hex),
            lockOf(symbol)?.stakeDays ?? MAXI_DAYS,
            served,
          ),
          supply: toUnits(supply, 8),
          period,
          reloadEndDay: 0,
        },
      ];
    },
  );
  return {
    chainId,
    hexDay,
    paidPerShare: Array.from(
      { length: hexDay + 1 },
      (_, day) => day * HEARTS_PER_SHARE_PER_DAY,
    ),
    pools: Object.fromEntries(pools),
  };
}

/** What a new stake's shares cost, and HEX's day. */
export const demoHex = () => ({
  shareRate: BigInt(SHARE_RATE),
  today: hexToday(),
});

export const demoSupply = (symbol: string) => toUnits(SUPPLIES[symbol] ?? 0, 9);

/** For the fee that sending all of the ETH or PLS leaves behind. */
export const DEMO_FEE_PER_GAS = 2_000_000_000n;

const stakeById = ({ hex, hsis }: DemoWallet, id: number) =>
  [...hex, ...hsis].find((stake) => stake.id === id);

/** The HDRN a stake can mint now. */
export function demoMintable({ chainId, raw }: HexKind): number {
  const stake = stakeById(walletOn(chainId), raw.id);
  return stake ? mintableHdrn(stake, hexToday()) : 0;
}

/** The COM each stake can mint now. */
export function demoCommunisMints(
  chainId: ChainId,
  stakes: Stake[],
): Map<string, CommunisMint> {
  const { communis, minted } = walletOn(chainId);
  const { shareRate, today: hexDay } = demoHex();
  return new Map(
    stakes.flatMap((stake) => {
      if (stake.kind !== "hex") return [];
      const paid = minted.get(stake.raw.id) ?? { start: 0n, end: 0n };
      const mint = communisMint(stake.raw, paid, communis, {
        hexDay,
        shareRate,
      });
      return mint ? [[stake.key, mint] as const] : [];
    }),
  );
}

/** Hedron lends what an HSI would mint in the rest of its term, and adds interest. */
export const demoLoan = ({ raw }: HexKind) =>
  (Number(raw.shares) / 1e12) * 1000 * (raw.stakedDays - 700) * 1.02;

const APPROVE_MS = 900;
const CONFIRM_MS = 1_400;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** What each demo transaction changes, by its made-up hash. */
const changes = new Map<Hash, () => void>();

/** Stands in for the wallet's approval. */
async function transact(change: () => void): Promise<Hash> {
  await wait(APPROVE_MS);
  const hash = numberToHex(changes.size + 1, { size: 32 });
  changes.set(hash, change);
  return hash;
}

export const isDemoHash = (hash: Hash) =>
  changes.has(hash) || bridged.some((one) => one.hash === hash);

/** Stands in for the network's confirmation. The balances and stakes change here. */
export async function confirmDemo(hash: Hash) {
  await wait(CONFIRM_MS);
  changes.get(hash)?.();
}

function add(chainId: ChainId, token: string | undefined, amount: bigint) {
  const wallet = walletOn(chainId);
  if (token)
    wallet.tokens.set(token, (wallet.tokens.get(token) ?? 0n) + amount);
  else wallet.native += amount;
}

const addressOf = (chainId: ChainId, symbol: string) =>
  tokensOn(chainId).find((token) => token.symbol === symbol)?.address;

export const demoSend = ({ value, held: { chainId, token } }: Transfer) =>
  transact(() => add(chainId, token, -value));

/** Adds whole tokens. */
function pay(chainId: ChainId, symbol: string, amount: number) {
  const token = tokensOn(chainId).find((one) => one.symbol === symbol);
  if (token) add(chainId, token.address, toUnits(amount, token.decimals));
}

function startDemo({
  chainId,
  symbol,
  amount,
  days = 0,
  hsi,
}: Extract<StakeAction, { type: "stake" }>) {
  const wallet = walletOn(chainId);
  add(chainId, addressOf(chainId, symbol), -amount);
  if (symbol === "HEX") {
    (hsi ? wallet.hsis : wallet.hex).push(hexStake(amount, days, -1));
    return;
  }
  if (symbol === "HDRN" || symbol === "ICSA") {
    const kind = symbol === "HDRN" ? "hdrn" : "icsa";
    const existing = wallet.icosa.find((one) => one.kind === kind);
    const total = (existing?.amount ?? 0n) + amount;
    wallet.icosa = [
      ...wallet.icosa.filter((one) => one !== existing),
      {
        ...(existing ?? icosaStake(kind, 0, {})),
        amount: total,
        termDay: hedronToday(),
        minDays: icosaTerm(total, demoSupply(symbol)),
      },
    ];
    return;
  }
  const { pool = symbol } = lockOf(symbol) ?? {};
  lockDemo(
    wallet,
    symbol,
    amount,
    nextPeriod(demoChainStaking(chainId).pools[pool]?.period ?? 1),
  );
}

/** Locking twice for the same period adds to the same lock. */
function lockDemo(
  wallet: DemoWallet,
  symbol: string,
  amount: bigint,
  period: number,
) {
  const same = wallet.locked.find(
    (one) => one.symbol === symbol && one.id === period,
  );
  wallet.locked = [
    ...wallet.locked.filter((one) => one !== same),
    {
      ...(same ?? lockedStake(symbol, 0, period)),
      amount: (same?.amount ?? 0n) + amount,
    },
  ];
}

/** Without tokens or rewards, a lock isn't listed. */
const isLeft = (rewards: LockReward[]) => (lock: LockedStake) =>
  lock.amount > 0n ||
  rewards.some(({ symbol, stakeId }) => {
    return symbol === lock.symbol && stakeId === lock.id;
  });

function endDemo({
  chainId,
  stake,
  amount,
}: Extract<StakeAction, { type: "end" }>) {
  const wallet = walletOn(chainId);
  const decimals = stake.kind === "communis" ? 12 : 8;
  const { returned } = endQuote(
    stake,
    demoChainStaking(chainId),
    amount === undefined ? undefined : Number(formatUnits(amount, decimals)),
  );
  for (const one of returned) pay(chainId, one.symbol, one.amount);
  switch (stake.kind) {
    case "hex":
    case "hsi": {
      const others = ({ id }: HsiStake) => id !== stake.raw.id;
      wallet.hex = wallet.hex.filter(others);
      wallet.hsis = wallet.hsis.filter(others);
      return;
    }
    case "icosa":
    case "nft":
      wallet.icosa = wallet.icosa.filter(
        ({ kind, tokenId }) =>
          kind !== stake.raw.kind || tokenId !== stake.raw.tokenId,
      );
      return;
    case "locked":
      wallet.locked = wallet.locked
        .map((one) =>
          one.symbol === stake.asset && one.id === stake.raw.id
            ? { ...one, amount: one.amount - (amount ?? one.amount) }
            : one,
        )
        .filter(isLeft(wallet.rewards));
      return;
    case "communis": {
      const { staked } = wallet.communis;
      wallet.communis = {
        ...wallet.communis,
        staked: staked - (amount ?? staked),
      };
    }
  }
}

function mintDemo({
  chainId,
  stake,
  mint,
  staking,
}: Extract<StakeAction, { type: "communis" }>) {
  const wallet = walletOn(chainId);
  const { id, shares, stakedDays } = stake.raw;
  const paid = wallet.minted.get(id) ?? { start: 0n, end: 0n };
  wallet.minted.set(id, { ...paid, [mint.bonus]: mint.amount });
  add(chainId, addressOf(chainId, "COM"), mint.amount - staking);
  const { communis } = wallet;
  wallet.communis = {
    ...communis,
    staked: communis.staked + staking,
    ...(mint.bonus === "end" && {
      needed: communis.needed + mint.amount / 2n,
      bonusDay: communis.needed ? communis.bonusDay : hexToday() + 91,
      ended: {
        stakedDays: Math.max(communis.ended.stakedDays, stakedDays),
        day: hexToday(),
        shares: communis.ended.shares + shares,
      },
    }),
    ...(mint.restake && { ended: { stakedDays: 0, day: 0, shares: 0n } }),
  };
}

export function demoAction(action: StakeAction) {
  const { chainId } = action;
  const wallet = walletOn(chainId);
  return transact(() => {
    switch (action.type) {
      case "stake":
        return startDemo(action);
      case "end":
        return endDemo(action);
      case "communis":
        return mintDemo(action);
      case "hedron": {
        const stake = stakeById(wallet, action.stake.raw.id);
        if (!stake) return;
        pay(chainId, "HDRN", demoMintable(action.stake));
        stake.mintedDays = Math.min(
          hexToday() - stake.lockedDay,
          stake.stakedDays,
        );
        return;
      }
      case "unwrap":
      case "repay": {
        const stake = stakeById(wallet, action.stake.raw.id);
        if (!stake) return;
        if (action.type === "unwrap") {
          stake.tokenId = undefined;
          return;
        }
        pay(chainId, "HDRN", -demoLoan(action.stake));
        stake.isLoaned = false;
        return;
      }
      case "renew": {
        const { raw } = action.stake;
        if (action.stake.kind !== "locked" || !("expiryPeriod" in raw)) return;
        const lock = wallet.locked.find(
          (one) => one.symbol === raw.symbol && one.id === raw.id,
        );
        const { period = 1 } = demoChainStaking(chainId).pools[raw.pool] ?? {};
        if (!lock) return;
        if (action.how === "extend") {
          lock.expiryPeriod = nextPeriod(period);
          return;
        }
        const { amount } = lock;
        lock.amount = 0n;
        lockDemo(wallet, raw.symbol, amount, nextPeriod(period));
        wallet.locked = wallet.locked.filter(isLeft(wallet.rewards));
        return;
      }
      case "reward": {
        const { reward } = action;
        pay(chainId, reward.ticker, reward.amount);
        wallet.rewards = wallet.rewards.filter((one) => one !== reward);
        wallet.locked = wallet.locked.filter(isLeft(wallet.rewards));
        return;
      }
      case "bonus": {
        const { communis } = wallet;
        const bonus = communisBonus(communis, hexToday());
        add(chainId, addressOf(chainId, "COM"), bonus);
        const { bonusDay } = communis;
        wallet.communis = {
          ...communis,
          bonusDay:
            bonusDay + 91 * (Math.floor((hexToday() - bonusDay) / 91) + 1),
        };
      }
    }
  });
}

interface DemoBridged extends BridgeTransfer {
  value: bigint;
  to: Address;
  /** How long a block takes. What is sent from the demo arrives in seconds, so there is something to see. */
  blockMs: number;
  /** Set once it has arrived. */
  done?: boolean;
}

const BLOCKS = 65;
const SIGNATURES = 5;
const QUICK_BLOCK_MS = 150;

function seeded(
  index: number,
  route: Pick<BridgeTransfer, "from" | "symbol" | "arrives">,
  amount: number,
  minutesAgo: number,
): DemoBridged {
  const hash = numberToHex(BigInt(index) << 128n, { size: 32 });
  const to = otherChain(route.from);
  const decimals =
    tokensOn(to).find(({ symbol }) => symbol === route.arrives)?.decimals ?? 18;
  return {
    ...route,
    key: hash,
    hash,
    amount,
    value: toUnits(amount, decimals),
    to: DEMO_ACCOUNT,
    sentAt: Date.now() - minutesAgo * 60_000,
    blockMs: 12_000,
  };
}

/** One is on its way and one is waiting to be claimed. */
const bridged: DemoBridged[] = [
  seeded(1, { from: 1, symbol: "USDC", arrives: "USDC" }, 320, 5),
  seeded(2, { from: 369, symbol: "DAI", arrives: "DAI" }, 249.25, 95),
];

export const demoBridgeTransfers = (from: ChainId): BridgeTransfer[] =>
  bridged.filter((one) => one.from === from);

/** What the bridge asks for in December 2026. */
export const demoBridgeTerms = ({ from, token }: BridgeRoute): BridgeTerms => {
  const { symbol, decimals = 18 } =
    tokensOn(from).find(({ address }) => address === token) ?? {};
  return {
    min: toUnits(symbol === "WPLS" ? 50_000 : 0.018, decimals),
    max: toUnits(500_000_000_000, decimals),
    fee: arrivesByItself(from) ? 0n : 3n * 10n ** 15n,
  };
};

/** Adds a transfer to the demo wallet, unless it went to someone else. */
function arrive(transfer: DemoBridged) {
  if (transfer.done) return;
  transfer.done = true;
  const chainId = otherChain(transfer.from);
  if (isDemo(transfer.to))
    add(chainId, addressOf(chainId, transfer.arrives), transfer.value);
}

export function demoBridgeStatus(hash: Hash): BridgeStatus {
  const transfer = bridged.find((one) => one.hash === hash);
  if (!transfer) return { stage: "sending" };
  if (transfer.done) return { stage: "arrived" };
  const { sentAt, blockMs, from } = transfer;
  const blocks = Math.floor((Date.now() - sentAt) / blockMs);
  if (blocks < BLOCKS)
    return { stage: "confirming", done: blocks, needed: BLOCKS };
  const signed = Math.floor((blocks - BLOCKS) / 4);
  if (signed < SIGNATURES)
    return { stage: "signing", done: signed, needed: SIGNATURES };
  if (!arrivesByItself(from)) return { stage: "ready" };
  arrive(transfer);
  return { stage: "arrived" };
}

export async function demoBridge({ to, value, route }: BridgeSend) {
  const { from, symbol, arrives, token, by } = route;
  const decimals =
    tokensOn(from).find(({ address }) => address === token)?.decimals ?? 18;
  const after = value - feeOn(value, demoBridgeTerms(route));
  const hash: Hash = await transact(() => {
    add(from, by === "router" ? undefined : token, -value);
    bridged.push({
      key: hash,
      hash,
      from,
      symbol,
      arrives,
      amount: Number(formatUnits(after, decimals)),
      value: after,
      to,
      sentAt: Date.now(),
      blockMs: QUICK_BLOCK_MS,
    });
  });
  return hash;
}

export const demoClaimBridge = ({ hash }: BridgeTransfer) =>
  transact(() => {
    const transfer = bridged.find((one) => one.hash === hash);
    if (transfer) arrive(transfer);
  });
