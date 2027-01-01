import { type Abi, type Hex, toEventSelector, toFunctionSelector } from "viem";
import type { Contract } from "../src/index.js";

const STOP = 0x00;
const LT = 0x10;
const GT = 0x11;
const EQ = 0x14;
const ISZERO = 0x15;
const CALLVALUE = 0x34;
const SSTORE = 0x55;
const JUMP = 0x56;
const JUMPI = 0x57;
const JUMPDEST = 0x5b;
const PUSH0 = 0x5f;
const PUSH1 = 0x60;
const PUSH4 = 0x63;
const PUSH32 = 0x7f;
const DUP1 = 0x80;
const DUP2 = 0x81;
const LOG0 = 0xa0;
const LOG4 = 0xa4;
const CREATE = 0xf0;
const RETURN = 0xf3;
const CREATE2 = 0xf5;
const REVERT = 0xfd;
const INVALID = 0xfe;
const SELFDESTRUCT = 0xff;

const withoutZeros = (hex: string) => hex.replace(/^(0x)?(00)*/, "");

/** Detects a Solidity non-payable guard (`CALLVALUE [DUP1] ISZERO PUSH1..4 JUMPI ... REVERT`) inside one basic block. */
function hasNonPayableGuard(
  bytes: Buffer,
  start: number,
  limit: number,
): boolean {
  const end = Math.min(bytes.length, limit);
  for (let i = start; i < end; i += 1) {
    const op = bytes[i] ?? 0;
    if (op >= PUSH0 && op <= PUSH32) {
      i += op - PUSH0;
      continue;
    }
    if (
      op === JUMP ||
      op === STOP ||
      op === RETURN ||
      op === REVERT ||
      op === INVALID ||
      op === JUMPDEST
    ) {
      return false;
    }
    if (op !== CALLVALUE) continue;
    let pos = i + 1;
    if (bytes[pos] === DUP1) pos += 1;
    if (bytes[pos] !== ISZERO) continue;
    const targetOp = bytes[pos + 1] ?? 0;
    if (targetOp < PUSH1 || targetOp > PUSH4) continue;
    const afterJumpi = pos + 2 + (targetOp - PUSH0);
    if (bytes[afterJumpi] !== JUMPI) continue;
    for (
      let k = afterJumpi + 1;
      k < Math.min(bytes.length, afterJumpi + 12);
      k += 1
    ) {
      const kop = bytes[k] ?? 0;
      if (kop === REVERT || kop === INVALID) return true;
      if (kop === JUMP || kop === JUMPDEST || kop === STOP || kop === RETURN) {
        break;
      }
      if (kop >= PUSH0 && kop <= PUSH32) k += kop - PUSH0;
    }
  }
  return false;
}

/**
 * What bytecode says about a contract, whether or not anyone published its source. To find the function a call is
 * for, Solidity compares the call's selector with each of its own in the dispatcher preamble, and jumps where they
 * match (or falls through after `EQ; ISZERO; PUSH*; JUMPI`).
 */
export function readBytecode(code: Hex) {
  const bytes = Buffer.from(code.slice(2), "hex");
  /** Selectors dispatched by this contract's preamble. */
  const functions = new Set<Hex>();
  /** Every number in it, such as the topics of its events. */
  const constants = new Set<string>();
  /** Observed LOGn topic counts (1..4) for each 32-byte topic constant. */
  const eventTopics = new Map<string, Set<number>>();
  const dispatchTargets = new Map<
    Hex,
    { bodyStart: number; fallthrough: boolean }
  >();

  let firstSelectorAt = bytes.length;
  let inDispatcher = true;
  const handlerStarts = new Set<number>();
  const resumeDispatcherAt = new Set<number>();
  const recentTopics: string[] = [];

  for (let at = 0; at < bytes.length; at += 1) {
    if (resumeDispatcherAt.has(at)) {
      inDispatcher = true;
    } else if (handlerStarts.has(at)) {
      inDispatcher = false;
    }

    const op = bytes[at] ?? 0;
    if (op >= PUSH0 && op <= PUSH32) {
      const size = op - PUSH0;
      const value = bytes.subarray(at + 1, at + 1 + size).toString("hex");
      const clean = withoutZeros(value);
      constants.add(clean);
      if (size === 32) {
        recentTopics.push(clean);
        if (recentTopics.length > 8) recentTopics.shift();
      }
      const afterPush = at + size;

      if (inDispatcher && op <= PUSH4) {
        let next = afterPush + 1;
        if (bytes[next] === DUP2) next += 1;
        const cmp = bytes[next] ?? 0;
        if (cmp === EQ) {
          let fallthrough = false;
          let targetPos = next + 1;
          if (bytes[targetPos] === ISZERO) {
            fallthrough = true;
            targetPos += 1;
          }
          const targetOp = bytes[targetPos] ?? 0;
          if (targetOp >= PUSH1 && targetOp <= PUSH4) {
            const targetSize = targetOp - PUSH0;
            const jumpPos = targetPos + 1 + targetSize;
            if (jumpPos < bytes.length && bytes[jumpPos] === JUMPI) {
              const selector = `0x${value.padStart(8, "0")}` as Hex;
              const targetHex = bytes
                .subarray(targetPos + 1, jumpPos)
                .toString("hex");
              const target = Number.parseInt(targetHex, 16);
              functions.add(selector);
              if (at < firstSelectorAt) firstSelectorAt = at;
              if (fallthrough) {
                dispatchTargets.set(selector, {
                  bodyStart: jumpPos + 1,
                  fallthrough: true,
                });
                if (target > jumpPos && target < bytes.length) {
                  resumeDispatcherAt.add(target);
                }
                inDispatcher = false;
              } else {
                dispatchTargets.set(selector, {
                  bodyStart: target,
                  fallthrough: false,
                });
                if (target > at && target < bytes.length) {
                  handlerStarts.add(target);
                }
              }
            }
          }
        } else if (cmp === LT || cmp === GT) {
          const targetPos = next + 1;
          const targetOp = bytes[targetPos] ?? 0;
          if (targetOp >= PUSH1 && targetOp <= PUSH4) {
            const targetSize = targetOp - PUSH0;
            const jumpPos = targetPos + 1 + targetSize;
            if (jumpPos < bytes.length && bytes[jumpPos] === JUMPI) {
              const targetHex = bytes
                .subarray(targetPos + 1, jumpPos)
                .toString("hex");
              const target = Number.parseInt(targetHex, 16);
              if (target > jumpPos && target < bytes.length) {
                resumeDispatcherAt.add(target);
              }
            }
          }
        }
      }
      at = afterPush;
      continue;
    }

    if (op >= LOG0 && op <= LOG4) {
      const topicCount = op - LOG0;
      if (topicCount >= 1) {
        for (const hash of recentTopics) {
          let counts = eventTopics.get(hash);
          if (!counts) {
            counts = new Set();
            eventTopics.set(hash, counts);
          }
          counts.add(topicCount);
        }
      }
      recentTopics.length = 0;
      inDispatcher = false;
    } else if (
      op === SSTORE ||
      op === CREATE ||
      op === CREATE2 ||
      op === SELFDESTRUCT
    ) {
      inDispatcher = false;
    } else if (
      op === JUMP ||
      op === JUMPDEST ||
      op === STOP ||
      op === RETURN ||
      op === REVERT ||
      op === INVALID
    ) {
      recentTopics.length = 0;
    }
  }

  const nonPayable = new Map<Hex, boolean>();
  const globalNonPayable = hasNonPayableGuard(bytes, 0, firstSelectorAt);
  for (const [selector, { bodyStart, fallthrough }] of dispatchTargets) {
    if (globalNonPayable) {
      nonPayable.set(selector, true);
    } else if (fallthrough) {
      if (bodyStart < bytes.length) {
        nonPayable.set(
          selector,
          hasNonPayableGuard(bytes, bodyStart, bodyStart + 24),
        );
      }
    } else if (bodyStart < bytes.length && bytes[bodyStart] === JUMPDEST) {
      nonPayable.set(
        selector,
        hasNonPayableGuard(bytes, bodyStart + 1, bodyStart + 25),
      );
    }
  }

  return { functions, constants, eventTopics, nonPayable };
}

/**
 * Differences between an ABI and the bytecode that runs. Bytecode shows a function's name and inputs, but not what
 * it returns. With `unverified`, nothing else confirms the ABI, so it also has to be complete, with every event,
 * topic count, and payable/nonpayable guard checked.
 */
export function compareBytecode(
  { unverified }: Pick<Contract, "unverified">,
  abi: Abi,
  code: Hex | undefined,
): string[] {
  // `codeHash` already reports a contract that isn't there.
  if (!code) return [];
  const { functions, constants, eventTopics, nonPayable } = readBytecode(code);
  const problems: string[] = [];
  const known = new Set<Hex>();
  for (const item of abi) {
    if (item.type === "function") {
      const selector = toFunctionSelector(item);
      known.add(selector);
      if (!functions.has(selector)) {
        problems.push(`${item.name} (${selector}) is not in the bytecode`);
      } else if (unverified) {
        const rejectsEth = nonPayable.get(selector);
        if (rejectsEth === true && item.stateMutability === "payable") {
          problems.push(
            `${item.name} (${selector}) is payable in our ABI, but bytecode rejects ETH`,
          );
        } else if (rejectsEth === false && item.stateMutability !== "payable") {
          problems.push(
            `${item.name} (${selector}) is ${item.stateMutability} in our ABI, but bytecode accepts ETH`,
          );
        }
      }
    } else if (item.type === "event" && unverified) {
      const topic = withoutZeros(toEventSelector(item));
      if (!constants.has(topic)) {
        problems.push(`event ${item.name} is not in the bytecode`);
      } else if (!item.anonymous) {
        const expectedTopics =
          1 + item.inputs.filter((input) => input.indexed).length;
        const observed = eventTopics.get(topic);
        if (observed && !observed.has(expectedTopics)) {
          problems.push(
            `event ${item.name} has ${expectedTopics - 1} indexed inputs in our ABI, but bytecode emits LOG${[...observed].sort().join("/")}`,
          );
        }
      }
    }
  }
  if (unverified) {
    for (const selector of functions) {
      if (!known.has(selector)) {
        problems.push(`the bytecode has ${selector}, which our ABI lacks`);
      }
    }
  }
  return problems;
}
