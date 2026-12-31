import type { Address } from "viem";

/**
 * Accounts the engine can sign for, which anyone can: their keys are published for testing. Demo's copies of
 * the bridge accept them as validators next to the real ones, so transfers get across.
 */
export const MOCK_VALIDATORS: Address[] = [
  "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266",
  "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
  "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc",
  "0x90f79bf6eb2c4f870365e785982e1f101e93b906",
  "0x15d34aaf54267db7d7c367839aaf71a00a2c6a65",
];
