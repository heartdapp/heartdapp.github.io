import { type Hex, keccak256, toRlp } from "viem";
import { describe, expect, test } from "vitest";

import { type AuditReport, auditChain } from "../../audit/audit.js";
import type { AuditedChain } from "../../audit/chains.js";
import type { AuditOptions } from "../../audit/endpoint.js";
import { type Header, headerHash, verifyAccount } from "../../audit/proof.js";
import proofs from "./mainnet-proofs.json" with { type: "json" };

// ---- a one-account chain whose headers and proofs verify

const WRAPPED: Hex = "0x00000000000000000000000000000000000000ff";
const CODE: Hex = "0x6001";
const BALANCE = 1_000n;
const ZERO32: Hex = `0x${"00".repeat(32)}`;
const hex = (value: number | bigint): Hex => `0x${value.toString(16)}`;

/** The only leaf of a state trie, holding WRAPPED with `balance`. */
function leaf(balance: bigint): Hex {
  const digits = balance.toString(16);
  const account = toRlp([
    "0x01",
    `0x${digits.padStart(digits.length + (digits.length % 2), "0")}`,
    ZERO32,
    keccak256(CODE),
  ]);
  return toRlp([`0x20${keccak256(WRAPPED).slice(2)}`, account]);
}

const TX: Hex = `0x${"aa".repeat(32)}`;
const NOW = Math.floor(Date.now() / 1000);

function makeBlock(number: number, extra: Header = {}): Header {
  const header: Header = {
    parentHash: ZERO32,
    stateRoot: keccak256(leaf(BALANCE)),
    number: hex(number),
    timestamp: hex(NOW),
    ...extra,
  };
  return { ...header, hash: headerHash(header), transactions: [TX] };
}

const CHECKPOINT = 10;
const FINALIZED = 100;
const LATEST = 150;
const LOG = {
  address: WRAPPED,
  topics: [ZERO32],
  data: "0x01",
  logIndex: "0x0",
};
const RECEIPT = {
  status: "0x1",
  transactionHash: TX,
  from: WRAPPED,
  logs: [LOG],
};

type Answers = Record<string, (params: readonly unknown[]) => unknown>;

const honest: Answers = {
  eth_chainId: () => "0x171",
  eth_getBlockByNumber: ([tag]) =>
    makeBlock(
      tag === "latest" ? LATEST : tag === "finalized" ? FINALIZED : Number(tag),
    ),
  eth_gasPrice: () => hex(100_000_000_000n),
  eth_maxPriorityFeePerGas: () => "0x1",
  eth_accounts: () => [],
  eth_getProof: () => ({ accountProof: [leaf(BALANCE)] }),
  eth_getBalance: () => hex(BALANCE),
  eth_call: () => `0x${BALANCE.toString(16).padStart(64, "0")}`,
  eth_getCode: () => CODE,
  eth_getLogs: () => [LOG],
  eth_getTransactionReceipt: () => RECEIPT,
};

const HOSTS = ["a.example", "b.example", "liar.example"] as const;
const LIAR = "https://liar.example";
const chain: AuditedChain = {
  name: "Testchain",
  chainId: 369,
  registry: HOSTS.map((host) => ({ url: `https://${host}` })),
  checkpoint: {
    number: CHECKPOINT,
    hash: String(makeBlock(CHECKPOINT).hash) as Hex,
  },
  wrapped: { address: WRAPPED, codeHash: keccak256(CODE) },
};

type Overrides = Partial<Record<string, Answers | (() => Response)>>;

/** Audit the chain with some hosts answering differently. */
async function audit(
  overrides: Overrides = {},
  options: Partial<AuditOptions> = {},
  audited: AuditedChain = chain,
): Promise<{ report: AuditReport; calls: string[] }> {
  const calls: string[] = [];
  const report = await auditChain(audited, {
    blocklist: new Set(["evil.example"]),
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    retryDelay: 0,
    fetchFn: async (input, init) => {
      // A followed redirect would hide the new host, so every request must opt out.
      expect(init?.redirect).toBe("manual");
      const { host } = new URL(String(input));
      const { id, method, params } = JSON.parse(String(init?.body));
      calls.push(`${host} ${method}`);
      const override = overrides[host];
      if (typeof override === "function") return override();
      const answer = { ...honest, ...override }[method];
      const value = answer?.(params);
      if (value instanceof Response) return value;
      return Response.json(
        value === undefined
          ? { jsonrpc: "2.0", id, error: { code: -32601, message: "no" } }
          : { jsonrpc: "2.0", id, result: value },
      );
    },
    ...options,
  });
  return { report, calls };
}

const of = (report: AuditReport, url: string) => {
  const entry = report.endpoints.find((item) => item.url === url);
  if (!entry) throw new Error(`${url} is missing from the report`);
  return entry;
};

/** The liar is caught for `reason` and nobody else is blamed. */
function expectCaught(report: AuditReport, reason: RegExp): void {
  expect(of(report, LIAR).malicious.join("\n")).toMatch(reason);
  for (const { url, malicious } of report.endpoints)
    if (url !== LIAR) expect(malicious).toEqual([]);
}

const failure =
  (body: unknown, status = 200) =>
  () =>
    Response.json(body, { status });
const errorSaying = (message: string) =>
  failure({ jsonrpc: "2.0", id: 1, error: { code: -32000, message } });

describe("proofs from the real chains", () => {
  test.for(["ethereum", "pulsechain"] as const)("%s", (name) => {
    const { header, address, accountProof, balance, codeHash } = proofs[name];
    const root = header.stateRoot as Hex;
    const proof = accountProof as Hex[];
    expect(headerHash(header)).toBe(header.hash);
    expect(headerHash({ ...header, gasUsed: "0x1" })).not.toBe(header.hash);
    expect(verifyAccount(root, address as Hex, proof)).toEqual({
      balance: BigInt(balance),
      codeHash,
    });

    // Every node is load-bearing, and the proof is for this account only.
    for (const index of proof.keys()) {
      const forged = proof.map((node, i): Hex => {
        if (i !== index) return node;
        const flipped = node.endsWith("0") ? "1" : "0";
        return `${node.slice(0, -1)}${flipped}` as Hex;
      });
      expect(() => verifyAccount(root, address as Hex, forged)).toThrow();
    }
    expect(() =>
      verifyAccount(root, address as Hex, proof.slice(0, -1)),
    ).toThrow("ends early");
    expect(() => verifyAccount(root, WRAPPED, proof)).toThrow();
  });
});

test("a valid proof for another account is rejected", () => {
  const root = keccak256(leaf(BALANCE));
  expect(verifyAccount(root, WRAPPED, [leaf(BALANCE)]).balance).toBe(BALANCE);
  expect(() => verifyAccount(root, ZERO32, [leaf(BALANCE)])).toThrow(
    "different account",
  );
});

describe("honest and unavailable endpoints", () => {
  test("honest endpoints pass", async () => {
    const { report } = await audit();
    expect(report.problems).toEqual([]);
    for (const endpoint of report.endpoints)
      expect(endpoint).toMatchObject({ malicious: [], audited: true });
  });

  test.for([
    ["an outage", failure({ error: "down" }, 503)],
    [
      "a rate limit",
      failure({ error: { code: -32005, message: "slow" } }, 429),
    ],
    [
      "a bot-check page",
      () => new Response("<script>x</script>", { status: 403 }),
    ],
    [
      "a dropped connection",
      () => {
        throw new Error("ECONNRESET");
      },
    ],
  ] as const)(
    "%s is not malicious, but is not reported as audited",
    async ([, down]) => {
      const { report } = await audit({ "liar.example": down });
      expect(report.problems).toEqual([]);
      expect(of(report, LIAR)).toMatchObject({ malicious: [], audited: false });
      expect(of(report, LIAR).unanswered.length).toBeGreaterThan(0);
    },
  );

  test("a brief outage is retried", async () => {
    let failures = 2;
    const { report } = await audit({
      "liar.example": {
        eth_chainId: () =>
          failures-- > 0 ? new Response("down", { status: 502 }) : "0x171",
      },
    });
    expect(of(report, LIAR)).toMatchObject({ malicious: [], unanswered: [] });
  });

  test("methods the registry excludes are never called", async () => {
    const { calls } = await audit(
      {},
      {},
      {
        ...chain,
        registry: [
          ...chain.registry.slice(0, 2),
          { url: LIAR, unsupportedMethods: ["eth_getLogs"] },
        ],
      },
    );
    expect(calls).toContain("a.example eth_getLogs");
    expect(calls).not.toContain("liar.example eth_getLogs");
  });

  test("the audit fails when too few endpoints answer to compare", async () => {
    const down = failure({}, 503);
    const { report } = await audit({ "a.example": down, "b.example": down });
    expect(report.problems.join()).toMatch(/fewer than two endpoints agree/);
    const { report: none } = await audit({
      "a.example": down,
      "b.example": down,
      "liar.example": down,
    });
    expect(none.problems.join()).toMatch(/no endpoint returned a finalized/);
  });

  test("a header format change is reported as such, without blaming endpoints", async () => {
    const forked: Answers = {
      eth_getBlockByNumber: ([tag]) =>
        Number(tag) === CHECKPOINT
          ? makeBlock(CHECKPOINT)
          : { ...makeBlock(FINALIZED), hash: `0x${"77".repeat(32)}` },
    };
    const { report } = await audit(
      Object.fromEntries(HOSTS.map((host) => [host, forked])),
    );
    expect(report.problems.join()).toMatch(/hard fork/);
    for (const { malicious } of report.endpoints) expect(malicious).toEqual([]);
  });
});

describe("false chain data", () => {
  const blocksWith = (
    change: (tag: unknown) => Header | undefined,
  ): Answers => ({
    eth_getBlockByNumber: (params) =>
      change(params[0]) ?? honest.eth_getBlockByNumber?.(params),
  });
  const attacks: readonly [string, Answers, RegExp][] = [
    ["another chain", { eth_chainId: () => "0x1" }, /serves chain 1 instead/],
    [
      "rewritten history",
      blocksWith((tag) =>
        tag === hex(CHECKPOINT)
          ? makeBlock(CHECKPOINT, { extraData: "0x66" })
          : undefined,
      ),
      /false history/,
    ],
    [
      "a block altered after hashing",
      blocksWith((tag) =>
        tag === hex(FINALIZED)
          ? { ...makeBlock(FINALIZED), stateRoot: ZERO32 }
          : undefined,
      ),
      /tampered block 100/,
    ],
    [
      "a self-consistent fake block",
      blocksWith((tag) =>
        tag === hex(FINALIZED)
          ? makeBlock(FINALIZED, { extraData: "0x66" })
          : undefined,
      ),
      /false block 100/,
    ],
    [
      "an invented transaction",
      blocksWith((tag) =>
        tag === hex(FINALIZED)
          ? { ...makeBlock(FINALIZED), transactions: [TX, ZERO32] }
          : undefined,
      ),
      /false transaction list/,
    ],
    [
      "a far-future head",
      blocksWith((tag) =>
        tag === "latest" ? makeBlock(LATEST + 11) : undefined,
      ),
      /11 blocks ahead/,
    ],
    [
      "a head dated in the future",
      blocksWith((tag) =>
        tag === "latest"
          ? makeBlock(LATEST, { timestamp: hex(NOW + 3_600) })
          : undefined,
      ),
      /dated in the future/,
    ],
    [
      "a balance",
      { eth_getBalance: () => "0x1" },
      /false account balance.*proven/,
    ],
    [
      "a contract result",
      { eth_call: () => "0x1" },
      /false contract call result/,
    ],
    [
      "swapped contract code",
      { eth_getCode: () => "0x6002" },
      /false contract code/,
    ],
    [
      "missing contract code",
      { eth_getCode: () => "0x" },
      /false contract code/,
    ],
    [
      "a forged proof",
      { eth_getProof: () => ({ accountProof: [leaf(5n)] }) },
      /forged state proof/,
    ],
    ["hidden logs", { eth_getLogs: () => [] }, /false event logs/],
    [
      "altered logs",
      { eth_getLogs: () => [{ ...LOG, data: "0x02" }] },
      /false event logs/,
    ],
    [
      "a failed payment shown as successful",
      { eth_getTransactionReceipt: () => ({ ...RECEIPT, status: "0x0" }) },
      /false transaction receipt/,
    ],
    [
      "an inflated gas price",
      { eth_gasPrice: () => hex(2_000_000_000_000n) },
      /inflated gas price/,
    ],
    [
      "an inflated priority fee",
      { eth_maxPriorityFeePerGas: () => hex(2_000_000_000_000n) },
      /inflated priority fee/,
    ],
    [
      "accepting an invalid transaction",
      { eth_sendRawTransaction: () => TX },
      /accepted an invalid transaction/,
    ],
    ["its own accounts", { eth_accounts: () => [WRAPPED] }, /offers accounts/],
    [
      "a malformed number",
      { eth_getBalance: () => "1000" },
      /malformed number/,
    ],
    [
      "a malformed block",
      { eth_getBlockByNumber: () => "0x1" },
      /malformed block/,
    ],
  ];

  test.for(attacks)("%s is caught", async ([, answers, reason]) => {
    const { report } = await audit({ "liar.example": answers });
    expectCaught(report, reason);
    expect(report.problems).toEqual([]);
  });

  test("a proof exposes a false balance even when most endpoints repeat it", async () => {
    const lie: Answers = {
      eth_getBalance: () => "0x1",
      eth_getProof: () => undefined,
    };
    const { report } = await audit({ "b.example": lie, "liar.example": lie });
    expect(of(report, "https://a.example").malicious).toEqual([]);
    for (const url of ["https://b.example", LIAR])
      expect(of(report, url).malicious.join()).toMatch(/false account balance/);
  });

  test("an unprovable disagreement with no majority fails the audit", async () => {
    const { report } = await audit({
      "b.example": { eth_getLogs: () => undefined },
      "liar.example": { eth_getLogs: () => [] },
    });
    expect(report.problems.join()).toMatch(/disagree about event logs/);
  });
});

describe("malicious addresses and responses", () => {
  const redirect = (location: string) => () =>
    new Response(null, { status: 307, headers: { location } });

  test("a redirect to another host is caught and never followed", async () => {
    const { report, calls } = await audit({
      "liar.example": redirect("https://rpc.evil.example/drain"),
    });
    expectCaught(report, /redirects requests to https:\/\/rpc\.evil\.example/);
    expect(of(report, LIAR).malicious.join()).toMatch(/phishing blocklist/);
    expect(calls.some((call) => call.startsWith("rpc.evil"))).toBe(false);
  });

  test.for([
    ["http://liar.example", /not https/],
    ["https://user:pass@liar.example", /credentials/],
    ["https://93.184.216.34", /bare IP/],
    ["https://xn--plsechain-0hf.example", /look-alike/],
    ["https://rpc.evil.example", /phishing blocklist: evil\.example/],
  ] as const)(
    "%s is rejected without being contacted",
    async ([url, reason]) => {
      const { report, calls } = await audit(
        {},
        {},
        {
          ...chain,
          registry: [...chain.registry.slice(0, 2), { url }],
        },
      );
      expect(of(report, url).malicious.join()).toMatch(reason);
      expect(calls.every((call) => /^[ab]\.example /.test(call))).toBe(true);
    },
  );

  test.for([
    ["127.0.0.1", 4],
    ["169.254.169.254", 4],
    ["10.1.2.3", 4],
    ["::1", 6],
    ["fd00::1", 6],
  ] as const)(
    "a hostname that resolves to %s is rejected",
    async ([address, family]) => {
      const { report, calls } = await audit(
        {},
        {
          lookup: async (host) => [
            host === "liar.example"
              ? { address, family }
              : { address: "93.184.216.34", family: 4 },
          ],
        },
      );
      expectCaught(report, /private address/);
      expect(calls.some((call) => call.startsWith("liar"))).toBe(false);
    },
  );

  test.for([
    [
      "a phishing link",
      errorSaying("Upgrade at https://www.evil.example/now"),
      /phishing/,
    ],
    ["a script", errorSaying("<script>steal()</script>"), /script/],
    ["terminal control codes", errorSaying("\u001b[2Jok"), /terminal control/],
    [
      "a prototype override",
      () => new Response('{"id":1,"error":{"__proto__":{"admin":true}}}'),
      /prototypes/,
    ],
    [
      "an answer to another request",
      failure({ jsonrpc: "2.0", id: 9_999, result: "0x171" }),
      /another request/,
    ],
  ] as const)("%s is caught", async ([, response, reason]) => {
    const { report } = await audit({ "liar.example": response });
    expectCaught(report, reason);
  });

  test("an ordinary link in an error message is fine", async () => {
    const { report } = await audit({
      "liar.example": errorSaying(
        "Get a key at https://honest.example/pricing",
      ),
    });
    expect(of(report, LIAR).malicious).toEqual([]);
  });
});
