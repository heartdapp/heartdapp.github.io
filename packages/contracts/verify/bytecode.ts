import { type Abi, type Hex, toEventSelector, toFunctionSelector } from "viem";
import type { Contract } from "../src/index.js";

const PUSH0 = 0x5f;
const PUSH1 = 0x60;
const PUSH4 = 0x63;
const PUSH32 = 0x7f;
const JUMPI = 0x57;
const EQ = 0x14;
const DUP2 = 0x81;
/** Solidity compares other small numbers the same way, such as 0 and 1. A real selector is almost never this low. */
const LOWEST_SELECTOR = 0x10000;

const withoutZeros = (hex: string) => hex.replace(/^(0x)?(00)*/, "");

/**
 * What bytecode says about a contract, whether or not anyone published its source. To find the function a call is
 * for, Solidity compares the call's selector with each of its own, and jumps where they are equal.
 */
export function readBytecode(code: Hex) {
  const bytes = Buffer.from(code.slice(2), "hex");
  /** Selectors of its functions, and of any contract it can create. */
  const functions = new Set<Hex>();
  /** Every number in it, such as the topics of its events. */
  const constants = new Set<string>();
  for (let at = 0; at < bytes.length; at += 1) {
    const op = bytes[at] ?? 0;
    if (op < PUSH0 || op > PUSH32) continue;
    const size = op - PUSH0;
    const value = bytes.subarray(at + 1, at + 1 + size).toString("hex");
    constants.add(withoutZeros(value));
    at += size;
    if (op > PUSH4) continue;
    let next = at + 1;
    if (bytes[next] === DUP2) next += 1;
    const target = bytes[next + 1] ?? 0;
    const jump = next + 2 + (target - PUSH0);
    if (bytes[next] === EQ && target >= PUSH1 && bytes[jump] === JUMPI) {
      functions.add(`0x${value.padStart(8, "0")}`);
    }
  }
  return { functions, constants };
}

/**
 * Differences between an ABI and the bytecode that runs. Bytecode shows a function's name and inputs, but not what
 * it returns. With `unverified`, nothing else confirms the ABI, so it also has to be complete, with every event.
 */
export function compareBytecode(
  { unverified }: Pick<Contract, "unverified">,
  abi: Abi,
  code: Hex | undefined,
): string[] {
  // `codeHash` already reports a contract that isn't there.
  if (!code) return [];
  const { functions, constants } = readBytecode(code);
  const problems: string[] = [];
  const known = new Set<Hex>();
  for (const item of abi) {
    if (item.type === "function") {
      const selector = toFunctionSelector(item);
      known.add(selector);
      if (!functions.has(selector)) {
        problems.push(`${item.name} (${selector}) is not in the bytecode`);
      }
    } else if (item.type === "event" && unverified) {
      if (!constants.has(withoutZeros(toEventSelector(item)))) {
        problems.push(`event ${item.name} is not in the bytecode`);
      }
    }
  }
  if (unverified) {
    for (const selector of functions) {
      if (!known.has(selector) && Number(selector) >= LOWEST_SELECTOR) {
        problems.push(`the bytecode has ${selector}, which our ABI lacks`);
      }
    }
  }
  return problems;
}
