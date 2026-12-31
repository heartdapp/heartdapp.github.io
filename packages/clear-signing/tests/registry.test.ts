import { readFileSync } from "node:fs";
import type { ExternalDataProvider } from "@ethereum-sourcify/clear-signing";
import { type ChainId, chains, getContract } from "@heartdapp/contracts";
import * as abis from "@heartdapp/contracts/abis";
import { Ajv } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  type Abi,
  type AbiFunction,
  type AbiParameter,
  encodeFunctionData,
  type Hex,
  isAddress,
  parseAbiItem,
  parseTransaction,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { describe, expect, it } from "vitest";
import {
  type Descriptor,
  descriptors,
  type Rendered,
  render,
  show,
  toRendered,
} from "../src/index.js";

const file = (path: string) => new URL(`../${path}`, import.meta.url);
const read = <Json>(path: string): Json =>
  JSON.parse(readFileSync(file(path), "utf8"));

/** A file of examples, in the registry's own format. */
interface Examples {
  dataProvider?: {
    tokens?: Record<string, { symbol: string; decimals: number; name: string }>;
    nftCollectionNames?: Record<string, string>;
  };
  tests: { description: string; rawTx: Hex; expected: Rendered }[];
}
const examplesOf = (path: string) =>
  path.replace(/([^/]+)\.json$/, "testsv2/$1.tests.json");

const files = [...descriptors].map(([path, descriptor]) => ({
  path,
  descriptor,
  examples: read<Examples>(examplesOf(path)),
}));

type Formats = NonNullable<NonNullable<Descriptor["display"]>["formats"]>;
/** What a file says about each function, with what it takes from another file. */
function formatsOf(path: string, { includes, display }: Descriptor): Formats {
  const from =
    includes && new URL(includes, file(path)).pathname.split("clear-signing/");
  const other = from ? from[from.length - 1] : undefined;
  return {
    ...(other && formatsOf(other, read<Descriptor>(other))),
    ...display?.formats,
  };
}
const functionOf = (key: string) =>
  parseAbiItem(`function ${key}`) as AbiFunction;

const deploymentsOf = ({ context }: Descriptor) =>
  context.contract?.deployments ?? [];

/** The parts of a function's input that a file refers to, such as `_data` and `params.recipient`. */
function pathsIn(value: unknown, key = ""): string[] {
  if (typeof value === "string")
    return /path$/i.test(key) ? [value.replace(/^#\./, "")] : [];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([name, inside]) =>
    pathsIn(inside, Array.isArray(value) ? key : name),
  );
}
const namesIn = (inputs: readonly AbiParameter[], before = ""): string[] =>
  inputs.flatMap((input) =>
    "components" in input
      ? namesIn(input.components, `${before}${input.name}.`)
      : [`${before}${input.name}`],
  );

describe.each(files)("$path", ({ path, descriptor, examples }) => {
  const formats = Object.entries(formatsOf(path, descriptor));

  it("follows the standard", () => {
    // The two schemas are written for different versions of JSON Schema.
    const options = { strict: false, validateFormats: false } as const;
    const isDescriptor = new Ajv2020(options).compile(
      read<object>("specs/erc7730-v2.schema.json"),
    );
    const isExamples = new Ajv(options).compile(
      read<object>("specs/erc7730-tests-v2.schema.json"),
    );
    isDescriptor(descriptor);
    expect(isDescriptor.errors).toBeNull();
    isExamples(examples);
    expect(isExamples.errors).toBeNull();
    // Capital letters in an address are a checksum.
    const addresses = JSON.stringify(descriptor).match(/"0x[\da-f]{40}"/gi);
    for (const address of addresses ?? [])
      expect(isAddress(address.slice(1, -1)), address).toBe(true);
  });

  it("is about functions that the contracts have", () => {
    const listed = deploymentsOf(descriptor)
      // The registry's own file for WETH is about other chains too.
      .filter(({ chainId }) => chainId in chains)
      .map(({ chainId, address }) => {
        const contract = getContract(chainId, address);
        if (!contract) throw new Error(`${address} isn't listed on ${chainId}`);
        return (abis as Record<string, Abi>)[`${contract.abi}Abi`] ?? [];
      });
    expect(listed).not.toHaveLength(0);
    // The shared files for tokens name things their own way.
    for (const key of Object.keys(descriptor.display?.formats ?? {})) {
      const ours = functionOf(key);
      const theirs = listed.flatMap((abi) =>
        abi.filter(
          (item): item is AbiFunction =>
            item.type === "function" &&
            toFunctionSelector(item) === toFunctionSelector(ours),
        ),
      );
      expect(theirs, key).not.toHaveLength(0);
      for (const { inputs } of theirs)
        expect(namesIn(ours.inputs), key).toEqual(namesIn(inputs));
    }
  });

  it("leaves nothing out", () => {
    for (const [key, format] of formats) {
      const used = pathsIn(format);
      const missing = namesIn(functionOf(key).inputs).filter(
        (name) =>
          !used.some((path) => path === name || path.startsWith(`${name}.`)),
      );
      expect(missing, key).toEqual([]);
      const hidden = JSON.stringify(format).match(/"visible":"never"/g) ?? [];
      // Nobody can read the signatures of a claim, and the bridge checks them.
      expect(hidden).toHaveLength(key.includes("bytes _signatures") ? 1 : 0);
    }
  });

  it("has an example of everything", () => {
    const shown = new Set(
      examples.tests.map(({ rawTx }) =>
        parseTransaction(rawTx).data?.slice(0, 10),
      ),
    );
    for (const [key] of formats)
      expect(shown, key).toContain(toFunctionSelector(functionOf(key)));
  });

  it.each(examples.tests)("shows $description", async ({ rawTx, expected }) => {
    const { chainId = 0, to, data, value } = parseTransaction(rawTx);
    const { tokens = {}, nftCollectionNames = {} } =
      examples.dataProvider ?? {};
    const provider: ExternalDataProvider = {
      resolveToken: async (_, address) => tokens[address.toLowerCase()] ?? null,
      resolveNftCollectionName: async (_, address) => {
        const name = nftCollectionNames[address.toLowerCase()];
        return name ? { name } : null;
      },
      resolveChainInfo: async (id) =>
        id === 369
          ? {
              name: "PulseChain",
              nativeCurrency: { name: "Pulse", symbol: "PLS", decimals: 18 },
            }
          : {
              name: "Ethereum Mainnet",
              nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            },
    };
    const call = { chainId, to: to ?? "", data, value: value ?? 0n };
    expect(toRendered(await render(call, provider))).toEqual(expected);
  });
});

describe("a call that a wallet can't show", () => {
  const HEX = "0x2b591e99afe9f32eaa6214f7b7629768c40eeb39";
  const BRIDGED_HEX = "0x57fde0a71132198bbec939b98976993d8d89d225";
  const BRIDGE = "0x4fd0aaa7506f3d9cb8274bdb946ec42a1b8751ef";
  const ME = "0xde30de30de30de30de30de30de30de30de30de30";
  const call = (chainId: ChainId, to: Hex, key: string, args: unknown[]) => ({
    chainId,
    to,
    data: encodeFunctionData({
      abi: [functionOf(key)],
      args,
    }),
  });
  const TRANSFER = "transferAndCall(address _to, uint256 _value, bytes _data)";
  const STAKE = "stakeStart(uint256 newStakedHearts, uint256 newStakedDays)";

  it("is noticed", async () => {
    const right = [
      call(369, HEX, STAKE, [100_000_000n, 5_555n]),
      call(369, BRIDGED_HEX, TRANSFER, [BRIDGE, 100_000_000n, ME]),
    ];
    for (const one of right) expect((await show(one)).problems).toEqual([]);

    const wrong = {
      "a contract nobody described": call(369, zeroAddress, STAKE, [1n, 1n]),
      "a function nobody described": call(1, HEX, "stakeAll()", []),
      "tokens for a stranger, by the bridge's way": call(
        369,
        BRIDGED_HEX,
        TRANSFER,
        [ME, 100_000_000n, ME],
      ),
    };
    for (const [name, one] of Object.entries(wrong))
      expect((await show(one)).problems, name).not.toEqual([]);
  });
});
