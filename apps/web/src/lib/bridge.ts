import {
  type Config,
  getBlockNumber,
  getBytecode,
  getTransactionReceipt,
  multicall,
  readContract,
  simulateContract,
} from "@wagmi/core";
import {
  type Address,
  concat,
  decodeFunctionData,
  formatUnits,
  getAddress,
  type Hash,
  type Hex,
  hashMessage,
  keccak256,
  type Log,
  numberToHex,
  parseAbi,
  parseEventLogs,
  recoverAddress,
  size,
  slice,
  TransactionReceiptNotFoundError,
  zeroAddress,
} from "viem";
import { type AllowStep, allow } from "./allowance";
import { BRIDGE_SUBGRAPH_URLS } from "./endpoints";
import {
  BRIDGE_HISTORY_OVERLAP_SEC,
  cacheBridgeSettled,
  cacheFinalizedBridgeReceipt,
  getCachedBridgeReceipt,
  getCachedBridgeSettled,
  invalidateBridgeSettled,
  loadBridgeHistory,
  saveBridgeHistory,
} from "./history-cache";
import { STAKEABLE } from "./stakes";
import { type ChainId, recipientProblem } from "./transfer";
import { isBridged, tokensOn } from "./valuation";
import { switchTo, writeContract } from "./wallet";

/*
 * The PulseChain bridge, as bridge.pulsechain.com uses it. A token bridge on each chain locks or burns
 * what is sent and tells the other through its message contract, once the bridge's validators have signed.
 * To PulseChain, the validators deliver it. To Ethereum, someone has to claim it with their signatures.
 */

/** Only the functions used here. tests/abis.test.ts compares them with the contracts. */
export const bridgeAbis = {
  homeAmb: parseAbi([
    "event UserRequestForSignature(bytes32 indexed messageId, bytes encodedData)",
    "function requiredBlockConfirmations() view returns (uint256)",
    "function requiredSignatures() view returns (uint256)",
    "function numAffirmationsSigned(bytes32 _hash) view returns (uint256)",
    "function numMessagesSigned(bytes32 _message) view returns (uint256)",
    "function signature(bytes32 _hash, uint256 _index) view returns (bytes)",
    "function messageCallStatus(bytes32 _messageId) view returns (bool)",
  ]),
  foreignAmb: parseAbi([
    "event UserRequestForAffirmation(bytes32 indexed messageId, bytes encodedData)",
    "function requiredBlockConfirmations() view returns (uint256)",
    "function requiredSignatures() view returns (uint256)",
    "function validatorContract() view returns (address)",
    "function relayedMessages(bytes32 _txHash) view returns (bool)",
    "function messageCallStatus(bytes32 _messageId) view returns (bool)",
    "function safeExecuteSignaturesWithAutoGasLimit(bytes _data, bytes _signatures)",
  ]),
  homeOmnibridge: parseAbi([
    "event TokensBridgingInitiated(address indexed token, address indexed sender, uint256 value, bytes32 indexed messageId)",
    "function minPerTx(address _token) view returns (uint256)",
    "function maxAvailablePerTx(address _token) view returns (uint256)",
    "function executionMaxPerTx(address _token) view returns (uint256)",
    "function executionDailyLimit(address _token) view returns (uint256)",
    "function getCurrentDay() view returns (uint256)",
    "function totalExecutedPerDay(address _token, uint256 _day) view returns (uint256)",
    "function withinExecutionLimit(address _token, uint256 _amount) view returns (bool)",
    "function feeManager() view returns (address)",
    "function relayTokens(address token, address _receiver, uint256 _value)",
  ]),
  omnibridgeFeeManager: parseAbi([
    "function getFee(bytes32 _feeType, address _token) view returns (uint256)",
    "function rewardAddressCount() view returns (uint256)",
    "function calculateFee(bytes32 _feeType, address _token, uint256 _value) view returns (uint256)",
  ]),
  wethOmnibridgeRouter: parseAbi([
    "function wrapAndRelayTokens(address _receiver) payable",
  ]),
  bridgedToken: parseAbi([
    "function transferAndCall(address _to, uint256 _value, bytes _data) returns (bool)",
  ]),
};

const validatorContractAbi = parseAbi([
  "function isValidator(address _validator) view returns (bool)",
]);

const ETHEREUM = 1;
const PULSECHAIN = 369;
export const otherChain = (chainId: ChainId): ChainId =>
  chainId === ETHEREUM ? PULSECHAIN : ETHEREUM;

/** The bridge's contracts on each chain. PLS has a token bridge of its own. */
export const BRIDGE = {
  [ETHEREUM]: {
    messages: "0xd0764fae29e0a6a96ff685f71cfc685456d5636c",
    tokens: "0x1715a3e4a142d8b698131108995174f37aeba10d",
    pls: "0xe20e337db2a00b1c37139c873b92a0aad3f468bf",
    /** Wraps ETH on the way out, and unwraps it on the way in. */
    router: "0x8ac4ae65b3656e26dc4e0e69108b392283350f55",
  },
  [PULSECHAIN]: {
    messages: "0x6ef79fd6f9f840264332884240539ed7a2da8b2b",
    tokens: "0x4fd0aaa7506f3d9cb8274bdb946ec42a1b8751ef",
    pls: "0x0e18d0d556b652794ef12bf68b2dc857ef5f3996",
    /** The same for PLS. */
    router: "0xf868da5a5d5f799cee2205d8fd1f5ad2c4a28499",
  },
} as const satisfies Record<ChainId, Record<string, Address>>;

/** One token's way across. */
export interface BridgeRoute {
  from: ChainId;
  symbol: string;
  /** The symbol it has on the other chain. */
  arrives: string;
  /**
   * How it is handed over: ETH and PLS go through the router, a chain's own tokens need an approval first,
   * and tokens that came over the bridge are sent straight to it.
   */
  by: "router" | "approval" | "transfer";
  /** The token itself, or the wrapped one for ETH and PLS, on each side. */
  token: Address;
  tokenAcross: Address;
  /** The token bridge that takes it. */
  bridge: Address;
}

// What a chain's own tokens become. TEAM and WATER can't leave PulseChain: nobody has sent them, so nothing on
// Ethereum stands for them yet.
const COPIED: Record<ChainId, string[]> = {
  [ETHEREUM]: [
    "HEX",
    "HDRN",
    "ICSA",
    "COM",
    "MAXI",
    "DECI",
    "LUCKY",
    "TRIO",
    "BASE",
    "TEAM",
    "POLY",
    "WATER",
  ],
  [PULSECHAIN]: [
    "HEX",
    "HDRN",
    "ICSA",
    "COM",
    "MAXI",
    "DECI",
    "LUCKY",
    "TRIO",
    "BASE",
    "POLY",
  ],
};
/** On both chains there is a token by that name already, so what comes from the other is listed as another. */
const copyOf = (from: ChainId, symbol: string) =>
  `${from === ETHEREUM ? "e" : "p"}${symbol}`;

const PATHS: [ChainId, string, string, BridgeRoute["by"]][] = [
  [ETHEREUM, "ETH", "WETH", "router"],
  [PULSECHAIN, "PLS", "WPLS", "router"],
  [ETHEREUM, "WPLS", "PLS", "transfer"],
  [PULSECHAIN, "WETH", "ETH", "transfer"],
  // On only one chain at first, so these keep their names.
  ...["WETH", "USDC", "DAI"].map((symbol): (typeof PATHS)[number] => [
    ETHEREUM,
    symbol,
    symbol,
    "approval",
  ]),
  ...["USDC", "DAI"].map((symbol): (typeof PATHS)[number] => [
    PULSECHAIN,
    symbol,
    symbol,
    "transfer",
  ]),
  ...["WPLS", "PLSX", "INC"].map((symbol): (typeof PATHS)[number] => [
    PULSECHAIN,
    symbol,
    symbol,
    "approval",
  ]),
  ...["PLSX", "INC"].map((symbol): (typeof PATHS)[number] => [
    ETHEREUM,
    symbol,
    symbol,
    "transfer",
  ]),
  ...([ETHEREUM, PULSECHAIN] as const).flatMap((from) =>
    COPIED[from].flatMap((symbol): typeof PATHS => [
      [from, symbol, copyOf(from, symbol), "approval"],
      [otherChain(from), copyOf(from, symbol), symbol, "transfer"],
    ]),
  ),
];

const WRAPPED: Record<string, string> = { ETH: "WETH", PLS: "WPLS" };

function tokenAddress(chainId: ChainId, symbol: string): Address {
  const wanted = WRAPPED[symbol] ?? symbol;
  const token = tokensOn(chainId).find((one) => one.symbol === wanted);
  if (!token) throw new Error(`No ${wanted} on ${chainId}`);
  return token.address;
}

export const BRIDGE_ROUTES: BridgeRoute[] = PATHS.map(
  ([from, symbol, arrives, by]) => ({
    from,
    symbol,
    arrives,
    by,
    token: tokenAddress(from, symbol),
    tokenAcross: tokenAddress(otherChain(from), arrives),
    bridge:
      BRIDGE[from][(WRAPPED[symbol] ?? symbol) === "WPLS" ? "pls" : "tokens"],
  }),
);

const routesBySymbol = new Map<string, BridgeRoute>();
const routesByToken = new Map<string, BridgeRoute[]>();
for (const route of BRIDGE_ROUTES) {
  const symbolKey = `${route.from}_${route.symbol}`;
  if (!routesBySymbol.has(symbolKey)) routesBySymbol.set(symbolKey, route);
  const tokenKey = `${route.from}_${route.token}`;
  let list = routesByToken.get(tokenKey);
  if (!list) {
    list = [];
    routesByToken.set(tokenKey, list);
  }
  list.push(route);
}

/** A token's way off a chain, if the bridge is offered for it there. */
export const routeFrom = (chainId: ChainId, symbol: string) =>
  routesBySymbol.get(`${chainId}_${symbol}`);

/** Bridged copies that have active pricing markets on their destination chain. */
const LIQUID_COPIES = new Set([
  `${PULSECHAIN}:eHEX`,
  `${PULSECHAIN}:WETH`,
  `${PULSECHAIN}:USDC`,
  `${PULSECHAIN}:DAI`,
  `${ETHEREUM}:WPLS`,
]);

/** Whether what arrives on the destination chain is a bridged copy (including unprefixed copies like Eth PLSX/INC). */
export const isCopied = ({ from, arrives }: BridgeRoute) =>
  isBridged(otherChain(from), arrives);

/** Whether what arrives is a renamed copy (`e…`/`p…`) because the destination chain has its own native token of that name. */
export const isRenamedCopy = ({ by, symbol, arrives }: BridgeRoute) =>
  by === "approval" && symbol !== arrives;

/** Whether what arrives could be staked where it came from, and can't be there. */
export const losesStaking = (route: BridgeRoute) =>
  isCopied(route) && STAKEABLE.has(route.symbol);

/** Whether what arrives has next to no market. */
export const isHardToSell = (route: BridgeRoute) =>
  isCopied(route) &&
  !LIQUID_COPIES.has(`${otherChain(route.from)}:${route.arrives}`);

const FEE_TYPES: Record<ChainId, Hash> = {
  // keccak256 of "foreignToHomeFee" and "homeToForeignFee", by the chain it leaves.
  [ETHEREUM]:
    "0x03be2b2875cb41e0e77355e802a16769bb8dfcf825061cde185c73bf94f12625",
  [PULSECHAIN]:
    "0x741ede137d0537e88e0ea0ff25b1f22d837903dbbee8980b4a06e8523247ee26",
};
const ONE = 10n ** 18n;

/** What the bridge asks for a token now. */
export interface BridgeTerms {
  min: bigint;
  /** The most it takes at once, or what is left of today's limit (capped by destination execution limits). */
  max: bigint;
  /** Its part of the amount, out of 10^18. */
  fee: bigint;
}

export const feeOn = (value: bigint, { fee }: BridgeTerms) =>
  (value * fee) / ONE;

function minBigInt(first: bigint, ...rest: bigint[]): bigint {
  let lowest = first;
  for (const value of rest) {
    if (value < lowest) lowest = value;
  }
  return lowest;
}

export async function readBridgeTerms(
  config: Config,
  { from, token, tokenAcross, bridge, symbol }: BridgeRoute,
): Promise<BridgeTerms> {
  const to = otherChain(from);
  const home = { chainId: PULSECHAIN, abi: bridgeAbis.homeOmnibridge } as const;
  const pls = (WRAPPED[symbol] ?? symbol) === "WPLS";
  const sourceLimits = {
    address: bridge,
    abi: bridgeAbis.homeOmnibridge,
  } as const;
  const destBridge = BRIDGE[to][pls ? "pls" : "tokens"];
  const destLimits = {
    address: destBridge,
    abi: bridgeAbis.homeOmnibridge,
  } as const;

  const [[min, sourceMax], [destMaxPerTx, destDailyLimit, destDay], fee] =
    await Promise.all([
      multicall(config, {
        chainId: from,
        allowFailure: false,
        contracts: [
          { ...sourceLimits, functionName: "minPerTx", args: [token] },
          {
            ...sourceLimits,
            functionName: "maxAvailablePerTx",
            args: [token],
          },
        ],
      }),
      multicall(config, {
        chainId: to,
        allowFailure: false,
        contracts: [
          {
            ...destLimits,
            functionName: "executionMaxPerTx",
            args: [tokenAcross],
          },
          {
            ...destLimits,
            functionName: "executionDailyLimit",
            args: [tokenAcross],
          },
          {
            ...destLimits,
            functionName: "getCurrentDay",
          },
        ],
      }),
      // Only PulseChain's side charges, whichever way it goes.
      readContract(config, {
        ...home,
        address: BRIDGE[PULSECHAIN][pls ? "pls" : "tokens"],
        functionName: "feeManager",
      }).then(async (address) => {
        if (address.toLowerCase() === zeroAddress) return 0n;
        return readContract(config, {
          chainId: PULSECHAIN,
          address,
          abi: bridgeAbis.omnibridgeFeeManager,
          functionName: "calculateFee",
          args: [
            FEE_TYPES[from],
            from === PULSECHAIN ? token : tokenAcross,
            ONE,
          ],
        });
      }),
    ]);

  const destExecuted = await readContract(config, {
    chainId: to,
    ...destLimits,
    functionName: "totalExecutedPerDay",
    args: [tokenAcross, destDay],
  });
  const destRemainingDaily =
    destDailyLimit > destExecuted ? destDailyLimit - destExecuted : 0n;
  const max = minBigInt(sourceMax, destMaxPerTx, destRemainingDaily);

  return { min, max, fee };
}

/** Smart accounts keep an ordinary wallet's address, with a pointer to a contract as its code. */
const DELEGATED = "0xef0100";

/**
 * Whether an address is a contract that isn't deployed with the same code on the other chain,
 * such as a single-chain Safe. Nobody could move what arrived there.
 */
export async function isStranded(
  config: Config,
  { from, to }: { from: ChainId; to: Address },
): Promise<boolean> {
  const [here, there] = await Promise.all(
    [from, otherChain(from)].map((chainId) =>
      getBytecode(config, { chainId, address: to }),
    ),
  );
  const normalize = (code: Hex | undefined) =>
    code && code !== "0x" ? code.toLowerCase() : undefined;
  const source = normalize(here);
  const dest = normalize(there);
  return (
    !!source && !source.startsWith(DELEGATED) && (!dest || source !== dest)
  );
}

export interface BridgeSend {
  from: Address;
  /** Whoever gets it on the other chain. */
  to: Address;
  value: bigint;
  route: BridgeRoute;
}

/** What the wallet is asked for. The bridge has to be let in before it can take a chain's own tokens. */
export type BridgeStep = AllowStep | "send";

/** Runs a transfer without sending it, so one that would fail never reaches the wallet. */
function simulateBridge(
  config: Config,
  {
    from: account,
    to,
    value,
    route: { from: chainId, token, bridge, by, arrives },
  }: BridgeSend,
) {
  if (by === "router") {
    return simulateContract(config, {
      account,
      chainId,
      address: BRIDGE[chainId].router,
      abi: bridgeAbis.wethOmnibridgeRouter,
      functionName: "wrapAndRelayTokens",
      args: [to],
      value,
    });
  }
  if (by === "approval") {
    return simulateContract(config, {
      account,
      chainId,
      address: bridge,
      abi: bridgeAbis.homeOmnibridge,
      functionName: "relayTokens",
      args: [token, to, value],
    });
  }
  return simulateContract(config, {
    account,
    chainId,
    address: token,
    abi: bridgeAbis.bridgedToken,
    functionName: "transferAndCall",
    args: [
      bridge,
      value,
      // Who gets it. The other side's router passes ETH and PLS on unwrapped.
      WRAPPED[arrives] ? concat([BRIDGE[otherChain(chainId)].router, to]) : to,
    ],
  });
}

/** Asks the connected wallet to send a token to an address on the other chain, and returns once it has. */
export async function sendBridge(
  config: Config,
  send: BridgeSend,
  onStep: (step: BridgeStep) => void,
  signal?: AbortSignal,
): Promise<Hash> {
  if (send.value <= 0n) throw new Error("Amount must be greater than zero");
  const problem = recipientProblem(send.to);
  if (problem) throw new Error(`Invalid recipient: ${problem}`);
  signal?.throwIfAborted();
  if (await isStranded(config, { from: send.route.from, to: send.to })) {
    throw new Error(
      "Recipient contract is not available on the destination chain",
    );
  }
  signal?.throwIfAborted();
  const { from: chainId, token, bridge, by } = send.route;
  if (by === "approval")
    await allow(
      config,
      send.from,
      { chainId, token, spender: bridge, amount: send.value },
      onStep,
      signal,
    );
  signal?.throwIfAborted();
  onStep("send");
  const { request } = await simulateBridge(config, send);
  signal?.throwIfAborted();
  await switchTo(config, chainId, send.from);
  signal?.throwIfAborted();
  return writeContract(config, request as Parameters<typeof writeContract>[1]);
}

/** What tells one transfer from another, and what the validators sign. */
export interface BridgeMessage {
  id: Hash;
  data: Hex;
}

export interface BridgeTransfer {
  /** Its transaction's hash. A contract can send several in one, so the others go by their message. */
  key: string;
  /** The transaction that sent it. */
  hash: Hash;
  from: ChainId;
  symbol: string;
  arrives: string;
  /** What arrives, after the fee. In whole tokens. */
  amount: number;
  /** Missing when the bridge's message doesn't say it in a way this knows. */
  to?: Address;
  /** In milliseconds. */
  sentAt: number;
  /** Missing until the transaction is in a block. */
  message?: BridgeMessage;
}

export type BridgeStatus =
  /** Waiting to be in a block. */
  | { stage: "sending" }
  /** Waiting for blocks on top of it, so it can't be undone. */
  | { stage: "confirming"; done: number; needed: number }
  /** Waiting for the bridge's validators. */
  | { stage: "signing"; done: number; needed: number }
  /** Waiting for someone to claim it on Ethereum. */
  | { stage: "ready" }
  | { stage: "arrived" }
  /** Delivered, but the token bridge on the other side refused it. */
  | { stage: "failed" }
  /** Its transaction failed, so nothing left. */
  | { stage: "unsent" };

export const isOpen = ({ stage }: BridgeStatus) =>
  !["arrived", "failed", "unsent"].includes(stage);

/** To PulseChain, the validators deliver it. */
export const arrivesByItself = (from: ChainId) => from === ETHEREUM;

/** Both chains' blocks come at a steady pace. */
export const BLOCK_SECONDS: Record<ChainId, number> = {
  [ETHEREUM]: 12,
  [PULSECHAIN]: 10,
};
/** How many blocks the bridge waits for before it carries something over. */
export const CONFIRMATIONS = 65;
/** The validators usually take this long once they can sign. */
const SIGNING_SECONDS = 120;

/** About how long until a transfer arrives, or can be claimed. */
export function minutesLeft(from: ChainId, status?: BridgeStatus): number {
  if (status?.stage === "signing") return SIGNING_SECONDS / 60;
  const blocks =
    status?.stage === "confirming"
      ? status.needed - status.done
      : CONFIRMATIONS;
  return Math.ceil((blocks * BLOCK_SECONDS[from] + SIGNING_SECONDS) / 60);
}

/** The bridge counts signatures in the low bits, and sets the top one when there are enough. */
const ENOUGH = 1n << 255n;
const readSignatures = (word: bigint) => ({
  count: Number(word & (ENOUGH - 1n)),
  enough: (word & ENOUGH) !== 0n,
});

/** Per-config finalized caches so Demo/Live never collide and pre-finality reorgs aren't frozen. */
const sentBlocksByConfig = new WeakMap<Config, Map<string, bigint>>();
const messagesByConfig = new WeakMap<Config, Map<string, BridgeMessage>>();

function cacheFor<V>(store: WeakMap<Config, Map<string, V>>, config: Config) {
  let map = store.get(config);
  if (!map) {
    map = new Map();
    store.set(config, map);
  }
  return map;
}

const blockCacheKey = (chainId: ChainId, hash: Hash) =>
  `${chainId}:${hash.toLowerCase()}`;

const messageCacheKey = (chainId: ChainId, hash: Hash, messageId?: Hash) =>
  `${chainId}:${hash.toLowerCase()}:${messageId?.toLowerCase() ?? ""}`;

async function readConfirmations(
  config: Config,
  chainId: ChainId,
  hash: Hash,
  knownBlock?: bigint,
): Promise<{ done: number; needed: number; block: bigint } | "pending"> {
  const cache = cacheFor(sentBlocksByConfig, config);
  const key = blockCacheKey(chainId, hash);
  const cached =
    knownBlock ??
    cache.get(key) ??
    getCachedBridgeReceipt(config, chainId, hash)?.block;
  let block: bigint;
  let head: bigint;
  let needed: bigint;
  try {
    [block, head, needed] = await Promise.all([
      cached !== undefined
        ? Promise.resolve(cached)
        : getTransactionReceipt(config, { chainId, hash }).then(
            ({ blockNumber }) => blockNumber,
          ),
      getBlockNumber(config, { chainId, cacheTime: 0 }),
      readContract(config, {
        chainId,
        address: BRIDGE[chainId].messages,
        abi: bridgeAbis.homeAmb,
        functionName: "requiredBlockConfirmations",
      }),
    ]);
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) return "pending";
    throw error;
  }
  // Endpoints can be a few blocks apart.
  const done = Math.max(0, Number(head - block));
  const neededCount = Number(needed);
  if (neededCount >= CONFIRMATIONS && done >= neededCount) {
    cache.set(key, block);
    cacheFinalizedBridgeReceipt(config, chainId, hash, block);
  }
  return { done: Math.min(done, neededCount), needed: neededCount, block };
}

/** Asks the bridge's contracts how far a transfer has come. */
export async function readBridgeStatus(
  config: Config,
  transfer: BridgeTransfer,
): Promise<BridgeStatus> {
  const { hash, from } = transfer;
  const verified = await verifyMessageOnChain(config, transfer);
  if (verified === "pending") return { stage: "sending" };
  if (verified === "failed") return { stage: "unsent" };
  const { message, blockNumber } = verified;
  const home = {
    address: BRIDGE[PULSECHAIN].messages,
    abi: bridgeAbis.homeAmb,
  } as const;
  const away = {
    address: BRIDGE[ETHEREUM].messages,
    abi: bridgeAbis.foreignAmb,
  } as const;
  const signed = [keccak256(message.data)] as const;
  const id = [message.id] as const;
  const toPulse = from === ETHEREUM;

  const [[word, needed, delivered], claim] = await Promise.all([
    multicall(config, {
      chainId: PULSECHAIN,
      allowFailure: false,
      contracts: [
        {
          ...home,
          functionName: toPulse ? "numAffirmationsSigned" : "numMessagesSigned",
          args: signed,
        },
        { ...home, functionName: "requiredSignatures" },
        { ...home, functionName: "messageCallStatus", args: id },
      ],
    }),
    toPulse
      ? undefined
      : multicall(config, {
          chainId: ETHEREUM,
          allowFailure: false,
          contracts: [
            { ...away, functionName: "relayedMessages", args: id },
            { ...away, functionName: "messageCallStatus", args: id },
          ],
        }),
  ]);
  const { count, enough } = readSignatures(word);
  const finalized = enough || Boolean(claim?.[0]);
  if (finalized) {
    cacheFor(messagesByConfig, config).set(
      messageCacheKey(from, hash, transfer.message?.id),
      message,
    );
    if (blockNumber !== undefined) {
      cacheFor(sentBlocksByConfig, config).set(
        blockCacheKey(from, hash),
        blockNumber,
      );
      cacheFinalizedBridgeReceipt(
        config,
        from,
        hash,
        blockNumber,
        message,
        transfer.message?.id,
      );
    }
  }

  if (claim) {
    const [claimed, succeeded] = claim;
    if (claimed) {
      const stage = succeeded ? "arrived" : "failed";
      cacheBridgeSettled(config, from, message.id, stage);
      return { stage };
    }
    if (enough) return { stage: "ready" };
  } else if (enough) {
    const stage = delivered ? "arrived" : "failed";
    cacheBridgeSettled(config, from, message.id, stage);
    return { stage };
  }
  if (count === 0) {
    const confirmations = await readConfirmations(
      config,
      from,
      hash,
      blockNumber,
    );
    if (confirmations === "pending") return { stage: "sending" };
    if (confirmations.done < confirmations.needed)
      return {
        stage: "confirming",
        done: confirmations.done,
        needed: confirmations.needed,
      };
    cacheFor(messagesByConfig, config).set(
      messageCacheKey(from, hash, transfer.message?.id),
      message,
    );
    cacheFinalizedBridgeReceipt(
      config,
      from,
      hash,
      confirmations.block,
      message,
      transfer.message?.id,
    );
  }
  return { stage: "signing", done: count, needed: Number(needed) };
}

/** Packs signatures the way the bridge reads them: how many, then every v, every r and every s. */
export function packSignatures(signatures: readonly Hex[]): Hex {
  if (signatures.length < 1 || signatures.length > 255) {
    throw new Error("Signature count out of range");
  }
  for (const signature of signatures)
    if (size(signature) !== 65) throw new Error("Signature refused");
  return concat([
    numberToHex(signatures.length, { size: 1 }),
    ...signatures.map((signature) => slice(signature, 64, 65)),
    ...signatures.map((signature) => slice(signature, 0, 32)),
    ...signatures.map((signature) => slice(signature, 32, 64)),
  ]);
}

/** Asks the connected wallet to claim a transfer on Ethereum. It goes to its owner, whoever claims it. */
export async function claimBridge(
  config: Config,
  account: Address,
  transfer: BridgeTransfer,
  signal?: AbortSignal,
): Promise<Hash> {
  signal?.throwIfAborted();
  const verified = await verifyMessageOnChain(config, transfer);
  if (typeof verified === "string") throw new Error("Nothing to claim");
  const { id, data } = verified.message;
  if (!isOmnibridgeMessage(PULSECHAIN, data) || !decodeDelivery(data)) {
    throw new Error("Invalid bridge message");
  }
  signal?.throwIfAborted();
  const home = {
    chainId: PULSECHAIN,
    address: BRIDGE[PULSECHAIN].messages,
    abi: bridgeAbis.homeAmb,
  } as const;
  const away = {
    address: BRIDGE[ETHEREUM].messages,
    abi: bridgeAbis.foreignAmb,
  } as const;
  const signed = keccak256(data);
  const [word, [claimed, validatorContract, required]] = await Promise.all([
    readContract(config, {
      ...home,
      functionName: "numMessagesSigned",
      args: [signed],
    }),
    multicall(config, {
      chainId: ETHEREUM,
      allowFailure: false,
      contracts: [
        { ...away, functionName: "relayedMessages", args: [id] },
        { ...away, functionName: "validatorContract" },
        { ...away, functionName: "requiredSignatures" },
      ],
    }),
  ]);
  const { count, enough } = readSignatures(word);
  if (claimed) throw new Error("Already claimed");
  if (!enough || count < 1) throw new Error("Not signed yet");
  const needed = Number(required);
  if (!Number.isInteger(needed) || needed < 1 || needed > 255) {
    throw new Error("Invalid required signature count");
  }
  signal?.throwIfAborted();
  const signatures = await multicall(config, {
    chainId: PULSECHAIN,
    allowFailure: false,
    contracts: Array.from({ length: count }, (_, index) => ({
      address: home.address,
      abi: home.abi,
      functionName: "signature" as const,
      args: [signed, BigInt(index)] as const,
    })),
  });

  // Recover each signer and filter to distinct current Ethereum validators before packing.
  const digest = hashMessage({ raw: data });
  const recovered = await Promise.all(
    signatures.map(async (signature) => {
      try {
        if (size(signature) !== 65) return undefined;
        const signer = await recoverAddress({ hash: digest, signature });
        return { signature, signer: getAddress(signer) };
      } catch {
        return undefined;
      }
    }),
  );
  const distinct: { signature: Hex; signer: Address }[] = [];
  const seenSigners = new Set<string>();
  for (const entry of recovered) {
    if (!entry) continue;
    const lower = entry.signer.toLowerCase();
    if (seenSigners.has(lower)) continue;
    seenSigners.add(lower);
    distinct.push(entry);
  }
  const validFlags = distinct.length
    ? await multicall(config, {
        chainId: ETHEREUM,
        allowFailure: false,
        contracts: distinct.map(({ signer }) => ({
          address: validatorContract,
          abi: validatorContractAbi,
          functionName: "isValidator" as const,
          args: [signer] as const,
        })),
      })
    : [];
  const validSignatures = distinct
    .filter((_, index) => validFlags[index])
    .map(({ signature }) => signature);
  if (validSignatures.length < needed) {
    throw new Error("Not enough valid validator signatures");
  }

  signal?.throwIfAborted();
  const { request } = await simulateContract(config, {
    account,
    chainId: ETHEREUM,
    address: BRIDGE[ETHEREUM].messages,
    abi: bridgeAbis.foreignAmb,
    functionName: "safeExecuteSignaturesWithAutoGasLimit",
    args: [data, packSignatures(validSignatures.slice(0, needed))],
  });
  signal?.throwIfAborted();
  await switchTo(config, ETHEREUM, account);
  signal?.throwIfAborted();
  return writeContract(config, request);
}

const messageEventsAbi = [
  ...bridgeAbis.homeAmb,
  ...bridgeAbis.foreignAmb,
] as const;
const MESSAGE_EVENT_NAMES: (
  | "UserRequestForSignature"
  | "UserRequestForAffirmation"
)[] = ["UserRequestForSignature", "UserRequestForAffirmation"];

/** Finds all bridge messages in a transaction's logs. */
function messagesIn(chainId: ChainId, logs: Log[]): BridgeMessage[] {
  const bridgeAddress = BRIDGE[chainId].messages;
  const relevant = logs.filter(
    ({ address }) => address.toLowerCase() === bridgeAddress,
  );
  if (relevant.length === 0) return [];
  const events = parseEventLogs({
    abi: messageEventsAbi,
    eventName: MESSAGE_EVENT_NAMES,
    logs: relevant,
  });
  return events.map((event) => ({
    id: event.args.messageId,
    data: event.args.encodedData as Hex,
  }));
}

/** Finds the bridge's message in a transaction's logs. */
export function messageIn(
  chainId: ChainId,
  logs: Log[],
): BridgeMessage | undefined {
  return messagesIn(chainId, logs)[0];
}

/**
 * Verifies a transfer's bridge message against its on-chain source transaction receipt,
 * never trusting an unverified subgraph `transfer.message` blindly.
 */
async function verifyMessageOnChain(
  config: Config,
  { from: chainId, hash, message }: BridgeTransfer,
): Promise<
  { message: BridgeMessage; blockNumber?: bigint } | "pending" | "failed"
> {
  const key = messageCacheKey(chainId, hash, message?.id);
  const cached = cacheFor(messagesByConfig, config).get(key);
  if (cached) return { message: cached };
  const persisted = getCachedBridgeReceipt(config, chainId, hash, message?.id);
  if (persisted?.message) {
    const cachedMessage = persisted.message;
    const validCached =
      size(cachedMessage.data) >= HEADER_BYTES &&
      slice(cachedMessage.data, 0, 32).toLowerCase() ===
        cachedMessage.id.toLowerCase() &&
      isOmnibridgeMessage(chainId, cachedMessage.data) &&
      (!message ||
        (cachedMessage.id.toLowerCase() === message.id.toLowerCase() &&
          cachedMessage.data.toLowerCase() === message.data.toLowerCase()));
    if (validCached) {
      cacheFor(messagesByConfig, config).set(key, cachedMessage);
      return { message: cachedMessage, blockNumber: persisted.block };
    }
  }
  try {
    const { logs, status, blockNumber } = await getTransactionReceipt(config, {
      chainId,
      hash,
    });
    if (status !== "success") return "failed";
    const events = messagesIn(chainId, logs);
    const found = message
      ? events.find(
          (event) =>
            event.id.toLowerCase() === message.id.toLowerCase() &&
            event.data.toLowerCase() === message.data.toLowerCase(),
        )
      : events[0];
    if (!found) return "failed";
    if (
      size(found.data) < HEADER_BYTES ||
      slice(found.data, 0, 32).toLowerCase() !== found.id.toLowerCase()
    ) {
      return "failed";
    }
    return { message: found, blockNumber };
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) return "pending";
    throw error;
  }
}

/**
 * Which transfers have already settled (arrived, or relayed & failed on Ethereum), in one batched request,
 * so long histories don't fan out per-transfer status calls.
 */
export async function readSettled(
  config: Config,
  from: ChainId,
  transfers: BridgeTransfer[],
): Promise<Map<string, "arrived" | "failed">> {
  const known = transfers.flatMap(({ key, message }) =>
    message && isHash32(message.id) ? [{ key, id: message.id }] : [],
  );
  if (known.length === 0) return new Map();
  const settled = new Map<string, "arrived" | "failed">();
  const pending: { key: string; id: Hash }[] = [];
  for (const entry of known) {
    const cached = getCachedBridgeSettled(config, from, entry.id);
    if (cached) settled.set(entry.key, cached);
    else pending.push(entry);
  }
  if (pending.length === 0) return settled;

  const to = otherChain(from);
  if (to === ETHEREUM) {
    const results = await multicall(config, {
      chainId: to,
      allowFailure: false,
      contracts: pending.flatMap(({ id }) => [
        {
          address: BRIDGE[to].messages,
          abi: bridgeAbis.foreignAmb,
          functionName: "messageCallStatus" as const,
          args: [id] as const,
        },
        {
          address: BRIDGE[to].messages,
          abi: bridgeAbis.foreignAmb,
          functionName: "relayedMessages" as const,
          args: [id] as const,
        },
      ]),
    });
    for (let i = 0; i < pending.length; i += 1) {
      const entry = pending[i];
      if (!entry) continue;
      const succeeded = results[i * 2];
      const relayed = results[i * 2 + 1];
      if (succeeded) {
        settled.set(entry.key, "arrived");
        cacheBridgeSettled(config, from, entry.id, "arrived");
      } else if (relayed) {
        settled.set(entry.key, "failed");
        cacheBridgeSettled(config, from, entry.id, "failed");
      } else {
        invalidateBridgeSettled(config, from, entry.id);
      }
    }
    return settled;
  }
  const arrived = await multicall(config, {
    chainId: to,
    allowFailure: false,
    contracts: pending.map(({ id }) => ({
      address: BRIDGE[to].messages,
      abi: bridgeAbis.homeAmb,
      functionName: "messageCallStatus" as const,
      args: [id] as const,
    })),
  });
  for (let i = 0; i < pending.length; i += 1) {
    const entry = pending[i];
    if (!entry) continue;
    if (arrived[i]) {
      settled.set(entry.key, "arrived");
      cacheBridgeSettled(config, from, entry.id, "arrived");
    } else {
      invalidateBridgeSettled(config, from, entry.id);
    }
  }
  return settled;
}

/** Which transfers have arrived, in one request, so a long history isn't followed one by one. */
export async function readArrived(
  config: Config,
  from: ChainId,
  transfers: BridgeTransfer[],
): Promise<Set<string>> {
  const settled = await readSettled(config, from, transfers);
  const arrived = new Set<string>();
  for (const [key, state] of settled) {
    if (state === "arrived") arrived.add(key);
  }
  return arrived;
}

/** What the token bridges tell each other. A router's transfer has the real receiver in its own data. */
export const deliveryAbi = parseAbi([
  "function handleBridgedTokens(address _token, address _recipient, uint256 _value)",
  "function handleBridgedTokensAndCall(address _token, address _recipient, uint256 _value, bytes _data)",
  "function handleNativeTokens(address _token, address _recipient, uint256 _value)",
  "function handleNativeTokensAndCall(address _token, address _recipient, uint256 _value, bytes _data)",
  "function deployAndHandleBridgedTokens(address _token, string _name, string _symbol, uint8 _decimals, address _recipient, uint256 _value)",
  "function deployAndHandleBridgedTokensAndCall(address _token, string _name, string _symbol, uint8 _decimals, address _recipient, uint256 _value, bytes _data)",
]);
/** A message's own header: its ID, both contracts, the gas, and how long the two chain IDs after it are. */
const HEADER_BYTES = 79;

const HASH32_RE = /^0x[0-9a-f]{64}$/i;
const ADDRESS_RE = /^0x[0-9a-f]{40}$/i;
const HEX_BYTES_RE = /^0x([0-9a-f]{2})*$/i;
const UINT_TEXT_RE = /^\d+$/;

const isHash32 = (value: unknown): value is Hash =>
  typeof value === "string" && HASH32_RE.test(value);

const isAddressHex = (value: unknown): value is Address =>
  typeof value === "string" && ADDRESS_RE.test(value);

const isHexBytes = (value: unknown): value is Hex =>
  typeof value === "string" && HEX_BYTES_RE.test(value);

/** Checks that an AMB message header came from one of our Omnibridge mediators on `from` targeting `otherChain(from)`. */
function isOmnibridgeMessage(from: ChainId, data: Hex): boolean {
  if (!isHexBytes(data) || size(data) < HEADER_BYTES) return false;
  const sender = slice(data, 32, 52).toLowerCase();
  const executor = slice(data, 52, 72).toLowerCase();
  const to = otherChain(from);
  const validSenders: readonly string[] = [
    BRIDGE[from].tokens,
    BRIDGE[from].pls,
  ];
  const validExecutors: readonly string[] = [BRIDGE[to].tokens, BRIDGE[to].pls];
  return validSenders.includes(sender) && validExecutors.includes(executor);
}

/** Decodes an Omnibridge delivery call, returning the final recipient and whether a router unwraps it. */
function decodeDelivery(
  data: Hex,
  from?: ChainId,
): { recipient: Address; unwrapped: boolean } | undefined {
  try {
    if (!isHexBytes(data) || size(data) < HEADER_BYTES) return undefined;
    const lengthOf = (at: number) => Number(slice(data, at, at + 1));
    const start = HEADER_BYTES + lengthOf(76) + lengthOf(77);
    if (start >= size(data)) return undefined;
    const { args, functionName } = decodeFunctionData({
      abi: deliveryAbi,
      data: slice(data, start),
    });
    const at = functionName.startsWith("deploy") ? 4 : 1;
    const recipient = args[at] as Address;
    const extra = args[at + 2] as Hex | undefined;
    const expectedRouters: readonly string[] = from
      ? [BRIDGE[otherChain(from)].router]
      : Object.values(BRIDGE).map(({ router }) => router);
    const routed =
      !!extra &&
      size(extra) >= 20 &&
      expectedRouters.includes(recipient.toLowerCase());
    return {
      recipient: getAddress(routed ? slice(extra, 0, 20) : recipient),
      unwrapped: routed,
    };
  } catch {
    return undefined;
  }
}

/** Who a message pays, if it is a token transfer. */
export function receiverIn(data: Hex): Address | undefined {
  return decodeDelivery(data)?.recipient;
}

/** PulseChain's own index of the bridge, which its site uses too. Status never comes from here. */
const HISTORY: Record<ChainId, string> = BRIDGE_SUBGRAPH_URLS;
const HISTORY_PAGE_SIZE = 100;
const MAX_HISTORY_PAGES = 20;
const MAX_HISTORY_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_HISTORY_ENCODED_BYTES = 16_384;
const MAX_HISTORY_SYMBOL_LENGTH = 32;
const MAX_HISTORY_CLOCK_SKEW_SEC = 5 * 60;

const HISTORY_QUERY = `
  query ($account: String!) {
    sent: userRequests(where: { user: $account }, first: ${HISTORY_PAGE_SIZE}, orderBy: timestamp, orderDirection: desc) {
      to token symbol decimals amount timestamp txHash messageId encodedData
    }
  }
`;

const HISTORY_PAGE_QUERY = `
  query ($account: String!, $before: BigInt!, $skip: Int!) {
    sent: userRequests(where: { user: $account, timestamp_lte: $before }, first: ${HISTORY_PAGE_SIZE}, skip: $skip, orderBy: timestamp, orderDirection: desc) {
      to token symbol decimals amount timestamp txHash messageId encodedData
    }
  }
`;

const HISTORY_DIFF_QUERY = `
  query ($account: String!, $after: BigInt!) {
    sent: userRequests(where: { user: $account, timestamp_gte: $after }, first: ${HISTORY_PAGE_SIZE}, orderBy: timestamp, orderDirection: desc) {
      to token symbol decimals amount timestamp txHash messageId encodedData
    }
  }
`;

const HISTORY_DIFF_PAGE_QUERY = `
  query ($account: String!, $after: BigInt!, $before: BigInt!, $skip: Int!) {
    sent: userRequests(where: { user: $account, timestamp_gte: $after, timestamp_lte: $before }, first: ${HISTORY_PAGE_SIZE}, skip: $skip, orderBy: timestamp, orderDirection: desc) {
      to token symbol decimals amount timestamp txHash messageId encodedData
    }
  }
`;

export interface HistoryItem {
  to: Address | null;
  token: Address;
  symbol: string;
  decimals: number;
  amount: string;
  timestamp: string;
  txHash: Hash;
  messageId: Hash;
  encodedData: Hex;
}

/** Validates an untrusted subgraph record before constructing a `BridgeTransfer`. */
function parseHistoryItem(
  from: ChainId,
  raw: unknown,
): HistoryItem | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const item = raw as Record<string, unknown>;
  const {
    to,
    token,
    symbol,
    decimals,
    amount,
    timestamp,
    txHash,
    messageId,
    encodedData,
  } = item;
  if (
    !isHash32(txHash) ||
    !isHash32(messageId) ||
    !isHexBytes(encodedData) ||
    !isAddressHex(token) ||
    (to !== null && to !== undefined && !isAddressHex(to)) ||
    typeof symbol !== "string" ||
    symbol.length === 0 ||
    symbol.length > MAX_HISTORY_SYMBOL_LENGTH ||
    typeof decimals !== "number" ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 77
  ) {
    return undefined;
  }
  const amountText =
    typeof amount === "string" || typeof amount === "number"
      ? String(amount)
      : "";
  const timestampText =
    typeof timestamp === "string" || typeof timestamp === "number"
      ? String(timestamp)
      : "";
  if (!UINT_TEXT_RE.test(amountText) || !UINT_TEXT_RE.test(timestampText)) {
    return undefined;
  }
  const timestampSec = Number(timestampText);
  if (
    !Number.isSafeInteger(timestampSec) ||
    timestampSec > Math.floor(Date.now() / 1_000) + MAX_HISTORY_CLOCK_SKEW_SEC
  ) {
    return undefined;
  }
  const encodedBytes = size(encodedData);
  if (encodedBytes < HEADER_BYTES || encodedBytes > MAX_HISTORY_ENCODED_BYTES) {
    return undefined;
  }
  if (slice(encodedData, 0, 32).toLowerCase() !== messageId.toLowerCase()) {
    return undefined;
  }
  if (
    !isOmnibridgeMessage(from, encodedData) ||
    !decodeDelivery(encodedData, from)
  ) {
    return undefined;
  }
  return {
    to: to ?? null,
    token,
    symbol,
    decimals,
    amount: amountText,
    timestamp: timestampText,
    txHash: txHash.toLowerCase() as Hash,
    messageId: messageId.toLowerCase() as Hash,
    encodedData,
  };
}

/** Someone may have sent a token this app doesn't list. It keeps the symbol it has on its chain. */
export function toTransfer(from: ChainId, item: HistoryItem): BridgeTransfer {
  if (!isHash32(item.txHash) || !isHash32(item.messageId)) {
    throw new Error("Invalid bridge transfer hash");
  }
  if (
    !isHexBytes(item.encodedData) ||
    size(item.encodedData) < HEADER_BYTES ||
    slice(item.encodedData, 0, 32).toLowerCase() !==
      item.messageId.toLowerCase()
  ) {
    throw new Error("Mismatched bridge message header");
  }
  const txHash = item.txHash.toLowerCase() as Hash;
  const messageId = item.messageId.toLowerCase() as Hash;
  const through = (chainId: ChainId) => BRIDGE[chainId].router;
  const routes = routesByToken.get(`${from}_${item.token.toLowerCase()}`) ?? [];
  // ETH and PLS move as WETH and WPLS, so only the router on their side tells them apart.
  const route =
    routes.find(
      ({ by }) =>
        (by === "router") === (item.to?.toLowerCase() === through(from)),
    ) ?? routes[0];
  const arrives = route?.arrives ?? item.symbol;
  const delivery = decodeDelivery(item.encodedData, from);
  const unwrapped = delivery?.unwrapped ?? false;
  return {
    key: txHash,
    hash: txHash,
    from,
    symbol: route?.symbol ?? item.symbol,
    arrives: unwrapped ? arrives : (WRAPPED[arrives] ?? arrives),
    amount: Number(formatUnits(BigInt(item.amount), item.decimals)),
    to: delivery?.recipient,
    sentAt: Number(item.timestamp) * 1_000,
    message: { id: messageId, data: item.encodedData },
  };
}

async function fetchHistoryPage(
  account: Address,
  from: ChainId,
  options: { after?: string; cursor?: { before: string; skip: number } } = {},
): Promise<unknown[]> {
  const { after, cursor } = options;
  const body =
    after !== undefined
      ? cursor
        ? {
            query: HISTORY_DIFF_PAGE_QUERY,
            variables: {
              account: account.toLowerCase(),
              after,
              before: cursor.before,
              skip: cursor.skip,
            },
          }
        : {
            query: HISTORY_DIFF_QUERY,
            variables: {
              account: account.toLowerCase(),
              after,
            },
          }
      : cursor
        ? {
            query: HISTORY_PAGE_QUERY,
            variables: {
              account: account.toLowerCase(),
              before: cursor.before,
              skip: cursor.skip,
            },
          }
        : {
            query: HISTORY_QUERY,
            variables: { account: account.toLowerCase() },
          };
  const response = await fetch(HISTORY[from], {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`History answered ${response.status}`);
  let payload: { data?: { sent?: unknown } };
  if (typeof response.text === "function") {
    const rawText = await response.text();
    if (
      new TextEncoder().encode(rawText).byteLength > MAX_HISTORY_RESPONSE_BYTES
    ) {
      throw new Error("History response exceeded size limit");
    }
    payload = JSON.parse(rawText) as { data?: { sent?: unknown } };
  } else {
    payload = (await response.json()) as { data?: { sent?: unknown } };
  }
  if (!payload?.data || !Array.isArray(payload.data.sent)) {
    throw new Error("History answered without data");
  }
  return payload.data.sent.slice(0, HISTORY_PAGE_SIZE);
}

function mergeBridgeTransfers(
  fresh: readonly BridgeTransfer[],
  cached: readonly BridgeTransfer[],
): BridgeTransfer[] {
  const byMessage = new Map<string, BridgeTransfer>();
  for (const transfer of fresh) {
    const dedupKey = `${transfer.hash.toLowerCase()}:${transfer.message?.id.toLowerCase() ?? transfer.key}`;
    if (!byMessage.has(dedupKey)) byMessage.set(dedupKey, transfer);
  }
  for (const transfer of cached) {
    const dedupKey = `${transfer.hash.toLowerCase()}:${transfer.message?.id.toLowerCase() ?? transfer.key}`;
    if (!byMessage.has(dedupKey)) byMessage.set(dedupKey, transfer);
  }
  const sorted = [...byMessage.values()].sort((a, b) => b.sentAt - a.sentAt);
  const seenHashes = new Set<Hash>();
  return sorted.map((transfer) => {
    const hash = transfer.hash.toLowerCase() as Hash;
    if (seenHashes.has(hash)) {
      return { ...transfer, hash, key: transfer.message?.id ?? transfer.key };
    }
    seenHashes.add(hash);
    return { ...transfer, hash, key: hash };
  });
}

/** Everything an account has sent from one chain, newest first. Pulls only diffs when cached on device. */
export async function readBridgeHistory(
  account: Address,
  from: ChainId,
): Promise<BridgeTransfer[]> {
  const cached = loadBridgeHistory(account, from);
  const after =
    cached && cached.transfers.length > 0
      ? String(Math.max(0, cached.highWaterSec - BRIDGE_HISTORY_OVERLAP_SEC))
      : undefined;
  const fresh: BridgeTransfer[] = [];
  const seenMessages = new Set<string>();
  let cursor: { before: string; skip: number } | undefined;

  for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
    const rawPage = await fetchHistoryPage(account, from, { after, cursor });
    for (const raw of rawPage) {
      const item = parseHistoryItem(from, raw);
      if (!item) continue;
      const dedupKey = `${item.txHash}:${item.messageId}`;
      if (seenMessages.has(dedupKey)) continue;
      seenMessages.add(dedupKey);
      fresh.push(toTransfer(from, item));
    }

    if (rawPage.length < HISTORY_PAGE_SIZE) {
      const merged = mergeBridgeTransfers(fresh, cached?.transfers ?? []);
      if (merged.length > 0) {
        const highWaterSec = merged.reduce(
          (max, { sentAt }) => Math.max(max, Math.floor(sentAt / 1_000)),
          0,
        );
        saveBridgeHistory(account, from, { highWaterSec, transfers: merged });
      }
      return merged;
    }

    // Advance cursor using the last raw item's timestamp, skipping items sharing that timestamp.
    const lastTimestamp = rawPage
      .map((raw) => {
        const ts = (raw as Record<string, unknown> | null)?.timestamp;
        return typeof ts === "string" || typeof ts === "number"
          ? String(ts)
          : undefined;
      })
      .filter((ts): ts is string => !!ts && UINT_TEXT_RE.test(ts))
      .at(-1);
    if (!lastTimestamp) {
      const merged = mergeBridgeTransfers(fresh, cached?.transfers ?? []);
      if (merged.length > 0) {
        const highWaterSec = merged.reduce(
          (max, { sentAt }) => Math.max(max, Math.floor(sentAt / 1_000)),
          0,
        );
        saveBridgeHistory(account, from, { highWaterSec, transfers: merged });
      }
      return merged;
    }

    let tiesOnPage = 0;
    for (let i = rawPage.length - 1; i >= 0; i -= 1) {
      const ts = (rawPage[i] as Record<string, unknown> | null)?.timestamp;
      if (String(ts) === lastTimestamp) tiesOnPage += 1;
      else break;
    }
    const skip =
      cursor && cursor.before === lastTimestamp
        ? cursor.skip + tiesOnPage
        : tiesOnPage;
    cursor = { before: lastTimestamp, skip };
  }

  throw new Error("Bridge history exceeded page limit");
}
