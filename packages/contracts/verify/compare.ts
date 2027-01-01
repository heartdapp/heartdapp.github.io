import type { Abi, AbiParameter } from "viem";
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

  const problems = (Object.keys(expected) as (keyof OnchainState)[])
    .filter((field) => show(expected[field]) !== show(state[field]))
    .map(
      (field) =>
        `${field} is ${show(state[field])}, expected ${show(expected[field])}`,
    );

  if (state.proxyIssues?.length) {
    problems.push(...state.proxyIssues);
  }
  if (!contract.implementation && state.implementation) {
    problems.push(
      `implementation is ${show(state.implementation)}, expected nothing`,
    );
  }
  if (
    contract.type === "pool" &&
    contract.fee === undefined &&
    state.fee !== undefined
  ) {
    problems.push(`fee is ${show(state.fee)}, expected nothing`);
  }
  if (token && token.name !== contract.name) {
    problems.push(
      `tokens.json name is ${show(token.name)}, expected ${show(contract.name)}`,
    );
  }

  return problems;
}

/** Names count too: viem uses them to read events and structs. */
const list = (
  parameters: readonly (AbiParameter & { indexed?: boolean })[] = [],
): string =>
  parameters
    .map((parameter) => {
      const type =
        "components" in parameter
          ? `(${list(parameter.components)})${parameter.type.slice(5)}`
          : parameter.type;
      return [type, parameter.indexed && "indexed", parameter.name]
        .filter(Boolean)
        .join(" ");
    })
    .join(", ");

/** Collapses control characters/newlines from untrusted explorer ABI strings so reports stay single-line. */
const cleanText = (value: string): string =>
  value.replace(/[\r\n\t\p{Cc}]+/gu, " ").trim();

/** One line for everything in it: functions, events, errors, the constructor, and what takes plain transfers. */
function describeAbi(abi: Abi): Set<string> {
  return new Set(
    abi.map((item) =>
      cleanText(
        [
          item.type,
          `${"name" in item ? item.name : ""}(${"inputs" in item ? list(item.inputs) : ""})`,
          "anonymous" in item && item.anonymous && "anonymous",
          "stateMutability" in item && item.stateMutability,
          "outputs" in item && `returns (${list(item.outputs)})`,
        ]
          .filter(Boolean)
          .join(" "),
      ),
    ),
  );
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
  const problems: string[] = [];
  if (abiSource) {
    problems.push(...compareAbi(abi, abiSource.abi));
  }
  if (source && source.contractName !== contract.contractName) {
    problems.push(
      `contractName is ${show(source.contractName)}, expected ${show(contract.contractName)}`,
    );
  }
  if (!source || !abiSource) {
    if (!contract.unverified) {
      problems.push("source code is not verified");
    }
    return problems;
  }
  if (contract.unverified) {
    problems.push("source code is now verified, so remove `unverified`");
  }
  return problems;
}
