import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type DisplayField,
  type DisplayFieldGroup,
  type DisplayModel,
  type ExternalDataProvider,
  format,
  type RegistryIndex,
  type TrustedTokens,
} from "@ethereum-sourcify/clear-signing";
import { createFilesystemResolver } from "@ethereum-sourcify/clear-signing/filesystem";
import {
  type Chain,
  type ChainId,
  type Contract,
  chains,
  contracts,
  getContract,
  getToken,
} from "@heartdapp/contracts";

/*
 * Shows a transaction the way a wallet would with the files in registry/, using the Ethereum registry's own
 * library. Only tests use this: a wallet takes the files from the registry, not from the site.
 */

const root = fileURLToPath(new URL("..", import.meta.url));

/** Exhaustive display names for every chain slug in `@heartdapp/contracts`. */
export const CHAIN_NAMES: Record<Chain["slug"], string> = {
  ethereum: "Ethereum",
  pulsechain: "PulseChain",
};

/** What an ERC-7730 file says, as far as it is used here. */
export interface Descriptor {
  $schema: string;
  includes?: string;
  context: {
    contract?: { deployments?: { chainId: ChainId; address: string }[] };
  };
  metadata?: { owner?: string };
  display?: {
    formats?: Record<string, { intent: string | Record<string, string> }>;
  };
}

/** Every file that describes contracts, by its path. */
export const descriptors = new Map(
  globSync("registry/*/calldata-*.json", { cwd: root })
    .sort()
    .map((path): [string, Descriptor] => [
      path,
      JSON.parse(readFileSync(`${root}/${path}`, "utf8")),
    ]),
);

const calldataIndex: RegistryIndex["calldataIndex"] = {};
for (const [path, { context }] of descriptors)
  for (const { chainId, address } of context.contract?.deployments ?? []) {
    const key = `eip155:${chainId}:${address.toLowerCase()}`;
    if (calldataIndex[key]) throw new Error(`${key} has two files`);
    calldataIndex[key] = path;
  }

/** Wallets know how to show a plain token by themselves, so the registry doesn't take files for those. */
export function buildTrustedTokens(
  listContracts: readonly Pick<Contract, "chainId" | "address" | "type">[],
  index: RegistryIndex["calldataIndex"],
): TrustedTokens {
  const result: TrustedTokens = {};
  for (const { chainId, address, type } of listContracts) {
    const lowerAddress = address.toLowerCase();
    if (type === "erc20" && !index[`eip155:${chainId}:${lowerAddress}`]) {
      const perChain = result[chainId] ?? {};
      perChain[lowerAddress] = type;
      result[chainId] = perChain;
    }
  }
  return result;
}

const trustedTokens = buildTrustedTokens(contracts, calldataIndex);

const resolver = createFilesystemResolver({
  index: { calldataIndex, typedDataIndex: {} },
  descriptorDirectory: root,
});

/** What a wallet looks up by itself. */
const known: ExternalDataProvider = {
  resolveToken: async (chainId, address) =>
    getToken(chainId as ChainId, address) ?? null,
  resolveNftCollectionName: async (chainId, address) => {
    const name = getContract(chainId as ChainId, address)?.name;
    return name ? { name } : null;
  },
  resolveChainInfo: async (chainId) => {
    const chain = Object.hasOwn(chains, chainId)
      ? chains[chainId as ChainId]
      : undefined;
    return chain
      ? {
          name: CHAIN_NAMES[chain.slug],
          nativeCurrency: chain.nativeCurrency,
        }
      : null;
  },
};

export interface Call {
  chainId: number;
  from?: string;
  to: string;
  data?: string;
  value?: bigint;
}

/** What a wallet shows for a call, line by line. A call inside another is indented. */
export interface Shown {
  lines: string[];
  /** Whatever a wallet couldn't show, or would warn about. Empty for a call that can be signed clearly. */
  problems: string[];
}

function read(display: DisplayModel, indent = ""): Shown {
  const intent =
    typeof display.intent === "string"
      ? display.intent
      : JSON.stringify(display.intent ?? "Unknown");
  const lines = [`${indent}${intent}`];
  const problems = (display.warnings ?? []).map(
    ({ code, message }) => `${code}: ${message}`,
  );
  if (display.rawCalldataFallback && !problems.length)
    problems.push("Only the raw data can be shown");
  const add = (field: DisplayField | DisplayFieldGroup) => {
    const { warning } = field;
    // A name is a bonus. Without one, the address is shown in full.
    if (warning && warning.code !== "UNKNOWN_ADDRESS")
      problems.push(`${field.label}: ${warning.code}: ${warning.message}`);
    if ("fields" in field) for (const one of field.fields) add(one);
    else if (field.embeddedCalldata) {
      const inside = read(field.embeddedCalldata.display, `${indent}    `);
      lines.push(`${indent}  ${field.label}:`, ...inside.lines);
      problems.push(...inside.problems);
    } else lines.push(`${indent}  ${field.label}: ${field.value}`);
  };
  for (const field of display.fields ?? []) add(field);
  return { lines, problems };
}

/** What the registry's test files expect to be shown. */
export interface Rendered {
  intent: string;
  interpolatedIntent?: string;
  owner?: string;
  fields: { label: string; value: string | Rendered }[];
}

function formatIntent(intent: DisplayModel["intent"]): string {
  if (typeof intent === "string") return intent;
  if (intent !== undefined && typeof intent === "object" && intent !== null) {
    return JSON.stringify(intent);
  }
  return "";
}

function hasBlockingFieldWarning(
  field: DisplayField | DisplayFieldGroup,
): boolean {
  if (field.warning && field.warning.code !== "UNKNOWN_ADDRESS") return true;
  if ("fields" in field) return field.fields.some(hasBlockingFieldWarning);
  return false;
}

function canRenderEmbedded(display: DisplayModel): boolean {
  if (display.warnings?.length) return false;
  if (display.rawCalldataFallback) return false;
  return !(display.fields ?? []).some(hasBlockingFieldWarning);
}

/** Puts what is shown the way the registry's test files have it. */
export function toRendered(display: DisplayModel): Rendered {
  const { intent, interpolatedIntent, metadata, fields = [] } = display;
  const flat = (field: DisplayField | DisplayFieldGroup): DisplayField[] =>
    "fields" in field ? field.fields.flatMap(flat) : [field];
  return {
    intent: formatIntent(intent),
    ...(interpolatedIntent !== undefined && { interpolatedIntent }),
    ...(metadata?.owner !== undefined && { owner: metadata.owner }),
    fields: fields.flatMap(flat).map(({ label, value, embeddedCalldata }) => {
      const inside = embeddedCalldata?.display;
      return {
        label,
        value: inside && canRenderEmbedded(inside) ? toRendered(inside) : value,
      };
    }),
  };
}

export const render = (
  { data = "0x", ...call }: Call,
  externalDataProvider: ExternalDataProvider = known,
): Promise<DisplayModel> =>
  format(
    { ...call, data },
    {
      externalDataProvider,
      descriptorResolverOptions: { type: "custom", resolver, trustedTokens },
    },
  );

/** Shows a call. ETH and PLS by themselves need no file: a wallet shows who gets how much. */
export async function show(call: Call): Promise<Shown> {
  if (!call.data || call.data === "0x")
    return { lines: ["Send", `  To: ${call.to}`], problems: [] };
  const shown = read(await render(call));
  return {
    ...shown,
    problems: shown.problems.map(
      (problem) =>
        `${call.chainId} ${call.to} ${call.data?.slice(0, 10)} ${problem}`,
    ),
  };
}
