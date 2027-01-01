import { type Hex, keccak256, toRlp } from "viem";
import { describe, expect, test, vi } from "vitest";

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

const ZERO20: Hex = `0x${"00".repeat(20)}`;
const ZERO8: Hex = `0x${"00".repeat(8)}`;
const ZERO256: Hex = `0x${"00".repeat(256)}`;
const TX: Hex = `0x${"aa".repeat(32)}`;
const NOW = Math.floor(Date.now() / 1000);

function makeBlock(number: number, extra: Header = {}): Header {
  const header: Header = {
    parentHash: ZERO32,
    sha3Uncles: ZERO32,
    miner: ZERO20,
    stateRoot: keccak256(leaf(BALANCE)),
    transactionsRoot: ZERO32,
    receiptsRoot: ZERO32,
    logsBloom: ZERO256,
    difficulty: "0x0",
    number: hex(number),
    gasLimit: "0x1c9c380",
    gasUsed: "0x5208",
    timestamp: hex(NOW),
    extraData: "0x",
    mixHash: ZERO32,
    nonce: ZERO8,
    baseFeePerGas: "0x7",
    withdrawalsRoot: ZERO32,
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
  eth_getProof: () => ({
    accountProof: [leaf(BALANCE)],
    balance: hex(BALANCE),
    codeHash: keccak256(CODE),
  }),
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
    [
      "a bare phishing link followed by comma",
      errorSaying("Upgrade at https://evil.example, or retry"),
      /phishing/,
    ],
    [
      "a bare phishing link inside brackets",
      errorSaying("See [https://evil.example] now"),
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

describe("audit invariant regressions (M84-M89)", () => {
  test("M84: headerHash rejects Shanghai RLP field-shifting, gaps, invalid fork lengths, and wrong block number", async () => {
    const real = proofs.pulsechain.header;
    // Construct the exact Shanghai RLP field-shifted spoof omitting stateRoot, baseFeePerGas, excessBlobGas, requestsHash.
    const shifted: Header = {
      parentHash: real.parentHash,
      sha3Uncles: real.sha3Uncles,
      miner: real.miner,
      transactionsRoot: real.stateRoot,
      receiptsRoot: real.transactionsRoot,
      logsBloom: real.receiptsRoot,
      difficulty: real.logsBloom,
      number: real.difficulty,
      gasLimit: real.number,
      gasUsed: real.gasLimit,
      timestamp: real.gasUsed,
      extraData: `0x${BigInt(real.timestamp).toString(16).padStart(8, "0")}`,
      mixHash: real.extraData,
      nonce: real.mixHash,
      withdrawalsRoot: real.nonce,
      blobGasUsed: real.baseFeePerGas,
      parentBeaconBlockRoot: real.withdrawalsRoot,
      hash: real.hash,
      transactions: [TX],
    };
    expect(() => headerHash(shifted)).toThrow(/omits stateRoot/);
    expect(() =>
      headerHash({
        ...makeBlock(FINALIZED),
        blobGasUsed: "0x0",
      }),
    ).toThrow(/unsupported header field count: 18/);

    // Even at index 0 in the registry, a spoofed/gapped block is flagged and never poisons canonical.stateRoot.
    const reorderedChain: AuditedChain = {
      ...chain,
      registry: [
        { url: LIAR },
        { url: "https://a.example" },
        { url: "https://b.example" },
      ],
    };
    const gappedBlock = { ...makeBlock(FINALIZED) };
    delete (gappedBlock as Record<string, unknown>).stateRoot;
    const { report } = await audit(
      {
        "liar.example": {
          eth_getBlockByNumber: ([tag]) =>
            tag === hex(FINALIZED)
              ? gappedBlock
              : honest.eth_getBlockByNumber?.([tag]),
        },
      },
      {},
      reorderedChain,
    );
    expect(report.problems).toEqual([]);
    expectCaught(report, /tampered block 100/);

    // Returning an intact block for the wrong block number (FINALIZED - 1) is caught.
    const { report: wrongNum } = await audit({
      "liar.example": {
        eth_getBlockByNumber: ([tag]) =>
          tag === hex(FINALIZED)
            ? makeBlock(FINALIZED - 1)
            : honest.eth_getBlockByNumber?.([tag]),
      },
    });
    expect(wrongNum.problems).toEqual([]);
    expectCaught(wrongNum, /tampered block 100/);
  });

  test("M85: requires verified eth_getProof, retries transient proof failure, checks codeHash and proof envelope consistency", async () => {
    // 1) All endpoints fail eth_getProof -> fails problems, NEVER falls back to unproven majority to frame honest minority.
    const noProof: Answers = { eth_getProof: () => undefined };
    const lyingMajority: Answers = {
      eth_getProof: () => undefined,
      eth_getBalance: () => "0x1",
      eth_call: () => "0x1",
    };
    const { report: unproven } = await audit({
      "a.example": noProof,
      "b.example": lyingMajority,
      "liar.example": lyingMajority,
    });
    expect(unproven.problems.join("\n")).toMatch(
      /no endpoint provided a valid state proof/,
    );
    expect(of(unproven, "https://a.example").malicious).toEqual([]);
    expect(of(unproven, "https://a.example").unanswered.join("\n")).toMatch(
      /eth_getProof/,
    );

    // 2) Transient 502 on eth_getProof is retried via call().
    let proofFailures = 1;
    const { report: retried } = await audit({
      "liar.example": {
        eth_getProof: (params) =>
          proofFailures-- > 0
            ? new Response("down", { status: 502 })
            : honest.eth_getProof?.(params),
      },
    });
    expect(retried.problems).toEqual([]);
    expect(of(retried, LIAR)).toMatchObject({ malicious: [], unanswered: [] });

    // 3) Valid accountProof paired with lied proof.balance or lied proof.codeHash or malformed proof is flagged.
    const { report: badBal } = await audit({
      "liar.example": {
        eth_getProof: () => ({
          accountProof: [leaf(BALANCE)],
          balance: "0x1",
          codeHash: keccak256(CODE),
        }),
      },
    });
    expectCaught(badBal, /eth_getProof balance disagrees/);

    const { report: badCode } = await audit({
      "liar.example": {
        eth_getProof: () => ({
          accountProof: [leaf(BALANCE)],
          balance: hex(BALANCE),
          codeHash: ZERO32,
        }),
      },
    });
    expectCaught(badCode, /eth_getProof codeHash disagrees/);

    const { report: malformedProof } = await audit({
      "liar.example": {
        eth_getProof: () => ({ accountProof: "not-an-array" }),
      },
    });
    expectCaught(malformedProof, /malformed proof/);

    // 4) Verified MPT account whose codeHash != chain.wrapped.codeHash is caught.
    const wrongCodeLeaf = (() => {
      const digits = BALANCE.toString(16);
      const account = toRlp([
        "0x01",
        `0x${digits.padStart(digits.length + (digits.length % 2), "0")}`,
        ZERO32,
        ZERO32,
      ]);
      return toRlp([`0x20${keccak256(WRAPPED).slice(2)}`, account]);
    })();
    const wrongRootBlock = makeBlock(FINALIZED, {
      stateRoot: keccak256(wrongCodeLeaf),
    });
    const wrongCodeAnswers: Answers = {
      eth_getBlockByNumber: ([tag]) =>
        tag === hex(FINALIZED)
          ? wrongRootBlock
          : honest.eth_getBlockByNumber?.([tag]),
      eth_getProof: () => ({
        accountProof: [wrongCodeLeaf],
        balance: hex(BALANCE),
        codeHash: ZERO32,
      }),
    };
    const { report: badProvenCode } = await audit({
      "a.example": wrongCodeAnswers,
      "b.example": wrongCodeAnswers,
      "liar.example": wrongCodeAnswers,
    });
    expect(badProvenCode.problems.join("\n")).toMatch(
      /no endpoint provided a valid state proof/,
    );
    expect(of(badProvenCode, "https://a.example").malicious.join("\n")).toMatch(
      /proven codeHash/,
    );
  });

  test("M86: verifyAccount rejects trailing nodes & malformed MPT nodes; uppercase hex passes audit", async () => {
    const validLeaf = leaf(BALANCE);
    const root = keccak256(validLeaf);
    expect(() =>
      verifyAccount(root, WRAPPED, [validLeaf, "0xdeadbeef"]),
    ).toThrow(/trailing/);

    // Malformed 3-item node matching root hash
    const threeItemNode = toRlp(["0x01", "0x02", "0x03"]);
    expect(() =>
      verifyAccount(keccak256(threeItemNode), WRAPPED, [threeItemNode]),
    ).toThrow(/invalid number of items/);

    // Invalid HP flag (0x40 -> flag 4)
    const badFlagNode = toRlp([`0x40${keccak256(WRAPPED).slice(2)}`, "0x01"]);
    expect(() =>
      verifyAccount(keccak256(badFlagNode), WRAPPED, [badFlagNode]),
    ).toThrow(/hex-prefix flag/);

    // Non-zero even padding nibble (0x21...)
    const badPadNode = toRlp([`0x21${keccak256(WRAPPED).slice(2)}`, "0x01"]);
    expect(() =>
      verifyAccount(keccak256(badPadNode), WRAPPED, [badPadNode]),
    ).toThrow(/padding nibble/);

    // Malformed account RLP (only 2 items instead of 4)
    const badAccountNode = toRlp([
      `0x20${keccak256(WRAPPED).slice(2)}`,
      toRlp(["0x01", "0x02"]),
    ]);
    expect(() =>
      verifyAccount(keccak256(badAccountNode), WRAPPED, [badAccountNode]),
    ).toThrow(/malformed/);

    // Honest RPC returning uppercase hex passes cleanly without false positives.
    const upperHex = (v: unknown): unknown =>
      typeof v === "string" && v.startsWith("0x")
        ? `0x${v.slice(2).toUpperCase()}`
        : v;
    const upperBlock = (b: Header): Header =>
      Object.fromEntries(
        Object.entries(b).map(([k, v]) => [
          k,
          Array.isArray(v) ? v.map(upperHex) : upperHex(v),
        ]),
      );
    const { report } = await audit({
      "liar.example": {
        eth_getBlockByNumber: (params) =>
          upperBlock(honest.eth_getBlockByNumber?.(params) as Header),
        eth_getProof: () => ({
          accountProof: [upperHex(leaf(BALANCE))],
          balance: upperHex(hex(BALANCE)),
          codeHash: upperHex(keccak256(CODE)),
        }),
        eth_getCode: () => upperHex(CODE),
      },
    });
    expect(report.problems).toEqual([]);
    expect(of(report, LIAR).malicious).toEqual([]);
  });

  test("M87: catches result: null stealth bypass, 1-vote compare, and 2-endpoint median([0n, real]) attacks", async () => {
    // 1) result: null stealth bypass
    const { report: nullBypass } = await audit({
      "liar.example": {
        eth_chainId: () => null,
        eth_getBlockByNumber: ([tag]) =>
          tag === hex(FINALIZED) ? makeBlock(FINALIZED) : null,
        eth_gasPrice: () => null,
        eth_maxPriorityFeePerGas: () => null,
        eth_getProof: () => null,
        eth_getBalance: () => null,
        eth_call: () => null,
        eth_getCode: () => null,
        eth_getLogs: () => null,
        eth_getTransactionReceipt: () => null,
      },
    });
    expectCaught(nullBypass, /returned null/);
    expect(of(nullBypass, LIAR).unanswered.join("\n")).toMatch(
      /eth_getBlockByNumber: returned null/,
    );

    // 2) 1-vote silent pass on eth_getLogs now fails problems
    const { report: oneVote } = await audit({
      "a.example": { eth_getLogs: () => undefined },
      "b.example": { eth_getLogs: () => undefined },
      "liar.example": { eth_getLogs: () => [] },
    });
    expect(oneVote.problems.join("\n")).toMatch(
      /fewer than two endpoints answered event logs/,
    );

    // 3) 2-endpoint median([0n, real]) attack does not pin genesis or frame honest RPC
    const { report: twoEndpoint } = await audit({
      "b.example": failure({}, 503),
      "liar.example": {
        eth_getBlockByNumber: ([tag]) =>
          tag === "finalized" || tag === "latest"
            ? makeBlock(0)
            : honest.eth_getBlockByNumber?.([tag]),
        eth_gasPrice: () => "0x0",
      },
    });
    expect(of(twoEndpoint, "https://a.example").malicious).toEqual([]);
    expect(of(twoEndpoint, LIAR).malicious.join("\n")).toMatch(
      /at or before the checkpoint/,
    );
  });

  test("M88: malformed RPC block/header never crashes auditChain and per-endpoint fetchedAt catches future timestamps", async () => {
    for (const badBlock of [
      { ...makeBlock(FINALIZED), number: "0x" },
      { ...makeBlock(FINALIZED), timestamp: "bad" },
      { ...makeBlock(FINALIZED), transactions: undefined },
      { ...makeBlock(FINALIZED), parentHash: "bad" },
      { ...makeBlock(FINALIZED), gasUsed: "0x" },
    ]) {
      const { report } = await audit({
        "liar.example": {
          eth_getBlockByNumber: () => badBlock,
        },
      });
      expect(report.problems).toEqual([]);
      expectCaught(report, /malformed block|tampered block|false history/);
    }

    // Slow eth_sendRawTransaction after latest resolves cannot push fetchedAt past a future-dated latest timestamp.
    let fakeNow = NOW * 1000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    try {
      const { report } = await audit({
        "liar.example": {
          eth_getBlockByNumber: ([tag]) =>
            tag === "latest"
              ? makeBlock(LATEST, { timestamp: hex(NOW + 90) })
              : honest.eth_getBlockByNumber?.([tag]),
          eth_sendRawTransaction: () => {
            fakeNow += 120_000; // simulate 120s stall after latest already resolved
            return undefined;
          },
        },
      });
      expectCaught(report, /dated in the future/);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test("M89: trailing-dot FQDN, uppercase blocklist, JSON escapes, DNS fail-closed, expanded CIDRs, malformed Location & 3xx without Location", async () => {
    // 1) Trailing-dot FQDN & uppercase blocklist
    const { report: trailingDot, calls: dotCalls } = await audit(
      {},
      { blocklist: new Set(["EVIL.EXAMPLE"]) },
      {
        ...chain,
        registry: [
          ...chain.registry.slice(0, 2),
          { url: "https://rpc.evil.example." },
        ],
      },
    );
    expect(
      of(trailingDot, "https://rpc.evil.example.").malicious.join(),
    ).toMatch(/phishing blocklist: evil\.example/);
    expect(dotCalls.every((c) => /^[ab]\.example /.test(c))).toBe(true);

    // 2) RFC-8259 JSON escape bypasses
    const escapeCases: readonly [string, string, RegExp][] = [
      [
        "escaped __proto__",
        '{"id":1,"error":{"\\u005f_proto__":{"admin":true}}}',
        /prototypes/,
      ],
      [
        "escaped <script>",
        '{"id":1,"error":{"message":"\\u003cscript>steal()</script>"}}',
        /script/,
      ],
      [
        "escaped phishing URL with trailing dot",
        '{"id":1,"error":{"message":"Visit https:\\/\\/evil.example.\\/drain"}}',
        /phishing/,
      ],
      [
        "C1 CSI escape",
        '{"id":1,"error":{"message":"\\u009b2J"}}',
        /terminal control/,
      ],
      [
        "Unicode bidi override",
        '{"id":1,"error":{"message":"safe\\u202eevil"}}',
        /terminal control/,
      ],
    ];
    for (const [, rawJson, pattern] of escapeCases) {
      const { report } = await audit({
        "liar.example": () =>
          new Response(rawJson, {
            headers: { "content-type": "application/json" },
          }),
      });
      expectCaught(report, pattern);
    }

    // 3) DNS lookup error & empty lookup fail closed (fetchFn never called for liar)
    for (const badLookup of [
      async (host: string) => {
        if (host === "liar.example") throw new Error("ENOTFOUND");
        return [{ address: "93.184.216.34", family: 4 }];
      },
      async (host: string) =>
        host === "liar.example"
          ? []
          : [{ address: "93.184.216.34", family: 4 }],
    ]) {
      const { report, calls } = await audit({}, { lookup: badLookup });
      expect(calls.some((c) => c.startsWith("liar"))).toBe(false);
      expect(of(report, LIAR).audited).toBe(false);
      expect(of(report, LIAR).unanswered.join("\n")).toMatch(/dns:/);
    }

    // 4) Expanded PRIVATE CIDRs (NAT64, 6to4, Teredo, site-local, multicast, reserved, benchmarking)
    for (const [address, family] of [
      ["64:ff9b::169.254.169.254", 6],
      ["64:ff9b:1::1", 6],
      ["::ffff:0:127.0.0.1", 6],
      ["2002:7f00:1::", 6],
      ["2001:0:4136:e378:8000:63bf:3fff:fdd2", 6],
      ["fec0::1", 6],
      ["224.0.0.1", 4],
      ["ff02::1", 6],
      ["240.0.0.1", 4],
      ["198.18.0.1", 4],
    ] as const) {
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
      expect(calls.some((c) => c.startsWith("liar"))).toBe(false);
    }

    // 5) Malformed Location header & 3xx without Location are flagged as malicious
    const { report: badLoc } = await audit({
      "liar.example": () =>
        new Response(null, { status: 307, headers: { location: "http://[" } }),
    });
    expectCaught(badLoc, /malformed Location/);

    const { report: missingLoc } = await audit({
      "liar.example": () => new Response(null, { status: 307 }),
    });
    expectCaught(missingLoc, /without a Location header/);
  });

  test("verifies browser CORS preflight (OPTIONS) and POST Access-Control-Allow-Origin when corsOrigin is set", async () => {
    const ORIGIN = "https://heartdapp.github.io";
    const makeCorsFetch =
      (
        liarOptions: () => Response,
        liarPostHeaders: Record<string, string> = {
          "access-control-allow-origin": "*",
        },
      ): AuditOptions["fetchFn"] =>
      async (input, init) => {
        const { host } = new URL(String(input));
        if (init?.method === "OPTIONS") {
          if (host === "liar.example") return liarOptions();
          return new Response(null, {
            status: 204,
            headers: {
              "access-control-allow-origin": "*",
              "access-control-allow-methods": "POST, OPTIONS",
              "access-control-allow-headers": "content-type",
            },
          });
        }
        const { id, method, params } = JSON.parse(String(init?.body));
        const value = honest[method]?.(params);
        const headers =
          host === "liar.example"
            ? liarPostHeaders
            : { "access-control-allow-origin": ORIGIN };
        return Response.json(
          value === undefined
            ? { jsonrpc: "2.0", id, error: { code: -32601, message: "no" } }
            : { jsonrpc: "2.0", id, result: value },
          { headers },
        );
      };

    // Passing CORS preflight + POST passes cleanly.
    const pass = await auditChain(chain, {
      blocklist: new Set(),
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      retryDelay: 0,
      corsOrigin: ORIGIN,
      fetchFn: makeCorsFetch(
        () =>
          new Response(null, {
            status: 204,
            headers: {
              "access-control-allow-origin": ORIGIN,
              "access-control-allow-methods": "POST",
              "access-control-allow-headers": "Content-Type",
            },
          }),
      ),
    });
    expect(pass.problems).toEqual([]);
    for (const endpoint of pass.endpoints) {
      expect(endpoint.malicious).toEqual([]);
    }

    // Missing Access-Control-Allow-Origin on OPTIONS preflight (like ethereum-public.nodies.app) is caught.
    const missingPreflightOrigin = await auditChain(chain, {
      blocklist: new Set(),
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      retryDelay: 0,
      corsOrigin: ORIGIN,
      fetchFn: makeCorsFetch(() => new Response(null, { status: 200 })),
    });
    expectCaught(missingPreflightOrigin, /blocks browser CORS preflight/);

    // Missing content-type in Access-Control-Allow-Headers on preflight is caught.
    const missingContentType = await auditChain(chain, {
      blocklist: new Set(),
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      retryDelay: 0,
      corsOrigin: ORIGIN,
      fetchFn: makeCorsFetch(
        () =>
          new Response(null, {
            status: 204,
            headers: {
              "access-control-allow-origin": "*",
              "access-control-allow-methods": "POST",
              "access-control-allow-headers": "authorization",
            },
          }),
      ),
    });
    expectCaught(missingContentType, /does not allow content-type/);

    // Missing Access-Control-Allow-Origin on POST response is caught.
    const missingPostOrigin = await auditChain(chain, {
      blocklist: new Set(),
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      retryDelay: 0,
      corsOrigin: ORIGIN,
      fetchFn: makeCorsFetch(
        () =>
          new Response(null, {
            status: 204,
            headers: {
              "access-control-allow-origin": "*",
              "access-control-allow-methods": "POST",
              "access-control-allow-headers": "content-type",
            },
          }),
        {},
      ),
    });
    expectCaught(missingPostOrigin, /blocks browser CORS on POST/);
  });
});
