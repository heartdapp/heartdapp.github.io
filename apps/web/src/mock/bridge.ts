import {
  type Address,
  createPublicClient,
  createWalletClient,
  custom,
  encodePacked,
  type Hex,
  keccak256,
  parseAbi,
} from "viem";
import { BRIDGE, type BridgeTransfer } from "../lib/bridge";
import type { ChainId } from "../lib/transfer";
import type { MockChain } from "./chain";
import { MOCK_VALIDATORS } from "./validators";

export const validatorAbi = parseAbi([
  "function executeAffirmation(bytes message)",
  "function submitSignature(bytes signature, bytes message)",
  "function requiredSignatures() view returns (uint256)",
  "function numAffirmationsSigned(bytes32 _hash) view returns (uint256)",
  "function numMessagesSigned(bytes32 _message) view returns (uint256)",
  "function affirmationsSigned(bytes32 _hash) view returns (bool)",
  "function messagesSigned(bytes32 _message) view returns (bool)",
]);
/** The bridge sets the top bit once there are enough. */
const ENOUGH = 1n << 255n;

/**
 * Has the next of the bridge's validators sign a transfer, on mock PulseChain, where they do that for both
 * ways. The last one delivers what goes to PulseChain. Returns false when nothing is left to sign.
 */
export async function signBridge(
  pulsechain: MockChain,
  from: ChainId,
  { message }: Pick<BridgeTransfer, "message">,
): Promise<Hex | false> {
  if (!message) return false;
  const transport = custom(pulsechain, { retryCount: 0 });
  const client = createPublicClient({ transport, cacheTime: 0 });
  const wallet = createWalletClient({ transport });
  const amb = { address: BRIDGE[369].messages, abi: validatorAbi } as const;
  const toPulse = from === 1;
  const messageHash = keccak256(message.data);
  const signed = await client.readContract({
    ...amb,
    functionName: toPulse ? "numAffirmationsSigned" : "numMessagesSigned",
    args: [messageHash],
  });
  if (signed & ENOUGH) return false;
  let account: Address | undefined;
  for (const validator of MOCK_VALIDATORS) {
    const hashSender = keccak256(
      encodePacked(["address", "bytes32"], [validator, messageHash]),
    );
    const alreadySigned = await client.readContract({
      ...amb,
      functionName: toPulse ? "affirmationsSigned" : "messagesSigned",
      args: [hashSender],
    });
    if (!alreadySigned) {
      account = validator;
      break;
    }
  }
  if (!account) {
    throw new Error(
      `All ${MOCK_VALIDATORS.length} mock validators have signed without reaching required signatures`,
    );
  }
  const options = { ...amb, account, chain: null } as const;
  if (toPulse)
    return wallet.writeContract({
      ...options,
      functionName: "executeAffirmation",
      args: [message.data],
    });
  const signature = (await pulsechain.request({
    method: "eth_sign",
    params: [account, message.data],
  })) as Hex;
  return wallet.writeContract({
    ...options,
    functionName: "submitSignature",
    args: [signature, message.data],
  });
}
