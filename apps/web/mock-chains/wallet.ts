import {
  diamondHandsClubAbi,
  hedronAbi,
  hexAbi,
  hexStakeInstanceManagerAbi,
  homeAmbAbi,
  icosaAbi,
  pulseXTokenAbi,
  teamAbi,
  weAreAllTheSAAbi,
} from "@heartdapp/contracts/abis";
import {
  type Address,
  erc20Abi,
  type Hash,
  type Hex,
  numberToHex,
  parseAbi,
  parseUnits,
} from "viem";
import type { Config } from "wagmi";
import {
  BRIDGE,
  type BridgeMessage,
  messageIn,
  routeFrom,
  sendBridge,
} from "../src/lib/bridge";
import { DEMO_ACCOUNT } from "../src/lib/demo";
import { newTShares } from "../src/lib/stake-actions";
import {
  HEDRON,
  HSIM,
  ICOSA,
  lockContract,
  WAATSA,
} from "../src/lib/stake-reads";
import { tokensOn } from "../src/lib/valuation";
import { HEX_ADDRESS, slotOf } from "../src/mock/chain";
import { storeDay } from "../src/mock/days";
import { MOCK_VALIDATORS } from "../src/mock/validators";
import type { ChainId, Lab } from "./lab";
import {
  moveHexStake,
  moveHsi,
  moveIcosaStake,
  moveLoan,
  moveLock,
  setCommunisStake,
  setEndedStake,
} from "./past";

const ME = DEMO_ACCOUNT;

/**
 * What the wallet can spend. The prices are the real ones, so these are chosen to add up to about $20,000 with
 * the stakes. Few of some copies exist, and the bridge can't take back more than there are.
 */
const BALANCES: Record<ChainId, Record<string, number>> = {
  1: {
    ETH: 1.3542,
    WETH: 0.42,
    USDC: 1_860.25,
    DAI: 1_015.5,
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
    WATER: 36.9,
    pHEX: 21_000,
    WPLS: 3_600_000,
    pHDRN: 1_500_000_000,
    pICSA: 2_400,
    pCOM: 600_000_000_000,
    pMAXI: 6_200,
    pDECI: 1_100,
    pLUCKY: 8.5,
    pTRIO: 1_600,
    pBASE: 2_900,
    pPOLY: 420,
    PLSX: 4_500_000,
    INC: 12.5,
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
    WATER: 369,
    PLSX: 141_600_000,
    INC: 2_460,
    eHEX: 96_000,
    USDC: 45.5,
    WETH: 0.085,
    eHDRN: 1_800_000_000,
    eICSA: 3_100,
    eCOM: 2_500_000_000_000,
    eMAXI: 7_400,
    eDECI: 6_300,
    eLUCKY: 5_200,
    eTRIO: 4_100,
    eBASE: 3_300,
    eTEAM: 2_700,
    ePOLY: 1_400,
    eWATER: 12.3,
  },
};

interface PastStake {
  hex: number;
  days: number;
  /** Days since it locked. Without it, the stake locks tomorrow. */
  served?: number;
}

/** One of each state a HEX stake can be in. */
const HEX_STAKES: Record<ChainId, Record<string, PastStake>> = {
  1: {
    long: { hex: 1_250_000, days: 5555, served: 1420 },
    recent: { hex: 400_000, days: 365, served: 120 },
    /** Over, and still in HEX's two weeks of grace. */
    done: { hex: 120_000, days: 800, served: 806 },
    /** Late enough to lose some. */
    late: { hex: 90_000, days: 500, served: 590 },
    /** Late too, but someone stopped its penalty. */
    settled: { hex: 60_000, days: 300, served: 340 },
    pending: { hex: 75_000, days: 1111 },
  },
  369: {
    long: { hex: 900_000, days: 5555, served: 1500 },
    recent: { hex: 220_000, days: 730, served: 95 },
    done: { hex: 250_000, days: 1000, served: 1005 },
    late: { hex: 180_000, days: 365, served: 425 },
    settled: { hex: 70_000, days: 400, served: 445 },
    pending: { hex: 150_000, days: 730 },
  },
};

interface PastHsi extends PastStake {
  /** Days of HDRN it has minted. */
  minted?: number;
  /** Held as an NFT, or behind a loan with some payments made. */
  as?: "nft" | { days: number; payments: number };
}

const HSIS: Record<ChainId, PastHsi[]> = {
  1: [
    { hex: 600_000, days: 3333, served: 900, minted: 640 },
    { hex: 350_000, days: 5555, served: 1100, minted: 1100, as: "nft" },
    {
      hex: 240_000,
      days: 5555,
      served: 650,
      minted: 610,
      as: { days: 95, payments: 3 },
    },
    { hex: 110_000, days: 700, served: 704, minted: 500 },
    { hex: 50_000, days: 365 },
  ],
  369: [
    { hex: 500_000, days: 5555, served: 800, minted: 520 },
    { hex: 300_000, days: 2500, served: 1200, minted: 1000, as: "nft" },
    {
      hex: 200_000,
      days: 5555,
      served: 700,
      minted: 660,
      // Far enough behind for anyone to take it.
      as: { days: 100, payments: 0 },
    },
    { hex: 90_000, days: 900, served: 907, minted: 700 },
    { hex: 65_000, days: 1500 },
  ],
};

/** Icosa keeps one stake of each token for a wallet. One of these has served its term and one hasn't. */
const ICOSA_STAKES = {
  1: { hdrn: [18_000_000_000, 60], icsa: [42_000, 400] },
  369: { hdrn: [24_000_000_000, 410], icsa: [52_000, 95] },
} as const;

/** We Are All the SA NFTs of about the right size. They come from whoever has them on the real chain. */
const NFTS: Record<ChainId, bigint> = { 1: 38n, 369: 38n };

/**
 * Locks by token, with the periods they serve. Without any, they serve the pool's next stake. Some have
 * served theirs, so their rewards are the ones those periods really paid.
 */
const LOCKS: Record<ChainId, [string, number, number[]?][]> = {
  1: [
    ["DECI", 120_000, [1]],
    ["DECI", 15_000],
    ["LUCKY", 60_000, [1]],
    ["TRIO", 45_000, [1]],
    ["TRIO", 30_000, [3]],
    ["BASE", 45_000, [9]],
    ["BASE", 25_000, [7]],
    ["TEAM", 90_000, [5, 7]],
    ["TEAM", 20_000, [9]],
  ],
  369: [
    ["DECI", 150_000, [1]],
    ["LUCKY", 95_000, [1]],
    ["LUCKY", 12_000],
    ["TRIO", 80_000, [1, 3]],
    ["BASE", 60_000, [9]],
    ["BASE", 35_000, [5]],
    ["BASE", 8_000],
    ["TEAM", 140_000, [7]],
    ["TEAM", 50_000, [9]],
    ["TEAM", 10_000],
  ],
};

const amountOf = (chainId: ChainId, symbol: string, amount: number) => {
  const token = tokensOn(chainId).find((one) => one.symbol === symbol);
  return parseUnits(
    amount.toFixed(token?.decimals ?? 18),
    token?.decimals ?? 18,
  );
};
const addressOf = (chainId: ChainId, symbol: string) => {
  const token = tokensOn(chainId).find((one) => one.symbol === symbol);
  if (!token) throw new Error(`No ${symbol} on ${chainId}`);
  return token.address;
};

/** Gives a wallet an amount of a token by writing it into the token's own list of balances. */
export async function deal(
  { client, read, write }: Lab,
  token: Address,
  owner: Address,
  amount: bigint,
) {
  const balance = () =>
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [owner],
    });
  for (let slot = 0n; slot < 60n; slot += 1n) {
    const at = BigInt(slotOf(owner, slot));
    const before = await read(token, at);
    await write(token, at, amount + 1n);
    if ((await balance()) === amount + 1n) {
      await write(token, at, amount);
      return;
    }
    await write(token, at, before);
  }
  throw new Error(`No balances in ${token}`);
}

/** PLSX and INC keep votes next to their balances, so theirs have to be minted via owner instead of deal(). */
const isVoting = (chainId: ChainId, symbol: string) =>
  chainId === 369 && ["PLSX", "INC"].includes(symbol);

/** HEX's shares cost more as time goes on. This is close to what they cost on an earlier day. */
const FIRST_SHARE_RATE = 100_000;

async function startHexStakes(lab: Lab) {
  const { chainId, client, send } = lab;
  const hex = { address: HEX_ADDRESS, abi: hexAbi } as const;
  const [info, day] = await Promise.all([
    client.readContract({ ...hex, functionName: "globalInfo" }),
    client.readContract({ ...hex, functionName: "currentDay" }),
  ]);
  const today = Number(day);
  const rateNow = Number(info[2]);
  const past = ({ hex: amount, days, served = 0 }: PastStake) => {
    const lockedDay = today - served;
    const rate = Math.round(
      FIRST_SHARE_RATE + ((rateNow - FIRST_SHARE_RATE) * lockedDay) / today,
    );
    const shares = newTShares(parseUnits(`${amount}`, 8), days, BigInt(rate));
    return { lockedDay, shares: BigInt(Math.round(shares * 1e12)) };
  };

  const stakes = Object.entries(HEX_STAKES[chainId]);
  for (const [index, [name, stake]] of stakes.entries()) {
    const amount = parseUnits(`${stake.hex}`, 8);
    await send(ME, HEX_ADDRESS, hexAbi, "stakeStart", [
      amount,
      BigInt(stake.days),
    ]);
    if (stake.served) await moveHexStake(lab, ME, index, past(stake));
    if (name === "settled") {
      const [id] = await client.readContract({
        ...hex,
        functionName: "stakeLists",
        args: [ME, BigInt(index)],
      });
      await send(ME, HEX_ADDRESS, hexAbi, "stakeGoodAccounting", [
        ME,
        BigInt(index),
        id,
      ]);
    }
  }

  const manager = {
    address: HSIM,
    abi: hexStakeInstanceManagerAbi,
  } as const;
  for (const stake of HSIS[chainId]) {
    const amount = parseUnits(`${stake.hex}`, 8);
    await send(ME, HEX_ADDRESS, erc20Abi, "approve", [HSIM, amount]);
    await send(ME, HSIM, manager.abi, "hexStakeStart", [
      amount,
      BigInt(stake.days),
    ]);
    const count = await client.readContract({
      ...manager,
      functionName: "hsiCount",
      args: [ME],
    });
    const place = count - 1n;
    const hsi = await client.readContract({
      ...manager,
      functionName: "hsiLists",
      args: [ME, place],
    });
    if (stake.served) await moveHsi(lab, hsi, past(stake), stake.minted ?? 0);
    if (stake.as === "nft")
      await send(ME, HSIM, manager.abi, "hexStakeTokenize", [place, hsi]);
    else if (stake.as) {
      await send(ME, HEDRON, hedronAbi, "loanInstanced", [place, hsi]);
      await moveLoan(lab, hsi, stake.as);
    }
  }
  return today;
}

async function findLiveWaatsaNft(
  lab: Lab,
  preferred: bigint,
): Promise<{ id: bigint; owner: Address }> {
  const { client } = lab;
  const waatsa = { address: WAATSA, abi: weAreAllTheSAAbi } as const;
  const icosa = { address: ICOSA, abi: icosaAbi } as const;
  const ownerIfActive = async (id: bigint): Promise<Address | undefined> => {
    try {
      const [owner, stake] = await Promise.all([
        client.readContract({
          ...waatsa,
          functionName: "ownerOf",
          args: [id],
        }),
        client.readContract({
          ...icosa,
          functionName: "nftStakes",
          args: [id],
        }),
      ]);
      if (stake[3]) return owner;
    } catch {
      return undefined;
    }
    return undefined;
  };
  const preferredOwner = await ownerIfActive(preferred);
  if (preferredOwner) return { id: preferred, owner: preferredOwner };
  const total = await client.readContract({
    ...waatsa,
    functionName: "totalSupply",
  });
  for (let i = 0n; i < total; i += 1n) {
    const id = await client.readContract({
      ...waatsa,
      functionName: "tokenByIndex",
      args: [i],
    });
    const owner = await ownerIfActive(id);
    if (owner) return { id, owner };
  }
  throw new Error(`No active WAATSA NFT found on chain ${lab.chainId}`);
}

async function startIcosaStakes(lab: Lab) {
  const { chainId, send } = lab;
  const { hdrn, icsa } = ICOSA_STAKES[chainId];
  const amount = parseUnits(`${hdrn[0]}`, 9);
  await send(ME, HEDRON, erc20Abi, "approve", [ICOSA, amount]);
  await send(ME, ICOSA, icosaAbi, "hdrnStakeStart", [amount]);
  await moveIcosaStake(lab, ME, "hdrn", hdrn[1]);
  await send(ME, ICOSA, icosaAbi, "icsaStakeStart", [
    parseUnits(`${icsa[0]}`, 9),
  ]);
  await moveIcosaStake(lab, ME, "icsa", icsa[1]);
  const { id: nft, owner } = await findLiveWaatsaNft(lab, NFTS[chainId]);
  await send(owner, WAATSA, weAreAllTheSAAbi, "transferFrom", [owner, ME, nft]);
}

async function startLocks(lab: Lab) {
  const { chainId, client, send } = lab;
  for (const [symbol, whole, periods] of LOCKS[chainId]) {
    const amount = parseUnits(`${whole}`, 8);
    const club = lockContract(symbol);
    if (symbol === "TEAM") await send(ME, club, teamAbi, "stakeTeam", [amount]);
    else {
      const token = addressOf(chainId, symbol);
      await send(ME, token, erc20Abi, "approve", [club, amount]);
      await send(ME, club, diamondHandsClubAbi, "joinClub", [amount]);
    }
    if (!periods) continue;
    const period = Number(
      await client.readContract({
        address: club,
        abi: diamondHandsClubAbi,
        functionName: "getCurrentPeriod",
      }),
    );
    await moveLock(lab, ME, symbol, period + 2 - (1 - (period % 2)), periods);
  }
}

/** Gives the bridge's contracts validators that can sign here, next to the real ones. */
async function addValidators(lab: Lab) {
  const { chainId, client, send } = lab;
  const validatorsAbi = parseAbi([
    "function owner() view returns (address)",
    "function addValidator(address validator)",
  ]);
  const address = await client.readContract({
    address: BRIDGE[chainId].messages,
    abi: homeAmbAbi,
    functionName: "validatorContract",
  });
  const owner = await client.readContract({
    address,
    abi: validatorsAbi,
    functionName: "owner",
  });
  for (const validator of MOCK_VALIDATORS)
    await send(owner, address, validatorsAbi, "addValidator", [validator]);
}

/** Starts a transfer over the bridge from the wallet, and returns what its validators have to sign. */
async function startTransfer(
  lab: Lab,
  config: Config,
  symbol: string,
  amount: number,
): Promise<{ hash: Hash; message: BridgeMessage }> {
  const { chainId, client } = lab;
  const route = routeFrom(chainId, symbol);
  if (!route) throw new Error(`${symbol} has no way over`);
  const hash = await sendBridge(
    config,
    { from: ME, to: ME, value: amountOf(chainId, symbol, amount), route },
    () => {},
  );
  const { logs } = await client.getTransactionReceipt({ hash });
  const message = messageIn(chainId, logs);
  if (!message) throw new Error("The bridge said nothing");
  return { hash, message };
}

/** Fills the demo wallet on both chains. Returns the transactions that Demo shows. */
export async function fillWallet(
  labs: Record<ChainId, Lab>,
  config: Config,
): Promise<Record<ChainId, Hash[]>> {
  for (const lab of Object.values(labs)) {
    const { chainId } = lab;
    // More than enough to stake from. What is left is set at the end.
    for (const { address, decimals, symbol } of tokensOn(chainId))
      if (!isVoting(chainId, symbol))
        await deal(lab, address, ME, 10n ** BigInt(decimals + 12));
    const today = await startHexStakes(lab);
    await startIcosaStakes(lab);
    await startLocks(lab);
    await setCommunisStake(lab, ME, {
      staked: parseUnits(
        chainId === 1 ? "40000000000000" : "55000000000000",
        12,
      ),
      needed: parseUnits(
        chainId === 1 ? "20000000000000" : "27500000000000",
        12,
      ),
      // One is due, and the other isn't yet.
      bonusDay: chainId === 1 ? today + 38 : today - 12,
    });
    // On Ethereum, the recent stake replaces one that ended before it.
    const recent = HEX_STAKES[chainId].recent;
    const recentIndex = Object.keys(HEX_STAKES[chainId]).indexOf("recent");
    if (chainId === 1 && recent?.served && recentIndex >= 0) {
      const [, , shares] = await lab.client.readContract({
        address: HEX_ADDRESS,
        abi: hexAbi,
        functionName: "stakeLists",
        args: [ME, BigInt(recentIndex)],
      });
      await setEndedStake(lab, ME, {
        stakedDays: recent.days - 1,
        day: today - recent.served - 3,
        shares: (shares * 2n) / 3n,
      });
    }
    await addValidators(lab);
  }

  // One transfer is waiting to be claimed on Ethereum, and one is on its way to PulseChain.
  const [before1, before369] = await Promise.all([
    labs[1].client.getBlock(),
    labs[369].client.getBlock(),
  ]);
  const ready = await startTransfer(labs[369], config, "DAI", 250);
  const signatures = await signaturesNeeded(labs[369]);
  if (signatures > MOCK_VALIDATORS.length) {
    throw new Error(
      `Bridge requires ${signatures} signatures, but only ${MOCK_VALIDATORS.length} mock validators exist`,
    );
  }
  for (const validator of MOCK_VALIDATORS.slice(0, signatures)) {
    const signature = (await labs[369].ask(
      "eth_sign",
      validator,
      ready.message.data,
    )) as Hex;
    await labs[369].send(
      validator,
      BRIDGE[369].messages,
      homeAmbAbi,
      "submitSignature",
      [signature, ready.message.data],
    );
  }
  // Mine with 1s intervals so Ethereum and PulseChain stay temporally aligned without crossing UTC midnight by 95 min.
  await labs[369].mine(70, 1);
  const going = await startTransfer(labs[1], config, "USDC", 320);
  await labs[1].mine(25, 1);

  // Align both chains' final block timestamps and store HEX day if either chain crossed UTC midnight.
  const [after1, after369] = await Promise.all([
    labs[1].client.getBlock(),
    labs[369].client.getBlock(),
  ]);
  let targetTimestamp = after1.timestamp;
  if (after369.timestamp > targetTimestamp)
    targetTimestamp = after369.timestamp;
  for (const [lab, before, after] of [
    [labs[1], before1, after1],
    [labs[369], before369, after369],
  ] as const) {
    if (after.timestamp < targetTimestamp) {
      await lab.ask("evm_setNextBlockTimestamp", numberToHex(targetTimestamp));
      await lab.ask("anvil_mine", "0x1");
    }
    if (targetTimestamp / 86_400n > before.timestamp / 86_400n)
      await storeDay(lab.chain);
  }

  for (const lab of Object.values(labs)) {
    const { chainId, ask } = lab;
    const { ETH, PLS, ...tokens } = BALANCES[chainId];
    for (const { address, symbol } of tokensOn(chainId)) {
      const amount = amountOf(chainId, symbol, tokens[symbol] ?? 0);
      if (isVoting(chainId, symbol)) {
        const owner = await lab.client.readContract({
          address,
          abi: pulseXTokenAbi,
          functionName: "owner",
        });
        const have = await lab.client.readContract({
          address,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [ME],
        });
        if (amount > have) {
          await lab.send(owner, address, pulseXTokenAbi, "mint", [
            ME,
            amount - have,
          ]);
        }
      } else await deal(lab, address, ME, amount);
    }
    await ask(
      "anvil_setBalance",
      ME,
      numberToHex(parseUnits(`${ETH ?? PLS ?? 0}`, 18)),
    );
  }
  return { 1: [going.hash], 369: [ready.hash] };
}

const signaturesNeeded = ({ chainId, client }: Lab) =>
  client
    .readContract({
      address: BRIDGE[chainId].messages,
      abi: homeAmbAbi,
      functionName: "requiredSignatures",
    })
    .then(Number);
