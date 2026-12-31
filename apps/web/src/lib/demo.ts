import { type Address, getAddress } from "viem";

/** Demo mode's wallet, on the mock chains. Made up, so nobody has its key. */
export const DEMO_ACCOUNT = getAddress(
  "0xde30de30de30de30de30de30de30de30de30de30",
);
/** Fills in Send, so it can be shown without an address at hand. */
export const DEMO_RECIPIENT = getAddress(
  "0x1234567890123456789012345678901234567890",
);
export const isDemo = (account: Address | undefined) =>
  account !== undefined && account.toLowerCase() === DEMO_ACCOUNT.toLowerCase();
