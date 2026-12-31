import {
  type Abi,
  type AbiParameter,
  toEventSelector,
  toFunctionSelector,
} from "viem";
import type { Contract, Token } from "../src/index.js";
import type { VerifiedSource } from "./explorers.js";
import type { OnchainState } from "./onchain.js";

const show = (value: unknown) =>
  value === undefined ? "nothing" : JSON.stringify(value);

/** Differences between the index and what an endpoint returned. Empty means they match. */
export function compareOnchain(
  contract: Contract,
  token: Token | undefined,
  state: OnchainState,
): string[] {
  const expected: OnchainState = { codeHash: contract.codeHash };
  if (contract.implementation) {
    expected.implementation = contract.implementation;
    expected.implementationCodeHash = contract.implementationCodeHash;
  }
  if (contract.type === "erc20" || contract.type === "erc721") {
    expected.name = contract.name;
  }
  if (contract.type === "erc20") {
    expected.symbol = contract.symbol ?? token?.symbol;
    expected.decimals = token?.decimals;
  }
  if (contract.type === "pool") expected.tokens = contract.tokens;
  if (contract.fee !== undefined) expected.fee = contract.fee;

  return (Object.keys(expected) as (keyof OnchainState)[])
    .filter((field) => show(expected[field]) !== show(state[field]))
    .map(
      (field) =>
        `${field} is ${show(state[field])}, expected ${show(expected[field])}`,
    );
}

const types = (parameters: readonly AbiParameter[] = []): string =>
  parameters
    .map((parameter) =>
      "components" in parameter
        ? `(${types(parameter.components)})${parameter.type.slice(5)}`
        : parameter.type,
    )
    .join(",");

/** One line per function and event: enough to change how a call is encoded, sent or decoded. */
function describeAbi(abi: Abi): Set<string> {
  const lines = new Set<string>();
  for (const item of abi) {
    if (item.type === "function") {
      lines.add(
        `function ${item.name}(${types(item.inputs)}) ${item.stateMutability} returns (${types(item.outputs)}) ${toFunctionSelector(item)}`,
      );
    } else if (item.type === "event") {
      const indexed = item.inputs.map((input) => (input.indexed ? 1 : 0));
      lines.add(
        `event ${item.name}(${types(item.inputs)}) indexed ${indexed.join("")} ${toEventSelector(item)}`,
      );
    }
  }
  return lines;
}

export function compareAbi(ours: Abi, verified: Abi): string[] {
  const a = describeAbi(ours);
  const b = describeAbi(verified);
  return [
    ...[...a]
      .filter((line) => !b.has(line))
      .map((line) => `not in the verified ABI: ${line}`),
    ...[...b]
      .filter((line) => !a.has(line))
      .map((line) => `missing from our ABI: ${line}`),
  ];
}

/** `source` is for the address itself. `abiSource` is for the implementation of a proxy, otherwise the same. */
export function compareSource(
  contract: Contract,
  abi: Abi,
  source: VerifiedSource,
  abiSource: VerifiedSource,
): string[] {
  if (!source || !abiSource) {
    return contract.unverified ? [] : ["source code is not verified"];
  }
  const problems = compareAbi(abi, abiSource.abi);
  if (contract.unverified) {
    problems.push("source code is now verified, so remove `unverified`");
  }
  if (source.contractName !== contract.contractName) {
    problems.push(
      `contractName is ${show(source.contractName)}, expected ${show(contract.contractName)}`,
    );
  }
  return problems;
}
