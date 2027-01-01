import { readFileSync } from "node:fs";
import type {
  DisplayModel,
  ExternalDataProvider,
} from "@ethereum-sourcify/clear-signing";
import {
  type Address,
  type ChainId,
  chains,
  getContract,
  getToken,
} from "@heartdapp/contracts";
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
  buildTrustedTokens,
  CHAIN_NAMES,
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
type FormatValue = Formats[string];

/** What a file says about each function, with what it takes from another file, tracking `ercs/` provenance. */
function formatsWithOrigin(
  path: string,
  { includes, display }: Descriptor,
  fromErc = false,
): Map<string, { format: FormatValue; fromErc: boolean }> {
  const from =
    includes && new URL(includes, file(path)).pathname.split("clear-signing/");
  const other = from ? from[from.length - 1] : undefined;
  const merged = other
    ? formatsWithOrigin(
        other,
        read<Descriptor>(other),
        fromErc || other.startsWith("ercs/"),
      )
    : new Map<string, { format: FormatValue; fromErc: boolean }>();
  for (const [key, format] of Object.entries(display?.formats ?? {})) {
    merged.set(key, { format, fromErc });
  }
  return merged;
}

const TEST_CHAIN_INFO: Record<
  number,
  {
    name: string;
    nativeCurrency: { name: string; symbol: string; decimals: number };
  }
> = {
  1: {
    name: "Ethereum Mainnet",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  },
  10: {
    name: "OP Mainnet",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  },
  369: {
    name: "PulseChain",
    nativeCurrency: { name: "Pulse", symbol: "PLS", decimals: 18 },
  },
  8453: {
    name: "Base",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  },
  11155111: {
    name: "Sepolia",
    nativeCurrency: { name: "Sepolia Ether", symbol: "ETH", decimals: 18 },
  },
};

function createTestProvider(examples: Examples): ExternalDataProvider {
  const { tokens = {}, nftCollectionNames = {} } = examples.dataProvider ?? {};
  const knownChainIds = Object.keys(chains).map(Number);
  return {
    resolveToken: async (id, address) => {
      const lower = address.toLowerCase();
      const entry = tokens[lower];
      if (!entry) return null;
      if (id in chains && !getToken(id, lower)) {
        // Reject addresses that belong to another Heartican chain or a non-ERC20 contract on `id`.
        const onThisChainAsContract = getContract(id, lower);
        const tokenOnOtherChain = knownChainIds.some(
          (other) => other !== id && getToken(other, lower),
        );
        if (onThisChainAsContract || tokenOnOtherChain) return null;
      }
      return entry;
    },
    resolveNftCollectionName: async (id, address) => {
      if (id in chains && !getContract(id, address)) return null;
      const name = nftCollectionNames[address.toLowerCase()];
      return name ? { name } : null;
    },
    resolveChainInfo: async (id) => TEST_CHAIN_INFO[id] ?? null,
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
  const formatEntries = [...formatsWithOrigin(path, descriptor).entries()];
  const formats = formatEntries.map(
    ([key, { format }]) => [key, format] as const,
  );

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
    expect(formatEntries).not.toHaveLength(0);
    // Verify 4-byte selector existence for ALL formats (including `ercs/`),
    // and exact parameter names for all non-`ercs/` formats (including `common-*.json` includes).
    for (const [key, { fromErc }] of formatEntries) {
      const ours = functionOf(key);
      const theirs = listed.flatMap((abi) =>
        abi.filter(
          (item): item is AbiFunction =>
            item.type === "function" &&
            toFunctionSelector(item) === toFunctionSelector(ours),
        ),
      );
      expect(theirs, key).not.toHaveLength(0);
      if (!fromErc) {
        for (const { inputs } of theirs)
          expect(namesIn(ours.inputs), key).toEqual(namesIn(inputs));
      }
    }
  });

  it("leaves nothing out", () => {
    const listed = deploymentsOf(descriptor)
      .filter(({ chainId }) => chainId in chains)
      .map(({ chainId, address }) => {
        const contract = getContract(chainId, address);
        if (!contract) throw new Error(`${address} isn't listed on ${chainId}`);
        return (abis as Record<string, Abi>)[`${contract.abi}Abi`] ?? [];
      });
    for (const [key, format] of formats) {
      const ours = functionOf(key);
      const used = pathsIn(format);
      const missing = namesIn(ours.inputs).filter(
        (name) =>
          !used.some((path) => path === name || path.startsWith(`${name}.`)),
      );
      expect(missing, key).toEqual([]);
      const payable = listed.some((abi) =>
        abi.some(
          (item): item is AbiFunction =>
            item.type === "function" &&
            toFunctionSelector(item) === toFunctionSelector(ours) &&
            item.stateMutability === "payable",
        ),
      );
      if (payable) {
        expect(used, `${key} is payable and must cover @.value`).toContain(
          "@.value",
        );
      }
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
    const provider = createTestProvider(examples);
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

describe("clear-signing invariants (M52, M97, G3-8)", () => {
  it("normalizes addresses before checking calldataIndex and initializes arbitrary chainIds in buildTrustedTokens (M52, M97)", () => {
    const checksummed = "0x2b591e99afE9f32eAA6214f7B7629768c40Eeb39" as Address;
    const otherToken = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Address;
    const built = buildTrustedTokens(
      [
        { chainId: 1, address: checksummed, type: "erc20" },
        { chainId: 8453 as ChainId, address: otherToken, type: "erc20" },
      ],
      {
        [`eip155:1:${checksummed.toLowerCase()}`]:
          "registry/hex/calldata-HEX.json",
      },
    );
    // Already described in calldataIndex -> must NOT be added to trustedTokens despite checksummed case.
    expect(built[1]).toBeUndefined();
    // 3rd chainId must be populated rather than discarded into `?? {}`.
    expect(built[8453]).toEqual({ [otherToken.toLowerCase()]: "erc20" });
  });

  it("maps every Chain slug exhaustively in CHAIN_NAMES (M97)", () => {
    for (const chain of Object.values(chains)) {
      expect(CHAIN_NAMES[chain.slug]).toBeTruthy();
    }
  });

  it("preserves object intents and guards inner rawCalldataFallback and non-UNKNOWN_ADDRESS warnings in toRendered (M97)", () => {
    const objectIntentModel: DisplayModel = {
      intent: { action: "Stake", protocol: "HEX" },
      fields: [],
    };
    expect(toRendered(objectIntentModel).intent).toBe(
      JSON.stringify({ action: "Stake", protocol: "HEX" }),
    );

    const makeEmbedded = (inside: DisplayModel): DisplayModel => ({
      intent: "Multicall",
      fields: [
        {
          label: "Step",
          value: "0xdeadbeef",
          fieldType: "bytes",
          format: "calldata",
          embeddedCalldata: {
            callee: "0x0000000000000000000000000000000000000001",
            display: inside,
          },
        },
      ],
    });

    // Inner rawCalldataFallback must fall back to raw hex even if warnings is empty.
    expect(
      toRendered(
        makeEmbedded({
          intent: "Raw",
          rawCalldataFallback: { selector: "0xdeadbeef", args: [] },
          fields: [],
        }),
      ).fields[0]?.value,
    ).toBe("0xdeadbeef");

    // Inner non-UNKNOWN_ADDRESS field warning (e.g. UNKNOWN_TOKEN) must fall back to raw hex.
    expect(
      toRendered(
        makeEmbedded({
          intent: "Swap",
          fields: [
            {
              label: "Amount",
              value: "100",
              fieldType: "uint",
              format: "tokenAmount",
              warning: { code: "UNKNOWN_TOKEN", message: "Unknown token" },
            },
          ],
        }),
      ).fields[0]?.value,
    ).toBe("0xdeadbeef");

    // Inner UNKNOWN_ADDRESS warning is allowed and still renders recursively.
    expect(
      toRendered(
        makeEmbedded({
          intent: "Send",
          fields: [
            {
              label: "To",
              value: "0x1234567890123456789012345678901234567890",
              fieldType: "address",
              format: "addressName",
              warning: { code: "UNKNOWN_ADDRESS", message: "No label" },
            },
          ],
        }),
      ).fields[0]?.value,
    ).toEqual({
      intent: "Send",
      fields: [
        { label: "To", value: "0x1234567890123456789012345678901234567890" },
      ],
    });
  });

  it("verifies inherited formats on all 4 Diamond Hands Clubs and scopes chainId in test provider (G3-8)", async () => {
    const dhcFiles = files.filter(({ path }) =>
      path.includes("calldata-DiamondHandsClub-"),
    );
    expect(dhcFiles).toHaveLength(4);
    for (const { path, descriptor } of dhcFiles) {
      const entries = [...formatsWithOrigin(path, descriptor).entries()];
      expect(entries).toHaveLength(5);
      expect(entries.every(([, { fromErc }]) => !fromErc)).toBe(true);
    }

    const wpls = "0xa1077a294dde1b09bb078844df40758a5d0f9a27";
    const provider = createTestProvider({
      dataProvider: {
        tokens: {
          [wpls]: { symbol: "WPLS", decimals: 18, name: "Wrapped Pulse" },
        },
        nftCollectionNames: {
          "0x8bd3d1472a656e312e94fb1bbdd599b8c51d18e3": "HEX Stake Instance",
        },
      },
      tests: [],
    });
    // WPLS is a token on PulseChain (369), NOT on Ethereum (1).
    expect(await provider.resolveToken?.(369, wpls)).not.toBeNull();
    expect(await provider.resolveToken?.(1, wpls)).toBeNull();
    // Chain info returns accurate non-1/369 chain names and null for unknown chains.
    expect((await provider.resolveChainInfo?.(10))?.name).toBe("OP Mainnet");
    expect((await provider.resolveChainInfo?.(8453))?.name).toBe("Base");
    expect((await provider.resolveChainInfo?.(11155111))?.name).toBe("Sepolia");
    expect(await provider.resolveChainInfo?.(999999)).toBeNull();
  });
});
