import type { Address } from "viem";
import { type BridgeRoute, routeFrom } from "./bridge";
import { DEMO_RECIPIENT, isDemo } from "./demo";
import type { ChainId, TokenBalance } from "./transfer";

/** What has been chosen in Send so far. */
export interface SendDraft {
  /** An address or a name, as typed. */
  recipient: string;
  /** Explicit supported EIP-681 `@chainId` captured from paste, input, or QR scan. */
  targetChain?: ChainId;
  /** Which token on which chain. Kept from the start, because the other chain's balances may load later. */
  from?: Pick<TokenBalance, "chainId" | "symbol">;
  /** Missing until it is chosen. */
  to?: ChainId;
}

export interface SendPlan {
  held: TokenBalance;
  /** The chain it goes to. */
  to: ChainId;
  /** The way over the bridge, when that is another chain. */
  route: BridgeRoute | undefined;
}

/**
 * Where a draft sends from and to. It stays on one chain unless another was chosen, and that chain is all it
 * takes to send over the bridge.
 */
export function planSend(
  sendable: TokenBalance[],
  { from, to }: SendDraft,
): SendPlan | undefined {
  // Never another token than the one chosen, even when there is nothing left of it to send.
  const held = sendable.find(
    ({ chainId, symbol }) =>
      !from || (chainId === from.chainId && symbol === from.symbol),
  );
  if (!held) return undefined;
  const crosses = to !== undefined && to !== held.chainId;
  const route = crosses ? routeFrom(held.chainId, held.symbol) : undefined;
  return { held, to: route && to ? to : held.chainId, route };
}

/**
 * Who gets it. Without an address, something sent to another chain goes to the same wallet there. On one chain
 * that would do nothing, so there it has to be entered.
 */
export function receiverOf(
  plan: SendPlan,
  from: Address,
  { text, address }: { text: string; address: Address | undefined },
): Address | undefined {
  if (address || text.trim()) return address;
  if (plan.route) return from;
  // So the demo can be tried without an address at hand.
  return isDemo(from) ? DEMO_RECIPIENT : undefined;
}
