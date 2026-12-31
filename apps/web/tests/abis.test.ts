import { readdirSync, readFileSync } from "node:fs";
import {
  type Address,
  type ChainId,
  type Contract,
  contracts,
  getContract,
} from "@heartican/contracts";
import * as abis from "@heartican/contracts/abis";
import { type Abi, type AbiParameter, erc20Abi } from "viem";
import { describe, expect, it } from "vitest";
import { nftAbi } from "../src/lib/allowance";
import {
  BRIDGE,
  BRIDGE_ROUTES,
  bridgeAbis,
  deliveryAbi,
} from "../src/lib/bridge";
import { communisAbi } from "../src/lib/communis";
import {
  multicallAbi,
  pairAbi,
  portfolioChains,
  v3Abi,
} from "../src/lib/snapshot";
import { stakeActionAbis } from "../src/lib/stake-actions";
import {
  COMMUNIS,
  HEDRON,
  HEX,
  HSIM,
  ICOSA,
  lockContract,
  rewardContract,
  rewardPayer,
  stakeAbis,
  WAATSA,
} from "../src/lib/stake-reads";
import { LOCKS } from "../src/lib/stakes";
import { poolsOn } from "../src/lib/valuation";
import { validatorAbi } from "../src/mock/bridge";
import { storeDayAbi } from "../src/mock/days";

/*
 * The site has short ABIs of its own, so that visitors don't download the full ones. These tests compare them with
 * the full ABI of each contract they are used on. `bun run verify:contracts` compares the full ones with Etherscan,
 * the PulseChain explorer and the bytecode on both chains.
 */

type Item = Abi[number];
type Parameter = AbiParameter & { indexed?: boolean };

const fullAbis = new Map<string, Abi>(Object.entries(abis));
const abiOf = ({ abi }: Contract) => fullAbis.get(`${abi}Abi`) ?? [];

/** The contract at an address, on both chains unless told otherwise. */
const at = (address: Address, chainIds: readonly ChainId[] = [1, 369]) =>
  chainIds.map((chainId) => {
    const contract = getContract(chainId, address);
    if (!contract) throw new Error(`${address} is not listed on ${chainId}`);
    return contract;
  });
const every = (abi: Contract["abi"]) =>
  contracts.filter((contract) => contract.abi === abi);
const pick = (abi: Abi, ...names: string[]) =>
  names.map((name) => {
    const found = abi.find((item) => "name" in item && item.name === name);
    if (!found) throw new Error(`No ${name}`);
    return found;
  });

const bits = (type: string) => Number(/^uint(\d+)$/.exec(type)?.[1]);

/** Whether one is read or written the same way. A name can be left out, but not be another. */
function fits(ours: Parameter, theirs: Parameter, wider = false): boolean {
  const inside = (parameter: Parameter) =>
    "components" in parameter ? parameter.components : [];
  return (
    // A bigger number reads a smaller one correctly, but would be written wrong.
    (ours.type === theirs.type ||
      (wider && bits(ours.type) > bits(theirs.type))) &&
    (!ours.name || !theirs.name || ours.name === theirs.name) &&
    !ours.indexed === !theirs.indexed &&
    allFit(inside(ours), inside(theirs), wider)
  );
}
const allFit = (
  ours: readonly Parameter[],
  theirs: readonly Parameter[],
  wider = false,
) =>
  ours.length === theirs.length &&
  ours.every((one, index) => {
    const other = theirs[index];
    return !!other && fits(one, other, wider);
  });

function isSame(ours: Item, theirs: Item) {
  if (ours.type === "function" && theirs.type === "function")
    return (
      ours.name === theirs.name &&
      ours.stateMutability === theirs.stateMutability &&
      allFit(ours.inputs, theirs.inputs) &&
      allFit(ours.outputs, theirs.outputs, true)
    );
  if (ours.type === "event" && theirs.type === "event")
    return ours.name === theirs.name && allFit(ours.inputs, theirs.inputs);
  return false;
}

/** What a contract doesn't have, or has in another way. */
const wrongOn = (abi: Abi, contract: Contract) => {
  const deployed = abiOf(contract);
  return abi
    .filter((ours) => !deployed.some((theirs) => isSame(ours, theirs)))
    .map((item) => ("name" in item ? item.name : item.type));
};

const messages = [
  ...at(BRIDGE[1].messages, [1]),
  ...at(BRIDGE[369].messages, [369]),
];
const tokenBridges = ([1, 369] as const).flatMap((id) => [
  ...at(BRIDGE[id].tokens, [id]),
  ...at(BRIDGE[id].pls, [id]),
]);
const pools = ([1, 369] as const).flatMap((id) => poolsOn(id));

/** Every ABI in the site's code, with the contracts it is used on. */
const USED: [name: string, abi: Abi, on: Contract[]][] = [
  ["HEX, reading", stakeAbis.hex, at(HEX)],
  ["HEX, sending", stakeActionAbis.hex, at(HEX)],
  ["HEX, storing days in Demo", storeDayAbi, at(HEX)],
  ["Hedron, reading", stakeAbis.hedron, at(HEDRON)],
  ["Hedron, sending", stakeActionAbis.hedron, at(HEDRON)],
  ["HSIs, reading", stakeAbis.hexStakeInstanceManager, at(HSIM)],
  ["HSIs, sending", stakeActionAbis.hexStakeInstanceManager, at(HSIM)],
  ["HSIs, approving", nftAbi, at(HSIM)],
  ["one HSI", stakeAbis.hexStakeInstance, every("hexStakeInstance")],
  ["Icosa, reading", stakeAbis.icosa, at(ICOSA)],
  ["Icosa, sending", stakeActionAbis.icosa, at(ICOSA)],
  ["We Are All the SA", stakeAbis.weAreAllTheSA, at(WAATSA)],
  ["Communis, reading", stakeAbis.communis, at(COMMUNIS)],
  ["Communis, reading bonuses", communisAbi, at(COMMUNIS)],
  ["Communis, sending", stakeActionAbis.communis, at(COMMUNIS)],
  ["Maximus pools", stakeAbis.perpetualPool, every("perpetualPool")],
  // It stakes once, so it has no periods.
  ["MAXI", pick(stakeAbis.perpetualPool, "totalSupply"), every("maximus")],
  [
    "Diamond Hands and TEAM, reading",
    stakeAbis.diamondHandsClub,
    LOCKS.flatMap(({ symbol }) => at(lockContract(symbol))),
  ],
  [
    "Diamond Hands, sending",
    stakeActionAbis.diamondHandsClub,
    every("diamondHandsClub"),
  ],
  ["TEAM, sending", stakeActionAbis.team, at(lockContract("TEAM"))],
  [
    "rewards, reading",
    stakeAbis.rewardBucket,
    LOCKS.flatMap(({ symbol }) => at(rewardContract(symbol))),
  ],
  [
    "rewards, reading claims",
    stakeAbis.rewardDistributor,
    LOCKS.flatMap(({ symbol }) => at(rewardPayer(symbol))),
  ],
  [
    "rewards, claiming",
    stakeActionAbis.rewardDistributor,
    LOCKS.flatMap(({ symbol }) => at(rewardPayer(symbol))),
  ],
  [
    "WETH and WPLS",
    stakeActionAbis.weth,
    portfolioChains.flatMap(({ id, wrapped }) => at(wrapped, [id])),
  ],
  ["Multicall3", multicallAbi, every("multicall3")],
  ["V2 pools", pairAbi, pools.filter(({ fee }) => fee === undefined)],
  ["V3 pools", v3Abi, pools.filter(({ fee }) => fee !== undefined)],
  [
    "bridge messages on Ethereum",
    bridgeAbis.foreignAmb,
    at(BRIDGE[1].messages, [1]),
  ],
  [
    "bridge messages on PulseChain",
    bridgeAbis.homeAmb,
    at(BRIDGE[369].messages, [369]),
  ],
  [
    "bridge messages on both",
    pick(bridgeAbis.homeAmb, "requiredBlockConfirmations", "messageCallStatus"),
    messages,
  ],
  ["bridge validators in Demo", validatorAbi, at(BRIDGE[369].messages, [369])],
  [
    "token bridges",
    pick(
      bridgeAbis.homeOmnibridge,
      "TokensBridgingInitiated",
      "minPerTx",
      "maxAvailablePerTx",
      "relayTokens",
    ),
    tokenBridges,
  ],
  [
    "token bridges on PulseChain",
    bridgeAbis.homeOmnibridge,
    tokenBridges.filter(({ chainId }) => chainId === 369),
  ],
  [
    "what token bridges tell each other",
    deliveryAbi,
    [...every("homeOmnibridge"), ...every("foreignOmnibridge")],
  ],
  [
    // It only carries PLS, so it never has to make a new token.
    "what the PLS bridges tell each other",
    pick(
      deliveryAbi,
      "handleBridgedTokens",
      "handleBridgedTokensAndCall",
      "handleNativeTokens",
      "handleNativeTokensAndCall",
    ),
    [...every("homePlsOmnibridge"), ...every("foreignPlsOmnibridge")],
  ],
  [
    "bridge fees",
    bridgeAbis.omnibridgeFeeManager,
    every("omnibridgeFeeManager"),
  ],
  [
    "bridge routers",
    bridgeAbis.wethOmnibridgeRouter,
    [...at(BRIDGE[1].router, [1]), ...at(BRIDGE[369].router, [369])],
  ],
  [
    "bridged tokens, sending back",
    bridgeAbis.bridgedToken,
    BRIDGE_ROUTES.filter(({ by }) => by === "transfer").flatMap(
      ({ token, from }) => at(token, [from]),
    ),
  ],
];

describe("the site's own ABIs", () => {
  it.each(USED)("match the contracts: %s", (_, abi, on) => {
    expect(abi).not.toHaveLength(0);
    expect(on).not.toHaveLength(0);
    for (const contract of on)
      expect(
        wrongOn(abi, contract),
        `${contract.name} on ${contract.chainId}`,
      ).toEqual([]);
  });

  it("are all compared here", () => {
    const src = new URL("../src/", import.meta.url);
    const files = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file))
      .filter((file) =>
        readFileSync(new URL(file, src), "utf8").includes("parseAbi("),
      );
    // When this fails, add the new ABI to USED, and then its file here.
    expect(files.sort()).toEqual([
      "lib/allowance.ts",
      "lib/bridge.ts",
      "lib/communis.ts",
      "lib/snapshot.ts",
      "lib/stake-actions.ts",
      "lib/stake-reads.ts",
      "mock/bridge.ts",
      "mock/days.ts",
    ]);
  });

  it("would notice a wrong one", () => {
    const [hex] = at(HEX, [1]);
    if (!hex) throw new Error("No HEX");
    const [stakeStart] = pick(stakeActionAbis.hex, "stakeStart");
    if (stakeStart?.type !== "function") throw new Error("No stakeStart");
    const [amount, days] = stakeStart.inputs;
    const wrong: Item[] = [
      { ...stakeStart, name: "startStake" },
      { ...stakeStart, stateMutability: "payable" },
      { ...stakeStart, outputs: [{ type: "uint256" }] },
      { ...stakeStart, inputs: [amount, { ...days, type: "uint16" }] },
      { ...stakeStart, inputs: [days, amount] },
    ] as Item[];
    expect(wrongOn([stakeStart], hex)).toEqual([]);
    for (const item of wrong) expect(wrongOn([item], hex)).toHaveLength(1);
  });
});

it("tokens work the way viem's ERC-20 ABI says", () => {
  const used = pick(
    erc20Abi,
    "allowance",
    "approve",
    "balanceOf",
    "totalSupply",
    "transfer",
  );
  // Tokens name the same things differently.
  const nameless = (used as Extract<Item, { type: "function" }>[]).map(
    (item) => ({
      ...item,
      inputs: item.inputs.map(({ type }) => ({ type })),
      outputs: item.outputs.map(({ type }) => ({ type })),
    }),
  );
  expect(nameless).toHaveLength(5);
  for (const token of contracts.filter(({ type }) => type === "erc20"))
    expect(
      wrongOn(nameless, token),
      `${token.name} on ${token.chainId}`,
    ).toEqual([]);
});
