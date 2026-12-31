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
  keccak256,
  type Log,
  numberToHex,
  parseAbi,
  parseEventLogs,
  size,
  slice,
  TransactionReceiptNotFoundError,
} from "viem";
import { type AllowStep, allow } from "./allowance";
import { STAKEABLE } from "./stakes";
import type { ChainId } from "./transfer";
import { tokensOn } from "./valuation";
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
    "function relayedMessages(bytes32 _txHash) view returns (bool)",
    "function messageCallStatus(bytes32 _messageId) view returns (bool)",
    "function safeExecuteSignaturesWithAutoGasLimit(bytes _data, bytes _signatures)",
  ]),
  homeOmnibridge: parseAbi([
    "event TokensBridgingInitiated(address indexed token, address indexed sender, uint256 value, bytes32 indexed messageId)",
    "function minPerTx(address _token) view returns (uint256)",
    "function maxAvailablePerTx(address _token) view returns (uint256)",
    "function feeManager() view returns (address)",
    "function relayTokens(address token, address _receiver, uint256 _value)",
  ]),
  omnibridgeFeeManager: parseAbi([
    "function getFee(bytes32 _feeType, address _token) view returns (uint256)",
  ]),
  wethOmnibridgeRouter: parseAbi([
    "function wrapAndRelayTokens(address _receiver) payable",
  ]),
  bridgedToken: parseAbi([
    "function transferAndCall(address _to, uint256 _value, bytes _data) returns (bool)",
  ]),
};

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

/** A token's way off a chain, if the bridge is offered for it there. */
export const routeFrom = (chainId: ChainId, symbol: string) =>
  BRIDGE_ROUTES.find(
    (route) => route.from === chainId && route.symbol === symbol,
  );

/** Whether what arrives is a different token, because the other chain has its own by that name. */
export const isCopied = ({ by, symbol, arrives }: BridgeRoute) =>
  by === "approval" && symbol !== arrives;

/** Whether what arrives could be staked where it came from, and can't be there. */
export const losesStaking = (route: BridgeRoute) =>
  isCopied(route) && STAKEABLE.has(route.symbol);

/** Whether what arrives has next to no market. Ethereum's HEX is the only copy people trade. */
export const isHardToSell = (route: BridgeRoute) =>
  isCopied(route)
    ? route.arrives !== "eHEX"
    : route.from === PULSECHAIN && ["PLSX", "INC"].includes(route.symbol);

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
  /** The most it takes at once, or what is left of today's limit. */
  max: bigint;
  /** Its part of the amount, out of 10^18. */
  fee: bigint;
}

export const feeOn = (value: bigint, { fee }: BridgeTerms) =>
  (value * fee) / ONE;

export async function readBridgeTerms(
  config: Config,
  { from, token, tokenAcross, bridge, symbol }: BridgeRoute,
): Promise<BridgeTerms> {
  const home = { chainId: PULSECHAIN, abi: bridgeAbis.homeOmnibridge } as const;
  const pls = (WRAPPED[symbol] ?? symbol) === "WPLS";
  const limits = { address: bridge, abi: bridgeAbis.homeOmnibridge } as const;
  const [[min, max], fee] = await Promise.all([
    multicall(config, {
      chainId: from,
      allowFailure: false,
      contracts: [
        { ...limits, functionName: "minPerTx", args: [token] },
        { ...limits, functionName: "maxAvailablePerTx", args: [token] },
      ],
    }),
    // Only PulseChain's side charges, whichever way it goes.
    readContract(config, {
      ...home,
      address: BRIDGE[PULSECHAIN][pls ? "pls" : "tokens"],
      functionName: "feeManager",
    }).then((address) =>
      readContract(config, {
        chainId: PULSECHAIN,
        address,
        abi: bridgeAbis.omnibridgeFeeManager,
        functionName: "getFee",
        args: [FEE_TYPES[from], from === PULSECHAIN ? token : tokenAcross],
      }),
    ),
  ]);
  return { min, max, fee };
}

/** Smart accounts keep an ordinary wallet's address, with a pointer to a contract as its code. */
const DELEGATED = "0xef0100";

/**
 * Whether an address is a contract that isn't on the other chain, such as a Safe. Nobody could move what
 * arrived there.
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
  return !!here && !here.startsWith(DELEGATED) && !there;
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
): Promise<Hash> {
  const { from: chainId, token, bridge, by } = send.route;
  if (by === "approval")
    await allow(
      config,
      send.from,
      { chainId, token, spender: bridge, amount: send.value },
      onStep,
    );
  onStep("send");
  const { request } = await simulateBridge(config, send);
  await switchTo(config, chainId);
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

/** Blocks that transfers are in, which don't change. */
const sentBlocks = new Map<Hash, bigint>();

async function readConfirmations(
  config: Config,
  chainId: ChainId,
  hash: Hash,
): Promise<{ done: number; needed: number }> {
  const known = sentBlocks.get(hash);
  const [block, head, needed] = await Promise.all([
    known ??
      getTransactionReceipt(config, { chainId, hash }).then(
        ({ blockNumber }) => blockNumber,
      ),
    getBlockNumber(config, { chainId }),
    readContract(config, {
      chainId,
      address: BRIDGE[chainId].messages,
      abi: bridgeAbis.homeAmb,
      functionName: "requiredBlockConfirmations",
    }),
  ]);
  sentBlocks.set(hash, block);
  // Endpoints can be a few blocks apart.
  const done = Math.max(0, Number(head - block));
  return { done: Math.min(done, Number(needed)), needed: Number(needed) };
}

/** Asks the bridge's contracts how far a transfer has come. */
export async function readBridgeStatus(
  config: Config,
  transfer: BridgeTransfer,
): Promise<BridgeStatus> {
  const { hash, from } = transfer;
  const message = await messageOf(config, transfer);
  if (message === "pending") return { stage: "sending" };
  if (message === "failed") return { stage: "unsent" };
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

  if (claim) {
    const [claimed, succeeded] = claim;
    if (claimed) return { stage: succeeded ? "arrived" : "failed" };
    if (enough) return { stage: "ready" };
  } else if (enough) {
    return { stage: delivered ? "arrived" : "failed" };
  }
  if (count === 0) {
    const confirmations = await readConfirmations(config, from, hash);
    if (confirmations.done < confirmations.needed)
      return { stage: "confirming", ...confirmations };
  }
  return { stage: "signing", done: count, needed: Number(needed) };
}

/** Packs signatures the way the bridge reads them: how many, then every v, every r and every s. */
export function packSignatures(signatures: readonly Hex[]): Hex {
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
): Promise<Hash> {
  const message = await messageOf(config, transfer);
  if (typeof message === "string") throw new Error("Nothing to claim");
  const { id, data } = message;
  const home = {
    chainId: PULSECHAIN,
    address: BRIDGE[PULSECHAIN].messages,
    abi: bridgeAbis.homeAmb,
  } as const;
  const signed = keccak256(data);
  const [word, claimed] = await Promise.all([
    readContract(config, {
      ...home,
      functionName: "numMessagesSigned",
      args: [signed],
    }),
    readContract(config, {
      chainId: ETHEREUM,
      address: BRIDGE[ETHEREUM].messages,
      abi: bridgeAbis.foreignAmb,
      functionName: "relayedMessages",
      args: [id],
    }),
  ]);
  const { count, enough } = readSignatures(word);
  if (claimed) throw new Error("Already claimed");
  if (!enough) throw new Error("Not signed yet");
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
  const { request } = await simulateContract(config, {
    account,
    chainId: ETHEREUM,
    address: BRIDGE[ETHEREUM].messages,
    abi: bridgeAbis.foreignAmb,
    functionName: "safeExecuteSignaturesWithAutoGasLimit",
    args: [data, packSignatures(signatures)],
  });
  await switchTo(config, ETHEREUM);
  return writeContract(config, request);
}

/** Finds the bridge's message in a transaction's logs. */
export function messageIn(
  chainId: ChainId,
  logs: Log[],
): BridgeMessage | undefined {
  const [event] = parseEventLogs({
    abi: [...bridgeAbis.homeAmb, ...bridgeAbis.foreignAmb],
    eventName: ["UserRequestForSignature", "UserRequestForAffirmation"],
    logs: logs.filter(
      ({ address }) => address.toLowerCase() === BRIDGE[chainId].messages,
    ),
  });
  return (
    event && { id: event.args.messageId, data: event.args.encodedData as Hex }
  );
}

/** Messages read from the chain, which don't change. */
const messages = new Map<Hash, BridgeMessage>();

/** What a transfer's transaction told the other chain. */
async function messageOf(
  config: Config,
  { from: chainId, hash, message }: BridgeTransfer,
): Promise<BridgeMessage | "pending" | "failed"> {
  const known = message ?? messages.get(hash);
  if (known) return known;
  try {
    const { logs, status } = await getTransactionReceipt(config, {
      chainId,
      hash,
    });
    const found = status === "success" && messageIn(chainId, logs);
    if (!found) return "failed";
    messages.set(hash, found);
    return found;
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) return "pending";
    throw error;
  }
}

/** Which transfers have arrived, in one request, so a long history isn't followed one by one. */
export async function readArrived(
  config: Config,
  from: ChainId,
  transfers: BridgeTransfer[],
): Promise<Set<string>> {
  const known = transfers.flatMap(({ key, message }) =>
    message ? { key, id: message.id } : [],
  );
  const to = otherChain(from);
  const arrived = await multicall(config, {
    chainId: to,
    allowFailure: false,
    contracts: known.map(({ id }) => ({
      address: BRIDGE[to].messages,
      abi: bridgeAbis.homeAmb,
      functionName: "messageCallStatus" as const,
      args: [id] as const,
    })),
  });
  return new Set(known.flatMap(({ key }, i) => (arrived[i] ? key : [])));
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

/** Who a message pays, if it is a token transfer. */
export function receiverIn(data: Hex): Address | undefined {
  try {
    const lengthOf = (at: number) => Number(slice(data, at, at + 1));
    const start = HEADER_BYTES + lengthOf(76) + lengthOf(77);
    const { args, functionName } = decodeFunctionData({
      abi: deliveryAbi,
      data: slice(data, start),
    });
    const at = functionName.startsWith("deploy") ? 4 : 1;
    const recipient = args[at] as Address;
    const extra = args[at + 2] as Hex | undefined;
    const routed =
      extra &&
      size(extra) >= 20 &&
      Object.values(BRIDGE).some(
        ({ router }) => router === recipient.toLowerCase(),
      );
    return getAddress(routed ? slice(extra, 0, 20) : recipient);
  } catch {
    return undefined;
  }
}

/** PulseChain's own index of the bridge, which its site uses too. Status never comes from here. */
const HISTORY: Record<ChainId, string> = {
  [ETHEREUM]:
    "https://graph.ethereum.pulsechain.com/subgraphs/name/ethereum/bridge",
  [PULSECHAIN]: "https://graph.pulsechain.com/subgraphs/name/pulsechain/bridge",
};
const HISTORY_QUERY = `
  query ($account: String!) {
    sent: userRequests(where: { user: $account }, first: 100, orderBy: timestamp, orderDirection: desc) {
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

/** Someone may have sent a token this app doesn't list. It keeps the symbol it has on its chain. */
export function toTransfer(from: ChainId, item: HistoryItem): BridgeTransfer {
  const through = (chainId: ChainId) => BRIDGE[chainId].router;
  const routes = BRIDGE_ROUTES.filter(
    (route) => route.from === from && route.token === item.token.toLowerCase(),
  );
  // ETH and PLS move as WETH and WPLS, so only the router on their side tells them apart.
  const route =
    routes.find(
      ({ by }) =>
        (by === "router") === (item.to?.toLowerCase() === through(from)),
    ) ?? routes[0];
  const arrives = route?.arrives ?? item.symbol;
  const unwrapped = item.encodedData
    .toLowerCase()
    .includes(through(otherChain(from)).slice(2));
  return {
    key: item.txHash,
    hash: item.txHash,
    from,
    symbol: route?.symbol ?? item.symbol,
    arrives: unwrapped ? arrives : (WRAPPED[arrives] ?? arrives),
    amount: Number(formatUnits(BigInt(item.amount), item.decimals)),
    to: receiverIn(item.encodedData),
    sentAt: Number(item.timestamp) * 1_000,
    message: { id: item.messageId, data: item.encodedData },
  };
}

/** Everything an account has sent from one chain, newest first. */
export async function readBridgeHistory(
  account: Address,
  from: ChainId,
): Promise<BridgeTransfer[]> {
  const response = await fetch(HISTORY[from], {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      query: HISTORY_QUERY,
      variables: { account: account.toLowerCase() },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`History answered ${response.status}`);
  const { data } = await response.json();
  if (!data) throw new Error("History answered without data");
  const seen = new Set<Hash>();
  return (
    (data.sent as HistoryItem[])
      // The first few transfers were indexed without their message.
      .filter(({ encodedData, messageId }) => encodedData && messageId)
      .map((item) => {
        const transfer = toTransfer(from, item);
        if (seen.has(item.txHash)) return { ...transfer, key: item.messageId };
        seen.add(item.txHash);
        return transfer;
      })
  );
}
